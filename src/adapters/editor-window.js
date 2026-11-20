import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchExternalEditor, prepareExternalEditor } from './external-editor.js';

const ownPath = fileURLToPath(import.meta.url);
const files = ['ready', 'saved', 'selection', 'done'];
const item = (directory, name) => join(directory, name + '.json');

async function write(directory, name, data) {
  const path = item(directory, name);
  await writeFile(path + '.tmp', JSON.stringify(data), 'utf8');
  await rename(path + '.tmp', path);
}

async function read(directory, name) {
  try { return await readFile(item(directory, name), 'utf8'); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function clean(directory) {
  for (const name of ['open', 'detached', ...files]) {
    for (const suffix of ['', '.tmp']) {
      await unlink(item(directory, name) + suffix).catch((error) => {
        if (error.code !== 'ENOENT' && error.code !== 'EPERM' && error.code !== 'EBUSY') throw error;
      });
    }
  }
  await rmdir(directory).catch((error) => {
    if (!['ENOENT', 'ENOTEMPTY', 'EBUSY', 'EPERM'].includes(error.code)) throw error;
  });
}

function windowsTerminal(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('wt.exe', args, { stdio: 'ignore', shell: false });
    child.once('spawn', resolve);
    child.once('error', (error) => reject(new Error('未能打开独立的 Windows Terminal 窗口。', { cause: error })));
  });
}

export async function openEditorWindow(target, notify, { launch = windowsTerminal, prepare = prepareExternalEditor } = {}) {
  if (process.platform !== 'win32' && launch === windowsTerminal) {
    throw new Error('独立 Vim 窗口当前需要 Windows Terminal。');
  }
  const invocation = await prepare(target);
  const directory = await mkdtemp(join(tmpdir(), 'ordo-vim-'));
  try {
    await write(directory, 'open', invocation);
    await launch(['-w', 'new', 'new-tab', '--title', 'ORDO Vim', process.execPath, ownPath, directory]);
  } catch (error) {
    await clean(directory);
    throw error;
  }

  const seen = new Map();
  const started = Date.now();
  let reading = false, detached = false, ended = false;
  async function drain() {
    if (reading || detached || ended) return;
    reading = true;
    try {
      for (const type of files) {
        const raw = await read(directory, type);
        if (!raw || seen.get(type) === raw || detached) continue;
        seen.set(type, raw);
        notify({ type, ...JSON.parse(raw) });
      }
      if (seen.has('done') || (!seen.has('ready') && Date.now() - started > 15_000)) {
        ended = true;
        clearInterval(timer);
        if (!seen.has('done')) notify({ type: 'done', error: 'Windows Terminal 未启动编辑器；可重试 /edit。' });
        await clean(directory);
      }
    } catch (error) {
      if (!detached) notify({ type: 'error', error: `编辑器同步失败：${error.message}` });
    } finally { reading = false; }
  }
  const timer = setInterval(() => void drain(), 150);
  timer.unref();
  return { async detach() {
    if (ended || detached) return;
    detached = true;
    clearInterval(timer);
    await write(directory, 'detached', {});
    if (await read(directory, 'done')) await clean(directory);
  } };
}

export async function runEditorWindow(directory) {
  let error;
  let ready;
  try {
    const invocation = JSON.parse(await read(directory, 'open'));
    await launchExternalEditor(invocation, directory, () => {
      ready = write(directory, 'ready', { path: invocation.target.path });
      void ready.catch(() => {});
    });
    await ready;
  } catch (cause) {
    error = cause.message;
    process.stderr.write(`ORDO Vim：${error}\n`);
  }
  try {
    await write(directory, 'done', { error });
    if (await read(directory, 'detached')) await clean(directory);
  } catch (cause) {
    if (cause.code !== 'ENOENT') throw cause;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await runEditorWindow(process.argv[2]);
}
