#!/usr/bin/env node
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {realpathSync} from 'node:fs';
const require=createRequire(import.meta.url);

export function launchDesktop(extraArgs = []) {
  const electron=require('electron');
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  const child=spawn(electron,[fileURLToPath(new URL('./main.js',import.meta.url)),...extraArgs],{detached:true,windowsHide:true,stdio:'ignore',env});
  child.on('error',error=>{console.error('ORDO：桌面未启动：'+error.message);process.exitCode=1;});
  child.unref();
  return child;
}

// npm bin paths can traverse a package junction; importing the launcher must never launch a second shell.
let entry = false;
try {
  const path = process.argv[1] && realpathSync(process.argv[1]), self = realpathSync(fileURLToPath(import.meta.url));
  entry = Boolean(path && (process.platform === 'win32' ? path.toLowerCase() === self.toLowerCase() : path === self));
}
catch { /* An import from node -e has no file entry. */ }
if (entry) launchDesktop(process.argv.slice(2));
