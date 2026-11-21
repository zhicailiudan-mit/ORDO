import { realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { reference } from './references.js';
import { goalSkeleton } from './goal.js';

async function inspect(path) {
  try { return await stat(path); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function inside(root, path) {
  const part = relative(root, path);
  return part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part);
}

async function inRoot(root, name) {
  const path = resolve(root, name);
  if (!inside(root, path)) throw new Error('相对路径不能越出所属目录；要打开其他位置，请给绝对路径。');
  const boundary = await realpath(root);
  let parent = path;
  while (!await inspect(parent)) parent = dirname(parent);
  if (!inside(boundary, await realpath(parent))) throw new Error(`路径指向目录之外：${path}`);
  return path;
}

async function target(path, create = false) {
  const info = await inspect(path);
  if (info && !info.isFile() && !info.isDirectory()) throw new Error(`目标不是文件或目录：${path}`);
  if (!info && !create) throw new Error(`找不到文件：${path}`);
  if (!info && !(await inspect(dirname(path)))?.isDirectory()) throw new Error(`父目录不存在：${dirname(path)}`);
  return { paths: [path], missing: !info };
}

export async function resolveOpenTarget(workspace, module, input, { existingOnly = false } = {}) {
  const parsed = reference(input);
  if (parsed?.url) return { url: parsed.url };
  if (parsed?.line || parsed?.page || /^\s*["'<]?file:/iu.test(input)) {
    if (!parsed) throw new Error('引用不是可打开的本地文件。');
    const file = await resolvePath(workspace, module, parsed.path, true);
    if (file.paths.length !== 1 || !(await inspect(file.paths[0]))?.isFile()) throw new Error('行号或页码必须指向一个文件。');
    const { line, column, page } = parsed;
    return { ...file, ...(line && { line, column }), ...(page && { page }) };
  }
  if (existingOnly && !parsed) throw new Error('引用不是可打开的文件或网页。');
  return resolvePath(workspace, module, existingOnly ? parsed.path : input, existingOnly);
}

async function resolvePath(workspace, module, input, existingOnly) {
  const name = input.trim().replace(/^(["'])(.*)\1$/u, '$2');
  if (!name.trim() || /[\x00-\x1f]/u.test(name)) throw new Error('请给出要打开的文件或目录。');
  const global = join(workspace, 'global');
  if (name === 'focus' || name === 'hygiene') return target(join(global, name + '.md'));
  const directory = module?.directory ?? workspace;
  const resources = Object.entries(module?.resources ?? {});
  if (name === 'repo') {
    if (!module) throw new Error('请先进入模块再打开资料根。');
    if (!resources.length) throw new Error('当前模块未在 module.yaml 登记资料根。');
    const paths = await Promise.all(resources.map(async ([label, value]) => {
      const path = resolve(directory, value);
      if (!(await inspect(path))?.isDirectory()) throw new Error(`资料根 ${label} 不可用：${path}`);
      return path;
    }));
    return { paths: [...new Set(paths)], repository: true };
  }
  if (name === 'goal') {
    if (!module) throw new Error('请先进入模块再打开 goal。');
    const path = await inRoot(directory, 'goal.md');
    const info = await inspect(path);
    if (info && !info.isFile()) throw new Error(`目标不是文件：${path}`);
    const file = await target(path, !existingOnly);
    return file.missing ? { ...file, initialContent: goalSkeleton } : file;
  }
  if (['state', 'memory', 'note'].includes(name)) {
    if (!module) throw new Error(`请先进入模块再打开 ${name}。`);
    const file = await target(join(directory, name === 'note' ? 'notes.md' : name + '.md'), !existingOnly && name !== 'state');
    return { ...file, createNote: name === 'note' && file.missing };
  }
  if (isAbsolute(name)) return target(resolve(name), !existingOnly);
  const named = /^([^:]+):(.+)$/u.exec(name) ?? /^([^/\\]+)[/\\](.+)$/u.exec(name);
  if (named && resources.some(([key]) => key === named[1])) {
    const root = resolve(directory, module.resources[named[1]]);
    if (!(await inspect(root))?.isDirectory()) throw new Error(`资料根不是可用目录：${root}`);
    return target(await inRoot(root, named[2]), !existingOnly);
  }
  if (name.includes(':')) throw new Error(`找不到指定资料根，或路径格式不正确：${name}`);
  const local = await inRoot(directory, name);
  if (!/^\.{1,2}[\\/]/u.test(name)) {
    const hits = [];
    for (const [key, value] of resources) {
      const root = resolve(directory, value);
      if (!(await inspect(root))?.isDirectory()) continue;
      const path = await inRoot(root, name);
      const info = await inspect(path);
      if (info?.isFile() || info?.isDirectory()) hits.push({ key, path });
    }
    const unique = new Set(hits.map(({ path }) => path));
    if (unique.size > 1) throw new Error(`在多个资料根找到文件，请指定：${hits.map(({ key }) => key + ':' + name).join('、')}`);
    if (hits.length) return target(hits[0].path);
  }
  return target(local, !existingOnly);
}
