import { fileURLToPath, pathToFileURL } from 'node:url';
import { runCodex } from './adapters/codex.js';
import { assembleContext } from './core/context.js';
import { scanModules } from './core/modules.js';

const defaultWorkspace = fileURLToPath(new URL('../workspace/', import.meta.url));

export async function startOs(workspace = defaultWorkspace, firstMessage = '请简短说明当前模块的进展，然后等我输入。') {
  const modules = await scanModules(workspace);
  const module = modules.find(({ id }) => id === 'os');
  if (!module) throw new Error('找不到 os 模块，请检查 workspace/modules/os/module.yaml。');
  const context = await assembleContext(workspace, module, { hygieneSignals: false });
  return runCodex({ directory: module.directory, foreground: module.foreground, prompt: `${context}\n\n[用户开场]\n${firstMessage}` });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('请在交互式终端中运行 ORDO。');
    process.exitCode = await startOs();
  } catch (error) {
    console.error(`ORDO：${error.message}`);
    process.exitCode = 1;
  }
}
