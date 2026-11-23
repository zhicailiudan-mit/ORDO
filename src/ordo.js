#!/usr/bin/env node
import { runTuiCommand } from './tui/cli.js';

const args = process.argv.slice(2);
if (args[0] === '--web') {
  try {
    const [module] = args.slice(1);
    if (args.length > 2 || module?.startsWith('-')) throw Error('用法：ordo --web [模块 ID]');
    if (!await (await import('./web/resident.js')).attachIfEnabled(module)) await (await import('./web/cli.js')).runWeb(args.slice(1));
  }
  catch (error) { console.error('ORDO：' + error.message); process.exitCode = 1; }
} else await runTuiCommand(args);
