import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

export async function secureControlDirectory(dir) {
  if (process.platform !== 'win32') return;
  const { stdout } = await promisify(execFile)('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { windowsHide: true });
  const sid = /S-1-5-[0-9-]+/u.exec(stdout)?.[0];
  if (!sid) throw new Error('无法核验本机用户 SID。');
  await promisify(execFile)('icacls.exe', [dir, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F'], { windowsHide: true });
  return sid;
}

export async function securePipe(address, handle) {
  const name = address.split('\\').at(-1);
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    fileURLToPath(new URL('./control-pipe.ps1', import.meta.url)), '-Name', name], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout });
  const ready = Promise.withResolvers();
  let started = false, closing = false, errorText = '';
  const timeout = setTimeout(() => ready.reject(new Error('当前用户维护管道未就绪。')), 10000);
  lines.on('line', line => {
    if (!started && line === '__READY__') { started = true; ready.resolve(); return; }
    void Promise.resolve().then(() => handle(line + '\n')).then(result => {
      const response = result === null ? '__CLOSE__' : JSON.stringify(result ?? {});
      child.stdin.write(response + '\n');
    }).catch(() => child.stdin.write('{}\n'));
  });
  child.stdin.on('error', () => {});
  child.stderr.on('data', bytes => { errorText = (errorText + bytes).slice(-2000); });
  child.on('error', error => ready.reject(error));
  child.once('exit', () => { if (!closing) ready.reject(new Error('当前用户维护管道启动失败：' + errorText)); });
  const close = () => { closing = true; lines.close(); child.kill(); };
  try { await ready.promise; } catch (error) { close(); throw error; } finally { clearTimeout(timeout); }
  return close;
}
