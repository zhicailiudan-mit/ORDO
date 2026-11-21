import { lstat, mkdir, open } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Distinct OS endpoints serialize short WAL writes and longer review/approval
// transactions. They do not depend on stale PID files or a detached process.
async function locked(directory, lane, run, wait = false) {
  const info = await lstat(directory, { bigint: true });
  if (!info.isDirectory()) throw new Error('模块目录必须是普通目录。');
  const name = `ordo-${info.dev}-${info.ino}-${lane}`;
  const path = process.platform === 'win32' ? '\\\\.\\pipe\\' + name :
    process.platform === 'linux' ? '\0' + name : join(tmpdir(), name + '.sock');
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

export const withModuleLock = (directory, run) => locked(directory, 'review', run);

async function optionalStat(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}

async function logFile(directory, write) {
  const root = join(directory, 'sessions');
  if (write) await mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await optionalStat(root);
  if (!dir) return null;
  if (!dir.isDirectory()) throw new Error('sessions 必须是模块内的普通目录。');
  const path = join(root, 'active.jsonl');
  const target = await optionalStat(path);
  if (!target && !write) return null;
  if (target && (!target.isFile() || target.nlink !== 1)) throw new Error('会话日志必须是模块内的普通文件。');
  return open(path, write ? (target ? 'r+' : 'wx+') : 'r', 0o600);
}

const block = 64 * 1024;
export async function slice(file, offset, length) {
  const data = Buffer.allocUnsafe(length);
  for (let used = 0; used < length;) {
    const { bytesRead } = await file.read(data, used, length - used, offset + used);
    if (!bytesRead) throw new Error('读取期间会话日志已变化。');
    used += bytesRead;
  }
  return data;
}

// Only newline-terminated records are committed. Never discard an interior error.
async function committedEnd(file, size) {
  if (!size || (await slice(file, size - 1, 1))[0] === 10) return size;
  while (size > 0) {
    const from = Math.max(0, size - block);
    const last = (await slice(file, from, size - from)).lastIndexOf(10);
    if (last >= 0) return from + last + 1;
    size = from;
  }
  return 0;
}

export async function appendEvent(directory, event) {
  return locked(directory, 'journal', async () => {
    const file = await logFile(directory, true);
    try {
      const { size } = await file.stat();
      const start = await committedEnd(file, size);
      if (start !== size) await file.truncate(start);
      const line = Buffer.from(JSON.stringify({ ...event, at: new Date().toISOString() }) + '\n');
      for (let n = 0; n < line.length;) {
        const { bytesWritten } = await file.write(line, n, line.length - n, start + n);
        if (!bytesWritten) throw new Error('未能写入会话日志。');
        n += bytesWritten;
      }
      await file.sync();
      return [start, line.length];
    } finally { await file.close(); }
  }, true);
}

export async function readSnapshot(directory, after, run) {
  const file = await logFile(directory, false);
  try {
    const end = file ? await committedEnd(file, (await file.stat()).size) : 0;
    if (!Number.isSafeInteger(after) || after < 0 || after > end ||
        (after && (await slice(file, after - 1, 1))[0] !== 10)) throw new Error('会话日志与复盘位置不一致，已保留原文件。');
    return await run(file, end);
  } finally { await file?.close(); }
}

export function parseRecord(bytes) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch (cause) { throw new Error('会话日志存在损坏的完整记录，已停止读取。', { cause }); }
}

// Iterate both ways without loading old sessions just to show a small restart window.
export async function* records(file, after, end, reverse = false) {
  let pending = [], edge = reverse ? end - 1 : after, cursor = edge;
  while (reverse ? cursor > after : cursor < end) {
    const lo = reverse ? Math.max(after, cursor - block) : cursor;
    const hi = reverse ? cursor : Math.min(end, lo + block);
    const buf = await slice(file, lo, hi - lo);
    let from = reverse ? buf.length : 0;
    while (reverse ? from > 0 : from < buf.length) {
      const ix = reverse ? buf.lastIndexOf(10, from - 1) : buf.indexOf(10, from);
      if (ix < 0) { pending.push(reverse ? buf.subarray(0, from) : buf.subarray(from)); break; }
      pending.push(reverse ? buf.subarray(ix + 1, from) : buf.subarray(from, ix));
      const bytes = Buffer.concat(reverse ? pending.reverse() : pending);
      const next = lo + ix + 1;
      yield { event: parseRecord(bytes), seq: reverse ? edge + 1 : next };
      edge = reverse ? next - 1 : next;
      pending = [];
      from = reverse ? ix : ix + 1;
    }
    cursor = reverse ? lo : hi;
  }
  if (reverse && end > after) yield { event: parseRecord(Buffer.concat(pending.reverse())), seq: edge + 1 };
}
