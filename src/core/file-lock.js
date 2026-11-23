import { lstat } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

async function lockAddress(directory, lane) {
  const info = await lstat(directory, { bigint: true });
  if (!info.isDirectory()) throw new Error('数据目录必须是普通目录。');
  const name = `ordo-${info.dev}-${info.ino}-${lane}`;
  return process.platform === 'win32' ? '\\\\.\\pipe\\' + name :
    process.platform === 'linux' ? '\0' + name : join(tmpdir(), name + '.sock');
}

// Read-only observation: don't acquire the transaction lock just to inspect it.
export async function lockActive(directory, lane) {
  const path = await lockAddress(directory, lane);
  return new Promise(resolve => {
    const s = createConnection(path);
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', err => resolve(['ENOENT','ECONNREFUSED'].includes(err.code) ? false : undefined));
    s.setTimeout(1000, () => { s.destroy(); resolve(undefined); });
  });
}

// Process-scoped endpoints release the lock even after an unclean exit.
export async function locked(directory, lane, run, wait = false) {
  const path = await lockAddress(directory, lane);
  const deadline = Date.now() + 5000;
  for (;;) {
    const server = createServer((socket) => socket.destroy());
    try {
      await new Promise((ok, fail) => server.once('error', fail).listen(path, ok));
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
      if (wait && Date.now() < deadline) { await delay(12); continue; }
      throw Object.assign(new Error('本模块正在处理另一项写入，请稍后再试。'), { code: 'ORDO_BUSY' });
    }
    try { return await run(); }
    finally { await new Promise((ok) => server.close(ok)); }
  }
}
