import { startOs } from '../src/cli.js';
import { osStatus, withWorkspace } from './workspace-fixture.js';

try {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('请在交互式终端中运行验收。');
  console.log(`[M1] 真实 Codex 对话（临时工作区）：首条回复应为 ${osStatus}`);
  console.log('[M1] 再问“刚才的状态是什么？”验证同一会话，最后输入 /exit。');
  process.exitCode = await withWorkspace((workspace) => startOs(workspace,
    '不要调用工具。只输出启动上下文里 state.md 的 STATUS: 整行（含 STATUS:），不要解释，然后等我输入。'));
  console.log(`[M1] Codex 已退出（${process.exitCode}）。`);
} catch (error) {
  console.error(`[M1] ${error.message}`);
  process.exitCode = 1;
}
