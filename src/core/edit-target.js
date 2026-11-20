import { realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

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

async function file(path, create = false) {
  const info = await inspect(path);
  if (info && !info.isFile()) throw new Error(`目标不是文件：${path}`);
  if (!info && !create) throw new Error(`找不到文件：${path}`);
  return { path, missing: !info };
}

export async function resolveEditTarget(workspace, module, input) {
  const name = input.replace(/^(["'])(.*)\1$/u, '$2');
  if (!name.trim() || /[\x00-\x1f]/u.test(name)) throw new Error('请给出要编辑的文件名。');
  const global = join(workspace, 'global');
  if (name === 'focus' || name === 'hygiene') return file(join(global, name + '.md'));
  if (['state', 'memory', 'note'].includes(name)) {
    if (!module) throw new Error(`请先进入模块再编辑 ${name}。`);
    const target = await file(join(module.directory, name + '.md'), name !== 'state');
    return { ...target, createNote: name === 'note' && target.missing };
  }
  if (isAbsolute(name)) return file(resolve(name), true);
  const directory = module?.directory ?? workspace;
  const resources = Object.entries(module?.resources ?? {});
  const named = /^([^:]+):(.+)$/u.exec(name);
  if (named && resources.some(([key]) => key === named[1])) {
    const root = resolve(directory, module.resources[named[1]]);
    if (!(await inspect(root))?.isDirectory()) throw new Error(`资料根不是可用目录：${root}`);
    return file(await inRoot(root, named[2]), true);
  }
  if (name.includes(':')) throw new Error(`找不到指定资料根，或路径格式不正确：${name}`);
  const local = await inRoot(directory, name);
  if (!/^\.{1,2}[\\/]/u.test(name)) {
    const hits = [];
    for (const [key, value] of resources) {
      const root = resolve(directory, value);
      if (!(await inspect(root))?.isDirectory()) continue;
      const path = await inRoot(root, name);
      if ((await inspect(path))?.isFile()) hits.push({ key, path });
    }
    const unique = new Set(hits.map(({ path }) => path));
    if (unique.size > 1) throw new Error(`在多个资料根找到文件，请指定：${hits.map(({ key }) => key + ':' + name).join('、')}`);
    if (hits.length) return file(hits[0].path);
  }
  return file(local, true);
}
