import { fileURLToPath, pathToFileURL } from 'node:url';
import { keepMobileViewport, openMobileTerminal } from '../adapters/herdr-mobile.js';
import { cleanupScreenshots, readWindowsClipboard, writeWindowsClipboard } from '../adapters/windows-clipboard.js';
import { createPresenter } from './presenter.js';
import { driveTerminal } from './terminal.js';

const workspaceRoot = fileURLToPath(new URL('../../workspace/', import.meta.url));

export function parseTuiArgs(args) {
  const mobile = args[0] === '--mobile';
  if (mobile) args = args.slice(1);
  if (args[0] === '--mobile' || args.length > 2 || args.length === 2 && !args[1].trim()) {
    throw new Error('用法：ordo [--mobile] [模块 ID ["首句问题"]]。');
  }
  return { initialModule: args[0], firstQuestion: args[1], ...(mobile ? { mobile } : {}) };
}

export async function startTui(workspace = workspaceRoot, { initialModule, firstQuestion } = {}) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('请在交互式终端中运行 ORDO。');
  let releaseViewport;
  const mobile = process.env.ORDO_HERDR_MOBILE === '1';
  const alma = Boolean(process.env.ALMA_APP_PATH);
  if (mobile) {
    delete process.env.ORDO_HERDR_MOBILE;
    releaseViewport = await keepMobileViewport(process.env.HC_TERMINAL_SOCKET, process.env.HC_TERMINAL_ID);
    process.stdout.write('\x1b]0;ordo-mobile\x07');
  }
  try {
    await cleanupScreenshots(workspace).catch((error) => console.error('ORDO：未能清理临时截图：' + error.message));
    await driveTerminal(await createPresenter(workspace, { initialModule }), { firstQuestion,
      replayable: alma, scrollKeys: alma || mobile,
      clipboard: () => readWindowsClipboard(workspace),
      copyText: process.platform === 'win32' ? writeWindowsClipboard : undefined });
  } finally { releaseViewport?.(); }
}

export async function runTuiCommand(args = process.argv.slice(2)) {
  try {
    const options = parseTuiArgs(args);
    if (options.mobile) {
      const { address } = await openMobileTerminal({ cwd: fileURLToPath(new URL('../../', import.meta.url)),
        entry: fileURLToPath(new URL('../ordo.js', import.meta.url)), args: args.slice(1) });
      console.log(`在 Alma 的 Herdr 列表打开 ordo-mobile（${address}），切到「终端」。`);
    } else await startTui(workspaceRoot, options);
  } catch (error) {
    console.error(`ORDO：${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runTuiCommand();
}
