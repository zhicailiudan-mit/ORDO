import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { readArchiveFile, readGlobalArchiveFile, saveArchive } from './archive-files.js';
import { locked } from './file-lock.js';

const empty = () => ({ cursor: 0, pending: null, history: [], recent: [] });
const info = async (path) => lstat(path).catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
const workspaceOf = directory => resolve(directory,'../..');
const isGlobal = c => c.scope==='global' && c.file==='global/memory.md';
const readChange = (directory,c) => isGlobal(c) ? readGlobalArchiveFile(workspaceOf(directory),'memory.md') : readArchiveFile(directory,c.file);
const changeLock = (directory,changes,run) => changes.some(isGlobal)
  ? locked(join(workspaceOf(directory),'global'),'memory',run,true) : run();

async function location(directory, create = false) {
  const root = join(directory, 'sessions');
  if (!(await info(directory))?.isDirectory()) throw new Error('模块目录不可用。');
  if (!await info(root) && create) await mkdir(root).catch((e) => { if (e.code !== 'EEXIST') throw e; });
  const folder = await info(root);
  if (folder && !folder.isDirectory()) throw new Error('sessions 必须是模块内的普通目录。');
  const path = join(root, 'evolution.json');
  const target = folder && await info(path);
  if (target && !target.isFile()) throw new Error('复盘记录必须是普通文件。');
  return { root, path, exists: Boolean(target) };
}

export async function readEvolution(directory) {
  const { path, exists } = await location(directory);
  if (!exists) return empty();
  const book = JSON.parse(await readFile(path, 'utf8'));
  if (!Number.isSafeInteger(book.cursor) || book.cursor < 0 || !Array.isArray(book.history) ||
      !Array.isArray(book.recent) || !Object.hasOwn(book, 'pending')) throw new Error('模块复盘记录无效，未覆盖。');
  return book;
}

async function write(directory, book) {
  const { root, path } = await location(directory, true);
  const temporary = join(root, '.evolve-' + randomUUID());
  try {
    const fd = await open(temporary, 'wx');
    try { await fd.writeFile(JSON.stringify(book, null, 2) + '\n'); await fd.sync(); }
    finally { await fd.close(); }
    await rename(temporary, path);
  } finally { await unlink(temporary).catch((e) => { if (e.code !== 'ENOENT') throw e; }); }
}

// Caller holds the module lock. A killed process may leave a sealed decision whose
// files are only partially published. Never overwrite a third (human-edited) value.
async function finish(directory, previous, next, changes) {
  const outstanding = [];
  for (const change of changes) {
    const { file, before, after } = change;
    const disk = await readChange(directory,change);
    if (disk === after) continue;
    if (disk !== before) {
      await write(directory, previous);
      throw new Error(file + ' 已被编辑，保留磁盘原文；未推进本次复盘。');
    }
    outstanding.push(change);
  }
  if (outstanding.length) await saveArchive({ directory, workspace:workspaceOf(directory),
    changes: outstanding.map(c=>isGlobal(c)?{...c,file:'memory.md'}:c), conflict: '复盘期间被编辑，保留磁盘原文。' });
  await write(directory, next);
  return next;
}

export async function recoverEvolution(directory) {
  const { applying, ...book } = await readEvolution(directory);
  return applying ? changeLock(directory,applying.changes,()=>finish(directory, book, applying.next, applying.changes)) : book;
}

export async function commitEvolution(directory, previous, next, changes = []) {
  if (!changes.length) { await write(directory, next); return; }
  return changeLock(directory,changes,async()=>{
    for (const change of changes) {
      if ((await readChange(directory, change)) !== change.before) throw new Error(change.file + ' 已被编辑，保留磁盘原文。');
    }
    await write(directory, { ...previous, applying: { next, changes } });
    await finish(directory, previous, next, changes);
  });
}
