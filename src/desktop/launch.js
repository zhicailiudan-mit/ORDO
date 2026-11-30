#!/usr/bin/env node
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url),electron=require('electron');
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const child=spawn(electron,[fileURLToPath(new URL('./main.js',import.meta.url))],{detached:true,windowsHide:true,stdio:'ignore',env});
child.on('error',()=>{process.exitCode=1;});child.unref();
