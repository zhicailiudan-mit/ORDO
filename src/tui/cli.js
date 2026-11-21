import { fileURLToPath, pathToFileURL } from 'node:url';
import { cleanupScreenshots, readWindowsClipboard, writeWindowsClipboard } from '../adapters/windows-clipboard.js';
import { createPresenter } from './presenter.js';
import { driveTerminal } from './terminal.js';

const workspaceRoot = fileURLToPath(new URL('../../workspace/', import.meta.url));

export function parseTuiArgs(args) {
  if (args.length > 2 || args.length === 2 && !args[1].trim()) {
    throw new Error('用法：ordo [模块 ID ["首句问题"]]。');
  }
  return { initialModule: args[0], firstQuestion: args[1] };
}

export async function startTui(workspace = workspaceRoot, { initialModule, firstQuestion } = {}) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('请在交互式终端中运行 ORDO。');
  await cleanupScreenshots(workspace).catch((error) => console.error('ORDO：未能清理临时截图：' + error.message));
  await driveTerminal(await createPresenter(workspace, { initialModule }), { firstQuestion,
    clipboard: () => readWindowsClipboard(workspace),
    copyText: process.platform === 'win32' ? writeWindowsClipboard : undefined });
}

export async function runTuiCommand(args = process.argv.slice(2)) {
  try {
    await startTui(workspaceRoot, parseTuiArgs(args));
  } catch (error) {
    console.error(`ORDO：${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runTuiCommand();
}
