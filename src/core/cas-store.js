import { createHash, randomUUID } from 'node:crypto';
import { lstat, realpath, open, rename, rm, mkdir } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { locked } from './file-lock.js';

export const failure = (status, code, message, fields = {}) => Object.assign(new Error(message), { status, code, ...fields });
export const versionOf = bytes => bytes === null ? null : createHash('sha256').update(bytes).digest('hex');
const identityOf = info => info ? `${info.dev}:${info.ino}` : null;
const missing = error => { if (error.code === 'ENOENT') return null; throw error; };

export function decode(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw failure(400, 'INVALID', '必须是有效 UTF-8。');
  }
}

export async function safePath(root, key, { missing: allowMissing = true } = {}) {
  if (typeof key !== 'string' || key.includes('\\') || /[\x00-\x1f]/u.test(key)) {
    throw failure(400, 'INVALID', '路径不合法。');
  }
  const path = resolve(root, key);
  const local = relative(root, path);
  if (!local || local === '..' || local.startsWith('..' + sep) || local.includes(':')) {
    throw failure(400, 'INVALID', '路径不在授权目录内。');
  }
  let current = resolve(root);
  const directory = await lstat(current);
  if (!directory.isDirectory() || directory.isSymbolicLink() || (await realpath(current)).toLowerCase() !== current.toLowerCase()) {
    throw failure(403, 'FORBIDDEN', '目录不可用或经过链接。');
  }
  const parts = local.split(sep);
  for (const [index, part] of parts.entries()) {
    if (/[. ]$/u.test(part) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/iu.test(part)) {
      throw failure(400, 'INVALID', '文件名不合法。');
    }
    current = join(current, part);
    const info = await lstat(current).catch(error => allowMissing ? missing(error) : Promise.reject(error));
    if (!info) continue;
    if (info.isSymbolicLink() || info.isFile() && info.nlink !== 1 || index < parts.length - 1 && !info.isDirectory()) {
      throw failure(403, 'FORBIDDEN', '不允许链接或特殊文件。');
    }
  }
  return path;
}

// A version always describes the bytes actually read, not a timestamp or a method-delivery version.
export async function readScopedText(root, key) {
  const path = await safePath(root, key);
  const rootIdentity = identityOf(await lstat(root));
  const info = await lstat(path, { bigint: true }).catch(missing);
  if (!info) return { path, bytes: null, content: null, identity: null, rootIdentity };
  if (!info.isFile() || info.nlink !== 1n) throw failure(400, 'INVALID', '必须为独立普通文件。');
  const file = await open(path, 'r');
  let bytes;
  try {
    const before = await file.stat({ bigint: true });
    if (identityOf(before) !== identityOf(info) || before.nlink !== 1n) {
      throw failure(409, 'STALE', '文件身份已变。');
    }
    bytes = await file.readFile();
    const after = await file.stat({ bigint: true });
    if (before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs || before.size !== after.size) {
      throw failure(409, 'STALE', '文件在读取期间变化，请重新读取。');
    }
  } finally {
    await file.close();
  }
  return { path, bytes, content: decode(bytes), identity: identityOf(info), rootIdentity };
}

export async function snapshotFile(root, key) {
  const file = await readScopedText(root, key);
  return { ...file, version: versionOf(file.bytes) };
}

export function assertVersion(actual, expected) {
  if (actual !== expected) throw failure(409, 'STALE', '正本已变化，请保留草稿并重新读取。', { currentVersion: actual });
}

// The caller holds the same domain lock used by the existing evolution/EXAM writer.
export async function replaceFile(root, key, before, content) {
  if (Buffer.byteLength(content) > 512 * 1024) throw failure(413, 'TOO_LARGE', '文本最多 512 KiB。');
  const path = await safePath(root, key);
  const temporary = path + '.' + randomUUID() + '.tmp';
  await mkdir(dirname(path), { recursive: true });
  try {
    const file = await open(temporary, 'wx', 0o600);
    try {
      await file.writeFile(content);
      await file.sync();
    } finally {
      await file.close();
    }
    const current = await snapshotFile(root, key);
    assertVersion(current.version, before.version);
    if (current.identity !== before.identity || current.rootIdentity !== before.rootIdentity) {
      throw failure(409, 'STALE', '文件或所属目录身份已变。', { currentVersion: current.version });
    }
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
  return snapshotFile(root, key);
}

export const assetLock = (root, run, lane = 'review') => locked(root, lane, run, true);

export async function casEdit(root, key, expectedVersion, edit, { global = false } = {}) {
  return assetLock(root, async () => {
    const before = await snapshotFile(root, key);
    assertVersion(before.version, expectedVersion);
    return replaceFile(root, key, before, await edit(before.content ?? '', before));
  }, global ? 'memory' : 'review');
}
