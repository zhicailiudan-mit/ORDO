import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createConnection, createServer } from 'node:net';

export const residentDir = process.platform === 'win32' ? join(process.env.LOCALAPPDATA ?? join(homedir(),'AppData','Local'), 'ORDO', 'resident')
  : join(homedir(), '.local', 'state', 'ordo', 'resident');

// Only the current user receives this capability, in their local profile. There is
// no maintenance route on the HTTP listener, not even on the Tailnet.
export async function serveControl(dir, status, restart, desktop) {
  await mkdir(dir, {recursive:true,mode:0o700});
  const key = randomBytes(32).toString('hex');
  const address = '\\\\.\\pipe\\ordo-' + randomBytes(16).toString('hex');
  if (process.platform !== 'win32') throw Error('登录常驻目前支持 Windows；其他系统可使用 ordo --web。');
  const server = createServer(socket => {
    socket.on('error', () => {});
    socket.setTimeout(2500, () => socket.destroy());
    let input = '';
    socket.on('data', chunk => {
      input += chunk;
      if (input.length > 88) return socket.destroy();
      if (!input.endsWith('\n')) return;
      const match = /^([a-f0-9]{64}) (status|desktop|restart|stop|replace)\n$/.exec(input);
      if (!match || !timingSafeEqual(Buffer.from(match[1]),Buffer.from(key))) return socket.destroy();
      const result = match[2] === 'status' ? status() : match[2] === 'desktop' ? desktop() : restart(match[2]);
      socket.end(JSON.stringify(result ?? status()) + '\n');
    });
  });
  await new Promise((ok, fail) => server.once('error',fail).listen(address,ok));
  try {
    await writeFile(join(dir, 'endpoint.new'), JSON.stringify({address,key}), {mode:0o600});
    await rename(join(dir, 'endpoint.new'), join(dir, 'endpoint'));
  } catch (e) { server.close(); throw e; }
  return () => server.close();
}

export async function callHost(dir, command = 'status') {
  const {address,key} = JSON.parse(await readFile(join(dir, 'endpoint'), 'utf8'));
  if (!/^\\\\\.\\pipe\\ordo-[a-f0-9]{32}$/.test(address) || !/^[a-f0-9]{64}$/.test(key)) throw Error('宿主管理地址无效。');
  return new Promise((ok,fail) => {
    const socket = createConnection(address, () => socket.write(key + ' ' + command + '\n'));
    socket.setTimeout(3000, () => socket.destroy(Error('宿主未响应。')));
    let data = '';
    socket.on('error',fail);
    socket.on('data',part => { data += part; if (data.length > 4096) socket.destroy(Error('宿主响应无效。')); });
    socket.on('end',() => { try { ok(JSON.parse(data)); } catch { fail(Error('宿主未返回状态。')); } });
  });
}
