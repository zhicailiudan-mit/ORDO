#!/usr/bin/env node
import { runTuiCommand } from './tui/cli.js';
import { launchDesktop } from './desktop/launch.js';

const args = process.argv.slice(2);
if (!args.length || args[0] === '--desktop') {
  try {
    if (args.length > 1) throw Error('用法：ordo [--desktop]');
    launchDesktop();
    console.log('已启动 ORDO 桌面书桌。');
  } catch (error) { console.error('ORDO：' + error.message); process.exitCode = 1; }
} else if (args[0] === '--web' || args[0] === '--attach') {
  try {
    const [module] = args.slice(1);
    if (args.length > 2 || module?.startsWith('-')) throw Error('用法：ordo --web [模块 ID]');
    const {openResidentDesktop, attachIfEnabled} = await import('./web/resident.js');
    const attach = args[0] === '--attach';
    if (!await (attach ? attachIfEnabled : openResidentDesktop)(module))
      await (await import('./web/cli.js')).runWeb(args.slice(1),undefined,{browser:!attach});
  }
  catch (error) { console.error('ORDO：' + error.message); process.exitCode = 1; }
} else await runTuiCommand(args[0]==='--tui' ? args.slice(1) : args);
