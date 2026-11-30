import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createConnection } from 'node:net';
import { secureControlDirectory, securePipe } from './control-security.js';

export const residentDir = process.platform === 'win32'
  ? join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'ORDO', 'resident')
  : join(homedir(), '.local', 'state', 'ordo', 'resident');

// Current-user pipe only. The legacy line protocol remains compatible; management is a bounded typed extension.
export async function serveControl(dir, status, maintain, desktop, manage) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const owner = await secureControlDirectory(dir);
  const key = randomBytes(32).toString('hex');
  const address = '\\\\.\\pipe\\ordo-' + randomBytes(16).toString('hex');
  if (process.platform !== 'win32') throw new Error('登录常驻目前支持 Windows；其他系统可使用 ordo --web。');
  async function dispatch(input) {
    const match = /^([a-f0-9]{64}) (status|desktop|restart|stop|replace|manage)(?: (.*))?\n$/u.exec(input);
    if (!match || !timingSafeEqual(Buffer.from(match[1]), Buffer.from(key))) return null;
    try {
      if (match[2] === 'status') return { ...status(), ownerSid: owner };
      if (match[2] === 'desktop') return await desktop();
      if (match[2] === 'manage') return await manage?.(JSON.parse(match[3] ?? '{}'));
      return await maintain(match[2]);
    } catch (error) {
      return { error: { code: error.code ?? 'UNAVAILABLE', message: error.status ? error.message : '维护操作未完成。' } };
    }
  }
  const close = await securePipe(address, dispatch);
  try {
    await writeFile(join(dir, 'endpoint.new'), JSON.stringify({ address, key, owner }), { mode: 0o600 });
    await rename(join(dir, 'endpoint.new'), join(dir, 'endpoint'));
  } catch (error) { close(); throw error; }
  return close;
}

export async function callHost(dir, command = 'status', payload) {
  const { address, key, owner } = JSON.parse(await readFile(join(dir, 'endpoint'), 'utf8'));
  if (!/^\\\\\.\\pipe\\ordo-[a-f0-9]{32}$/u.test(address) || !/^[a-f0-9]{64}$/u.test(key)) throw new Error('宿主管理地址无效。');
  const packet = key + ' ' + command + (payload ? ' ' + JSON.stringify(payload) : '') + '\n';
  if (Buffer.byteLength(packet) > 512 * 1024) throw new Error('维护请求过大。');
  return new Promise((resolve, reject) => {
    const socket = createConnection(address, () => socket.write(packet));
    socket.setEncoding('utf8');
    socket.setTimeout(command === 'manage' ? 10000 : 3000, () => socket.destroy(new Error('宿主未响应。')));
    let data = '';
    socket.on('error', reject);
    socket.on('data', bytes => {
      data += bytes;
      if (data.length > (command === 'manage' ? 512 * 1024 : 4096)) socket.destroy(new Error('宿主响应过大。'));
    });
    socket.on('end', () => {
      try {
        if (!data.trim()) throw Object.assign(new Error('宿主已关闭维护连接。'), { code: 'EPIPE' });
        const result = JSON.parse(data);
        if (result.error) throw Object.assign(new Error(result.error.message), { code: result.error.code });
        if (result.ownerSid && owner !== result.ownerSid) throw new Error('维护响应的用户身份不匹配。');
        resolve(result);
      } catch (error) { reject(error); }
    });
  });
}
