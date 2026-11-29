import { link, lstat, mkdir, mkdtemp, readFile, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function topicFile(topic) {
  if (typeof topic !== 'string' || !/^[a-z0-9][a-z0-9-]{0,47}$/u.test(topic) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/iu.test(topic))
    throw Error('长期主题名无效。');
  return 'memory/' + topic + '.md';
}
const topicPath = file => typeof file === 'string' && file.startsWith('memory/') && topicFile(file.slice(7,-3)) === file;

async function info(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function readArchiveFile(directory, file) {
  if (file !== 'state.md' && file !== 'memory.md' && !topicPath(file) && !(typeof file === 'string' && file.startsWith('skills/') &&
      /^skills\/(?!con[./]|prn[./]|aux[./]|nul[./]|(?:com|lpt)[1-9][./])[a-z0-9][a-z0-9-]{0,62}(?:\.md|\/SKILL\.md)$/iu.test(file))) {
    throw new Error('不允许归档到当前模块的状态、记忆或 Skill 以外的路径。');
  }
  return readScopedFile(directory, file);
}

export function readGlobalArchiveFile(workspace, file) {
  if (!['hygiene.md','incidents.json','memory.md'].includes(file)) throw new Error('不允许归档此全局文件。');
  return readScopedFile(join(workspace, 'global'), file);
}

async function readScopedFile(directory, file) {
  if (!(await info(directory))?.isDirectory()) throw new Error('归档目标目录不可用。');
  if (file.startsWith('skills/') || file.startsWith('memory/')) {
    const folder = file.split('/')[0];
    const parent = await info(join(directory, folder));
    if (!parent) return null;
    if (!parent.isDirectory()) throw new Error(folder + ' 必须是模块内的普通目录。');
    if (file.split('/').length === 3 && !(await info(join(directory, ...file.split('/').slice(0, 2))))?.isDirectory()) {
      throw new Error('目录式 Skill 必须使用已有的普通目录。');
    }
  }
  const path = join(directory, file);
  const target = await info(path);
  if (!target) return null;
  if (!target.isFile() || target.nlink !== 1) throw new Error(`${file} 不是独立普通文件，已阻止归档覆盖。`);
  const bytes = await readFile(path);
  try {
    return utf8.decode(bytes);
  } catch {
    throw new Error(`${file} 不是有效 UTF-8 文本，已阻止归档覆盖。`);
  }
}

export async function saveArchive({ directory, workspace, changes, conflict = '在归档期间已变化，请重新 /close review。' }) {
  const target = ({ file, scope }) => join(scope === 'global' ? join(workspace, 'global') : directory, file);
  async function expect(entry, previous) {
    const value = entry.scope === 'global'
      ? await readGlobalArchiveFile(workspace, entry.file)
      : await readArchiveFile(directory, entry.file);
    if (value !== previous) throw new Error(`${entry.file} ${conflict}`);
  }
  const ordered = [...changes.filter(({ file }) => file !== 'state.md'), ...changes.filter(({ file }) => file === 'state.md')];
  for (const entry of ordered) await expect(entry, entry.before);
  // Stage all writes and recovery copies on the same volume before publishing.
  const stage = await mkdtemp(join(directory, '.ordo-archive-'));
  const applied = [];
  const created = [];
  let failure;
  let warning;
  try {
    for (const [i, entry] of ordered.entries()) {
      if (entry.after !== null) await writeFile(join(stage, `${i}-new`), entry.after, { flag: 'wx' });
      if (entry.before !== null) await writeFile(join(stage, `${i}-prior`), entry.before, { flag: 'wx' });
    }
    for (const folder of ['skills','memory']) {
      const path = join(directory, folder);
      if (ordered.some(({ file, scope }) => scope !== 'global' && file.startsWith(folder + '/')) && !await info(path)) {
        await mkdir(path); created.push(path);
      }
    }
    for (const [i, entry] of ordered.entries()) {
      await expect(entry, entry.before);
      const path = target(entry);
      const staged = join(stage, `${i}-new`);
      if (entry.after === null) await unlink(path);
      else if (entry.before === null) { await link(staged, path); applied.push(i); await unlink(staged); continue; }
      else await rename(staged, path);
      applied.push(i);
    }
  } catch (error) {
    const recovery = [];
    for (const i of applied.reverse()) {
      const entry = ordered[i];
      const { file, before, after } = entry;
      try {
        await expect(entry, after);
        const path = target(entry);
        if (before === null) await unlink(path);
        else await rename(join(stage, `${i}-prior`), path);
      } catch {
        recovery.push(file);
      }
    }
    for (const path of created.reverse()) {
      try { await rmdir(path); } catch { recovery.push(path); }
    }
    failure = recovery.length
      ? new Error(`${error.message}；这些路径未能自动恢复：${recovery.join('、')}。恢复副本：${stage}`)
      : error;
    if (recovery.length) throw failure;
  }
  try {
    await rm(stage, { recursive: true, force: true, maxRetries: 5 });
  } catch {
    warning = `有临时文件未能清理：${stage}`;
  }
  if (failure) throw warning ? new Error(`${failure.message}；${warning}`) : failure;
  return warning;
}
