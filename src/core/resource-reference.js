import { lstat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { isPrivateModule, readModule } from './modules.js';
import { resourceId, resourcePath, resourceType } from './resources.js';
import { failure } from './cas-store.js';

const unavailable = () => failure(404, 'NOT_FOUND', '没有唯一匹配的已登记资料。');
const positive = value => Number.isSafeInteger(Number(value)) && Number(value) > 0;

function parseReference(ref) {
  if (typeof ref !== 'string' || !ref.trim() || ref.length > 2048 || /[\p{Cc}\p{Cf}]/u.test(ref)) throw unavailable();
  let path = ref.trim().replace(/^([`"'<])(.*)[`"'>]$/u, (whole, left, inside) =>
    whole.at(-1) === (left === '<' ? '>' : left) ? inside : whole);
  const page = /#page=(\d+)$/iu.exec(path);
  const lines = /#L(\d+)(?:-L?(\d+)|:(\d+))?$/iu.exec(path);
  const colon = !page && !lines && /:(\d+)(?::(\d+)|[-–](\d+))?$/u.exec(path);
  const locator = page || lines || colon;
  if (locator) path = path.slice(0, locator.index);
  if (locator && locator.slice(1).filter(Boolean).some(value => !positive(value))) throw unavailable();
  const line = page ? null : locator ? Number(locator[1]) : null;
  const endLine = lines?.[2] ? Number(lines[2]) : colon?.[3] ? Number(colon[3]) : null;
  if (endLine && endLine < line) throw unavailable();
  path = path.replaceAll('\\', '/');
  if (!path || /^[/.]/u.test(path) || /[?#\x00-\x1f]/u.test(path) || path.includes('://') || /^[a-z]:\//iu.test(path)) throw unavailable();
  return { path, line, endLine, page: page ? Number(page[1]) : null, colonPage: Boolean(colon && !colon[2] && !colon[3]) };
}

function candidates(module, path) {
  const sources = Object.entries(module.resources ?? {}).map(([key, root]) => [key, resolve(module.directory, root)]);
  const named = sources.filter(([key]) => path === key || path.startsWith(key + ':') || path.startsWith(key + '/'))
    .sort((a, b) => b[0].length - a[0].length)[0];
  if (named) return [{ key: named[0], root: named[1], entry: path === named[0] ? '' : path.slice(named[0].length + 1) }];
  if (path.includes(':')) return [];
  return sources.map(([key, root]) => ({ key, root, entry: path }));
}

// Resolve only registered logical sources. Never use the permissive external-/open path resolver here.
export async function resolveResourceReference(workspace, module, ref) {
  if (isPrivateModule(module)) throw unavailable();
  const parsed = parseReference(ref), matches = new Map();
  for (const candidate of candidates(module, parsed.path)) {
    let entry = candidate.entry;
    if (entry.split('/').some(part => part === '.' || part === '..' || !part) && entry !== '') continue;
    try {
      const root = await lstat(candidate.root);
      if (root.isFile()) {
        const label = module.resourceMeta?.[candidate.key]?.label;
        if (entry && ![basename(candidate.root), candidate.key, label].includes(entry)) continue;
        entry = '';
      }
      const id = resourceId(candidate.key);
      const path = await resourcePath(workspace, module, id, entry), info = await lstat(path);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) continue;
      const type = resourceType(path);
      if (!['pdf', 'markdown', 'code'].includes(type) || parsed.page && type !== 'pdf') continue;
      if (type === 'pdf' && parsed.line && !parsed.colonPage) continue;
      matches.set(path, { kind: type === 'pdf' ? 'pdf' : 'text', resourceId: id, entry,
        label: [module.resourceMeta?.[candidate.key]?.label ?? candidate.key, entry].filter(Boolean).join(' · '),
        line: type === 'pdf' ? null : parsed.line, endLine: type === 'pdf' ? null : parsed.endLine,
        page: parsed.page ?? (type === 'pdf' && parsed.colonPage ? parsed.line : null) });
    } catch (error) {
      if (!error.status && !['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) throw error;
    }
  }
  if (matches.size !== 1) throw unavailable();
  const current = await readModule(module.directory);
  if (isPrivateModule(current)) throw unavailable();
  if (JSON.stringify(current.resources) !== JSON.stringify(module.resources)) throw failure(409, 'STALE', '资料登记已变化，请重新定位。');
  return matches.values().next().value;
}
