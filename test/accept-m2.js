import { startTui } from '../src/tui/cli.js';
import { withWorkspace } from './workspace-fixture.js';

try {
  console.log('[M2] 临时工作区：在大厅输入「进入xv6模块」，直接看到已保存进度和下一步。');
  console.log('[M2] /list 回大厅后直接问「讲讲xv6调度器」；也可用 /use ops 切换。最后输入 /quit。');
  await withWorkspace(startTui, 'ordo-m2-');
  console.log('[M2] ORDO 已退出，临时工作区已清理。');
} catch (error) {
  console.error(`[M2] ${error.message}`);
  process.exitCode = 1;
}
