import { spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { relative } from 'node:path';
import { createInterface } from 'node:readline';

const size = { cols: 44, rows: 34 };
const terminalName = 'ordo-mobile';

function workspaceLabels(terminals, cwd) {
  const local = terminals.filter((t) => t.state === 'live' && typeof t.cwd === 'string' &&
    !t.address.includes('/') && t.labels?.['herdr.space']);
  const matches = local.filter((t) => relative(cwd, t.cwd) === '');
  const caller = process.env.HC_TERMINAL_ID;
  const spaces = new Set(matches.map((t) => t.labels['herdr.space']));
  const space = matches.find((t) => t.address === caller)?.labels['herdr.space'] ??
    (spaces.size === 1 ? spaces.values().next().value : local.find((t) => t.address === caller)?.labels['herdr.space']);
  return { where: 'ORDO / ordo-mobile', ...(space && { 'herdr.space': space }) };
}

// Only launch our own program. Leave terminal sizing after attach to the viewer.
export function openMobileTerminal({ cwd, entry, args = [] }, launch = spawn) {
  return new Promise((resolve, reject) => {
    const bridge = launch('hc', ['connect'], { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const lines = createInterface({ input: bridge.stdout, crlfDelay: Infinity });
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => finish(undefined, new Error('Herdr 未确认启动；先在 Alma 中查找 ordo-mobile，再决定是否重试。')), 12_000);

    function finish(result, error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lines.close();
      bridge.stdin.end();
      bridge.kill(); // close this one CLI connection, not Herdr Core or any terminal
      if (error) reject(error);
      else resolve(result);
    }

    bridge.stderr.setEncoding('utf8');
    bridge.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-800); });
    bridge.once('error', (error) => finish(undefined, error.code === 'ENOENT'
      ? new Error('手机入口需要 Herdr Core 的 hc 命令；普通终端可直接运行 ordo。') : error));
    bridge.stdin.on('error', (error) => finish(undefined, error));
    bridge.stdout.on('error', (error) => finish(undefined, error));
    bridge.once('exit', () => finish(undefined, new Error(stderr.trim() || 'Herdr 连接未返回终端。')));
    function request(id, method, params) {
      bridge.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    }
    lines.on('line', (line) => {
      let reply;
      try { reply = JSON.parse(line); } catch { return finish(undefined, new Error('Herdr 返回了无法解析的响应。')); }
      if (reply.id === 1) {
        if (reply.error) return finish(undefined, new Error(reply.error.message));
        if (!Array.isArray(reply.result?.terminals)) return finish(undefined, new Error('Herdr 未返回终端列表。'));
        request(2, 'terminal.run', { argv: [process.execPath, entry, ...args], cwd, size, name: terminalName,
          env: { ORDO_HERDR_MOBILE: '1' }, labels: workspaceLabels(reply.result.terminals, cwd),
          no_parent: true, no_notify: true, rm: true });
        return;
      }
      if (reply.id !== 2) return;
      if (reply.error) return finish(undefined, new Error(`${reply.error.message}。若已打开 ordo-mobile，直接在 Alma 选它。`));
      if (!reply.result?.address) return finish(undefined, new Error('Herdr 未返回新终端地址。'));
      finish(reply.result);
    });

    request(1, 'terminal.list', {});
  });
}

// A local, input-free attachment provides the fallback size after the phone
// disconnects. Focused viewers still own the live size; never send focus/resize.
export async function keepMobileViewport(endpoint, address) {
  if (!endpoint || !address) throw new Error('手机终端未收到 Herdr 的连接地址。');
  const socket = createConnection(endpoint);
  const ready = Promise.withResolvers();
  const timer = setTimeout(() => ready.reject(new Error('Herdr 未确认手机终端尺寸。')), 5000);
  const rpc = (id, method, params) => Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  let buffer = Buffer.alloc(0);
  let framed = false;
  let channel;

  function frame(target, kind, payload) {
    const header = Buffer.alloc(9);
    header.writeUInt32LE(target);
    header[4] = kind;
    header.writeUInt32LE(payload.length, 5);
    socket.write(Buffer.concat([header, payload]));
  }

  socket.once('connect', () => socket.write(rpc(1, 'hello', { framed: true }).toString() + '\n'));
  socket.on('error', ready.reject);
  socket.once('close', () => ready.reject(new Error('Herdr 已断开手机终端尺寸连接。')));
  socket.on('data', (chunk) => {
    try {
      buffer = Buffer.concat([buffer, chunk]);
      if (!framed) {
        const end = buffer.indexOf(10);
        if (end < 0) return;
        const reply = JSON.parse(buffer.subarray(0, end));
        if (!reply.result?.framed) throw new Error(reply.error?.message || '当前 Herdr 不支持终端尺寸连接。');
        buffer = buffer.subarray(end + 1);
        framed = true;
        frame(0, 0, rpc(2, 'terminal.attach', { terminal: address, ...size }));
      }
      while (buffer.length >= 9) {
        const length = buffer.readUInt32LE(5);
        if (length > 16 * 1024 * 1024) throw new Error('Herdr 返回的终端帧过大。');
        if (buffer.length < 9 + length) break;
        const target = buffer.readUInt32LE(0);
        const kind = buffer[4];
        const payload = buffer.subarray(9, 9 + length);
        buffer = buffer.subarray(9 + length);
        if (target === 0 && kind === 0) {
          const reply = JSON.parse(payload);
          if (reply.id !== 2) continue;
          channel = reply.result?.channel;
          if (!channel) throw new Error(reply.error?.message || 'Herdr 未返回尺寸通道。');
          socket.unref();
          ready.resolve(() => socket.destroy());
        } else if (target === channel && kind === 0 && length) {
          const credit = Buffer.alloc(4);
          credit.writeUInt32LE(length);
          frame(channel, 1, credit);
        }
      }
    } catch (error) {
      ready.reject(error);
      socket.destroy();
    }
  });
  try { return await ready.promise; } catch (error) { socket.destroy(); throw error; }
  finally { clearTimeout(timer); }
}
