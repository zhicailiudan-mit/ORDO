import { spawn } from 'node:child_process';
import { access, stat, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, join } from 'node:path';

async function isExecutable(path) {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch { return false; }
}

export async function findZed(env = process.env, platform = process.platform) {
  const windows = platform === 'win32';
  const name = windows ? 'zed.exe' : 'zed';
  for (const directory of (env.PATH ?? '').split(delimiter)) {
    if (!directory.trim()) continue;
    const candidate = join(directory.trim().replace(/^"(.*)"$/u, '$1'), name);
    if (await isExecutable(candidate)) return candidate;
  }
  if (windows && env.LOCALAPPDATA) {
    const candidate = join(env.LOCALAPPDATA, 'Programs', 'Zed', 'bin', name);
    if (await isExecutable(candidate)) return candidate;
  }
  throw new Error('找不到 Zed CLI。请将 Zed 的 bin 目录加入 PATH。');
}

export async function openInZed({ paths, createNote, initialContent, repository, line, column }, { locate = findZed, launch = spawn } = {}) {
  const executable = await locate();
  if (createNote || initialContent !== undefined) {
    try { await writeFile(paths[0], initialContent ?? '', { flag: 'wx' }); } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  const args = [...(repository ? ['-a'] : []), '--', ...paths.map((path) => line ? `${path}:${line}:${column ?? 1}` : path)];
  await launchDetached(executable, args, {}, launch);
}

export async function launchDetached(executable, args, options = {}, launch = spawn) {
  await new Promise((resolve, reject) => {
    const child = launch(executable, args, { ...options, detached: true, stdio: 'ignore', shell: false, windowsHide: true });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}
