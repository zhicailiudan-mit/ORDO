#!/usr/bin/env node
import { runTuiCommand } from './tui/cli.js';

const args = process.argv.slice(2);
if (args[0] === '--web') {
  try { await (await import('./web/cli.js')).runWeb(args.slice(1)); }
  catch (error) { console.error('ORDO：' + error.message); process.exitCode = 1; }
} else await runTuiCommand(args);
