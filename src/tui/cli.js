import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPresenter } from './presenter.js';
import { driveTerminal } from './terminal.js';

const workspaceRoot = fileURLToPath(new URL('../../workspace/', import.meta.url));

export async function startTui(workspace = workspaceRoot) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('请在交互式终端中运行 ORDO。');
  await driveTerminal(await createPresenter(workspace));
}

export async function runTuiCommand() {
  try {
    await startTui();
  } catch (error) {
    console.error(`ORDO：${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runTuiCommand();
}
