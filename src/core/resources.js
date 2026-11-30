import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { changeModule, scanModules, isPrivateModule } from './modules.js';
import { failure, safePath, snapshotFile, versionOf, decode } from './cas-store.js';

export const resourceId = key => 'r_' + Buffer.from(key).toString('base64url');
export function resourceKey(id) {
  const key = Buffer.from(id?.slice(2) ?? '', 'base64url').toString('utf8');
  if (!id?.startsWith('r_') || resourceId(key) !== id) throw failure(404, 'NOT_FOUND', '资料不存在。');
  return key;
}

const contains = (parent, child) => {
  const local = relative(parent, child);
  return !local || local !== '..' && !local.startsWith('..\\') && !local.startsWith('../') && !local.includes(':');
};

export async function permitResource(workspace, path) {
  const full = resolve(path);
  if ((await realpath(full)).toLowerCase() !== full.toLowerCase()) throw failure(403, 'FORBIDDEN', '不允许链接目标。');
  const info = await lstat(full);
  if (info.isSymbolicLink() || info.isFile() && info.nlink !== 1 || !info.isDirectory() && !info.isFile()) {
    throw failure(403, 'FORBIDDEN', '需要独立普通文件或目录。');
  }
  const privateRoots = (await scanModules(workspace, { includeArchived: true }))
    .filter(isPrivateModule).flatMap(module => [module.directory, ...(module.profile ? [module.profile] : [])]);
  const protectedRoots = [resolve(workspace), ...privateRoots];
  const inTmp = contains(resolve(tmpdir()), full);
  const secretLocation = /(?:^|[\\/])(?:\.ssh|\.codex|\.claude|resident)(?:[\\/]|$)/iu.test(full) ||
    (!inTmp && /AppData[\\/]Roaming[\\/]/iu.test(full));
  if (protectedRoots.some(root => contains(root, full) || contains(full, root)) ||
      contains(full, homedir()) || secretLocation) {
    throw failure(403, 'FORBIDDEN', '此位置不能登记为普通资料。');
  }
  return { path: full, kind: info.isDirectory() ? 'directory' : 'file', displayName: basename(full), identity: `${info.dev}:${info.ino}` };
}

export async function listResources(module) {
  const keys = new Set([...Object.keys(module.resources ?? {}), ...Object.keys(module.resourceMeta ?? {})]);
  const items = [];
  for (const key of keys) {
    const path = module.resources?.[key] ? resolve(module.directory, module.resources[key]) : null;
    const info = path ? await lstat(path).catch(() => null) : null;
    items.push({
      id: resourceId(key), label: module.resourceMeta?.[key]?.label ?? key,
      kind: module.resourceMeta?.[key]?.kind ?? (info?.isDirectory() ? 'directory' : 'file'),
      bound: Boolean(info && !info.isSymbolicLink() && (!info.isFile() || info.nlink === 1)),
    });
  }
  return { version: (await snapshotFile(module.directory, 'module.yaml')).version, items };
}

export async function resourcePath(workspace, module, id, entry = '') {
  const registered = module.resources?.[resourceKey(id)];
  if (!registered) throw failure(404, 'NOT_FOUND', '资料未绑定。');
  const root = resolve(module.directory, registered);
  await permitResource(workspace, root);
  if (entry && !(await lstat(root)).isDirectory()) throw failure(404, 'NOT_FOUND', '资料定位无效。');
  const path = entry ? await safePath(root, entry, { missing: false }) : root;
  await permitResource(workspace, path);
  return path;
}

export async function registerResource(module, input, grant, guard) {
  const key = input.rebindId ? resourceKey(input.rebindId) : randomUUID();
  return changeModule(module, input.expectedVersion, raw => {
    if (input.rebindId && !raw.resourceMeta?.[key] && !raw.resources?.[key]) throw failure(404, 'NOT_FOUND', '待重绑资料不存在。');
    if (Object.entries(raw.resources ?? {}).some(([existing, path]) => existing !== key && resolve(module.directory, path) === grant.path)) {
      throw failure(409, 'CONFLICT', '已登记此资料。');
    }
    raw.resources = { ...raw.resources, [key]: grant.path };
    raw.resourceMeta = { ...raw.resourceMeta, [key]: { label: input.label, kind: grant.kind } };
    return raw;
  }, { guard });
}

export function resourceType(path) {
  if (/\.pdf$/iu.test(path)) return 'pdf';
  if (/\.(md|markdown)$/iu.test(path)) return 'markdown';
  return /\.(txt|[cm]?js|jsx|ts|tsx|json|yaml|yml|c|h|cc|cxx|cpp|hpp|hxx|py|rs|css|html|sh|log|csv|tex)$/iu.test(path) ? 'code' : 'unsupported';
}

// A registered file is opened once. All subsequent reads use that descriptor, not a re-resolved path.
async function openRegisteredFile(workspace, module, id, entry, maximum) {
  const path = await resourcePath(workspace, module, id, entry);
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n) throw failure(415, 'UNSUPPORTED', '需要独立普通文件。');
  if (before.size > BigInt(maximum)) throw failure(413, 'TOO_LARGE', '资料过大，请使用外部阅读器。');
  const fd = await open(path, 'r');
  const after = await fd.stat({ bigint: true });
  if (before.ino !== after.ino || before.dev !== after.dev || after.nlink !== 1n) {
    await fd.close();
    throw failure(409, 'STALE', '资料身份已变，请重新定位。');
  }
  return { path, fd, info: after };
}

async function assertUnchanged(file) {
  const current = await file.fd.stat({ bigint: true });
  if (current.mtimeNs !== file.info.mtimeNs || current.ctimeNs !== file.info.ctimeNs || current.size !== file.info.size) {
    throw failure(409, 'STALE', '资料在读取期间变化，请重新定位。');
  }
}

export async function readResourceText(workspace, module, id, { entry = '', startLine = 1, limit = 200 } = {}) {
  const file = await openRegisteredFile(workspace, module, id, entry, 8 * 1024 * 1024);
  try {
    const kind = resourceType(file.path);
    if (!['markdown', 'code'].includes(kind)) throw failure(415, 'UNSUPPORTED', '此资料不支持文本阅读。');
    const bytes = await file.fd.readFile();
    await assertUnchanged(file);
    const lines = decode(bytes).split(/\r?\n/u);
    if (!Number.isInteger(startLine) || startLine < 1 || startLine > lines.length || !Number.isInteger(limit) || limit < 1 || limit > 1000) {
      throw failure(416, 'RANGE', '文本行范围无效。');
    }
    return {
      resourceId: id, entry, kind, version: versionOf(bytes), startLine, totalLines: lines.length,
      lines: lines.slice(startLine - 1, startLine - 1 + limit), nextLine: startLine + limit <= lines.length ? startLine + limit : null,
    };
  } finally {
    await file.fd.close();
  }
}

export async function readDirectory(workspace, module, id, { entry = '', cursor } = {}) {
  const path = await resourcePath(workspace, module, id, entry);
  if (!(await lstat(path)).isDirectory()) throw failure(415, 'UNSUPPORTED', '此资料不是目录。');
  const entries = [];
  for (const child of await readdir(path, { withFileTypes: true })) {
    if (child.isSymbolicLink() || !child.isDirectory() && !child.isFile()) continue;
    const info = await lstat(join(path, child.name));
    if (info.isFile() && info.nlink !== 1) continue;
    entries.push({ entry: [entry, child.name].filter(Boolean).join('/'), label: child.name,
      type: child.isDirectory() ? 'directory' : resourceType(child.name), size: info.size });
  }
  entries.sort((a, b) => (b.type === 'directory') - (a.type === 'directory') || a.label.localeCompare(b.label));
  const version = versionOf(Buffer.from(JSON.stringify([id, entry, entries])));
  let offset = 0;
  if (cursor) {
    let decoded;
    try { decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString()); }
    catch { throw failure(400, 'INVALID', '目录游标无效。'); }
    if (decoded.version !== version || !Number.isSafeInteger(decoded.offset) || decoded.offset < 0) {
      throw failure(409, 'STALE', '目录已变化。');
    }
    offset = decoded.offset;
  }
  return { items: entries.slice(offset, offset + 200), nextCursor: offset + 200 < entries.length
    ? Buffer.from(JSON.stringify({ version, offset: offset + 200 })).toString('base64url') : null };
}

export async function openPDF(workspace, module, id, entry = '') {
  const file = await openRegisteredFile(workspace, module, id, entry, 128 * 1024 * 1024);
  try {
    const magic = Buffer.alloc(5);
    await file.fd.read(magic, 0, 5, 0);
    if (magic.toString() !== '%PDF-') throw failure(415, 'UNSUPPORTED', '不是有效 PDF。');
    const hash = createHash('sha256');
    for await (const bytes of file.fd.createReadStream({ start: 0, autoClose: false })) hash.update(bytes);
    await assertUnchanged(file);
    return { fd: file.fd, size: Number(file.info.size), version: hash.digest('hex') };
  } catch (error) {
    await file.fd.close();
    throw error;
  }
}
