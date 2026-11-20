import { execFile, spawn } from 'node:child_process';
import { access, stat, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const windowed = process.platform === 'win32';

async function executable(path) {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch { return false; }
}

async function locate(name) {
  if (isAbsolute(name) || /[\\/]/u.test(name)) return await executable(name) ? resolve(name) : undefined;
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const path = join(dir.replace(/^"(.*)"$/u, '$1'), name);
    if (windowed && !name.toLowerCase().endsWith('.exe') && await executable(path + '.exe')) return path + '.exe';
    if (await executable(path)) return path;
  }
}

function argumentsOf(raw) {
  const parts = raw.match(/"[^"]*"|'[^']*'|[^\s'"]+|["']/gu) ?? [];
  if (parts.some((part) => part === '"' || part === "'")) throw new Error('EDITOR 的引号没有闭合。');
  return parts.map((part) => /^(["'])(.*)\1$/u.exec(part)?.[2] ?? part);
}

export async function prepareExternalEditor(target) {
  const configured = process.env.EDITOR?.trim();
  const [name, ...args] = configured ?
    isAbsolute(configured) && await executable(configured) ? [configured] : argumentsOf(configured) : ['vim'];
  if (!name) throw new Error('EDITOR 没有指定可执行程序。');
  let executablePath = await locate(name);
  if (!configured && !executablePath && windowed) {
    const git = await locate('git');
    if (git) {
      const result = await exec(git, ['--exec-path'], { windowsHide: true }).catch(() => undefined);
      if (result?.stdout.trim()) {
        const bundled = resolve(result.stdout.trim(), '../../../usr/bin/vim.exe');
        if (await executable(bundled)) executablePath = bundled;
      }
    }
  }
  if (!executablePath) throw new Error(`找不到编辑器 ${name}。可用 EDITOR 指定终端编辑器的可执行文件。`);
  const vim = /^(?:n?vim|vi)(?:\.exe)?$/iu.test(basename(executablePath));
  const parent = dirname(target.path);
  let parentExists;
  try { parentExists = (await stat(parent)).isDirectory(); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (!parentExists && !vim) throw new Error(`父目录不存在：${parent}。用 Vim 打开可在首次保存时创建目录。`);
  if (vim) args.push('-S', fileURLToPath(new URL('./ordo-editor.vim', import.meta.url)).replaceAll('\\', '/'));
  if (!parentExists) args.push('-c', "autocmd BufWritePre <buffer> call mkdir(expand('<afile>:p:h'), 'p')");
  if (vim) args.push('--');
  const bin = dirname(executablePath);
  const gitVim = windowed && vim && await executable(join(bin, 'cygpath.exe'));
  const environment = gitVim ? { PATH: bin + delimiter + (process.env.PATH ?? ''),
    HOME: (process.env.HOME || homedir()).replaceAll('\\', '/') } : {};
  return { executablePath, args: [...args, target.path], target, environment };
}

export async function launchExternalEditor({ executablePath, args, target, environment }, bridge, onSpawn = () => {}, start = spawn) {
  if (target.createNote) {
    try { await writeFile(target.path, '', { flag: 'wx' }); } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  await new Promise((resolve, reject) => {
    const child = start(executablePath, args, { stdio: 'inherit', shell: false,
      env: { ...process.env, ...environment, ORDO_EDITOR_BRIDGE: bridge } });
    child.once('error', reject);
    child.once('spawn', onSpawn);
    child.once('close', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`编辑器退出（${signal ?? code}）。`));
    });
  });
}
