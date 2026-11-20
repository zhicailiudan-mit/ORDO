#!/usr/bin/env node
import { runTuiCommand } from './tui/cli.js';

await runTuiCommand(process.argv.slice(2));
