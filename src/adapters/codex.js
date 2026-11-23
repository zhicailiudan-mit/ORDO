import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { constants } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

export const codexSandbox = 'danger-full-access';

function findWindowsNpmLauncher() {
  for (const entry of (process.env.PATH ?? '').split(delimiter)) {
    const directory = entry.trim().replace(/^"(.*)"$/, '$1');
    if (!isAbsolute(directory) || !existsSync(join(directory, 'codex.cmd'))) continue;
    const launcher = join(directory, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    if (existsSync(launcher)) return launcher;
  }
}

function runChild(launch, executable, args, directory) {
  return new Promise((resolve, reject) => {
    const child = launch(executable, args, { cwd: directory, stdio: 'inherit', shell: false });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      resolve(code ?? 128 + (constants.signals[signal] ?? 0));
    });
  });
}

export async function withCodexCommand(args, invoke) {
  const override = process.env.CODEX_BIN;
  const windows = process.platform === 'win32';
  const executable = override || (windows ? 'codex.exe' : 'codex');
  try {
    return await invoke(executable, args);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const launcher = windows && !override && findWindowsNpmLauncher();
    // Run the same JS entry as npm's shim, without feeding the prompt to cmd.exe.
    if (launcher) return invoke(process.execPath, [launcher, ...args]);
    const choices = windows ? 'codex.exe 或 npm 安装的 codex.cmd' : 'codex';
    throw new Error(`找不到 ${executable}；请将 ${choices} 加入 PATH，或用 CODEX_BIN 指定原生可执行文件。`, { cause: error });
  }
}

export function runCodex({ directory, prompt, foreground }, launch = spawn) {
  return withCodexCommand([
    '--sandbox', codexSandbox, '--ask-for-approval', 'never',
    ...(foreground ? ['--model', foreground.model] : []),
    ...(foreground?.effort ? ['-c', 'model_reasoning_effort=' + JSON.stringify(foreground.effort)] : []),
    '--disable', 'hooks', '--disable', 'apps', '--no-daemon', '--no-alt-screen', '--', prompt,
  ], (executable, args) => runChild(launch, executable, args, directory));
}
