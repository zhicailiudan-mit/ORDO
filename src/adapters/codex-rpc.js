import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { withCodexCommand } from './codex.js';

function launchPipe(directory, readOnly) {
  const disabled = ['hooks', 'apps'];
  if (readOnly) disabled.push('plugins', 'shell_tool', 'unified_exec', 'computer_use', 'browser_use', 'image_generation',
    'multi_agent', 'multi_agent_v2', 'code_mode', 'code_mode_only', 'view_image', 'goals', 'memories');
  return withCodexCommand(['app-server', ...disabled.flatMap((feature) => ['--disable', feature]), '--stdio'],
    (executable, args) => new Promise((resolve, reject) => {
      const child = spawn(executable, args, { cwd: directory, stdio: ['pipe', 'pipe', 'pipe'], shell: false, windowsHide: true });
      child.once('spawn', () => resolve(child));
      child.once('error', reject);
    }));
}

function connect(child, onEvent, onFailure, onTool) {
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();
  let nextId = 0;
  let failure;
  let closing = false;
  let stderr = '';

  function fail(error) {
    if (failure) return;
    failure = error;
    for (const reject of pending.values()) reject(undefined, error);
    pending.clear();
    onFailure(error);
  }

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-2048); });
  child.stdin.on('error', fail);
  child.stdout.on('error', fail);
  child.on('error', fail);
  const exited = new Promise((resolve) => child.once('close', (code, signal) => {
    const detail = !closing && stderr.trim().split('\n').at(-1);
    fail(new Error(`Codex 会话已退出（${signal ?? code}）${detail ? `：${detail}` : ''}。`));
    resolve();
  }));

  function write(message) {
    if (failure) throw failure;
    child.stdin.write(JSON.stringify(message) + '\n');
  }

  lines.on('line', (line) => {
    if (failure || !line.trim()) return;
    try {
      const message = JSON.parse(line);
      if (message.method && Object.hasOwn(message, 'id')) {
        if (onTool && message.method === 'item/tool/call') {
          void Promise.resolve().then(() => onTool(message.params)).then(
            (result) => write({ id: message.id, result }),
            (error) => write({ id: message.id, result: { success: false, contentItems: [{ type: 'inputText', text: error.message }] } }),
          ).catch(fail);
        } else write({ id: message.id, error: { code: -32601, message: 'ORDO does not grant this request' } });
      } else if (Object.hasOwn(message, 'id')) {
        pending.get(message.id)?.(message.result, message.error && new Error(message.error.message));
      } else {
        onEvent(message.method, message.params);
      }
    } catch (error) {
      fail(error);
    }
  });

  function request(method, params) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const settle = (result, error) => {
        clearTimeout(timer);
        pending.delete(id);
        if (error) reject(error);
        else resolve(result);
      };
      const timer = setTimeout(() => settle(undefined, new Error(`Codex 未响应 ${method}。`)), 30_000);
      pending.set(id, settle);
      try {
        write({ id, method, params });
      } catch (error) {
        settle(undefined, error);
      }
    });
  }

  async function close() {
    if (closing) return exited;
    closing = true;
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 5_000);
    try {
      await exited;
    } finally {
      clearTimeout(timer);
    }
  }

  return { request, notify: (method) => write({ method }), close };
}

export async function openCodexRpc(directory, onEvent = () => {}, onFailure = () => {}, onTool, readOnly = false) {
  const rpc = connect(await launchPipe(directory, readOnly), onEvent, onFailure, onTool);
  try {
    await rpc.request('initialize', { clientInfo: { name: 'ordo', title: 'ORDO', version: '0.2.0' }, capabilities: { experimentalApi: true } });
    rpc.notify('initialized');
    return rpc;
  } catch (error) {
    await rpc.close();
    throw error;
  }
}
