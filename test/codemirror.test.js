import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCodeMirror } from '../scripts/build-codemirror.mjs';
import { readShell } from '../src/web/shell.js';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

test('CodeMirror 单文件 ESM 可离线导入，锁定构建可复现并保留 MIT 许可', async () => {
  const result = await buildCodeMirror({ check: true });
  assert.deepEqual(result.imports, []);
  assert.deepEqual(result.exports, ['createCodeEditor', 'createCodeViewer', 'createMergeViewer']);
  const bundle = await import('../src/web/public/vendor/codemirror.js');
  for (const name of result.exports) assert.equal(typeof bundle[name], 'function');
  const source = await readFile(new URL('../src/web/public/vendor/codemirror.js', import.meta.url), 'utf8');
  assert.match(source, /Permission is hereby granted/u); assert.match(source, /@codemirror\/merge/u);
  assert.doesNotMatch(source, /\b(?:importScripts|new Worker|new SharedWorker)\s*\(|\bimport\s*\(/u);
});

test('干净 Electron Chromium 严格 self CSP：无外网、blob Worker、inline 样式豁免或浏览器扩展干扰', { skip: process.platform !== 'win32', timeout: 35000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ordo-editor-native-'));
  try {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    const { stdout, stderr } = await promisify(execFile)(createRequire(import.meta.url)('electron'), ['test/codemirror-native.js', root],
      { env, windowsHide: true, timeout: 30000 });
    assert.match(stdout, /CODEMIRROR_NATIVE_OK/u, stderr);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('shell 递归收录 vendor/codemirror.js 并纳入缓存版本与离线清单', async () => {
  const actual = await readShell();
  assert.ok(actual('vendor/codemirror.js')?.length > 1000);
  assert.match(actual('sw.js').toString(), /\/vendor\/codemirror\.js/u);
  const root = await mkdtemp(join(tmpdir(), 'ordo-editor-shell-'));
  try {
    await mkdir(join(root, 'vendor'));
    await writeFile(join(root, 'index.html'), 'isolated shell');
    await writeFile(join(root, 'sw.js'), await readFile(new URL('../src/web/public/sw.js', import.meta.url)));
    await writeFile(join(root, 'vendor/codemirror.js'), 'export const editor=1;');
    const before = (await readShell(root))('sw.js').toString();
    await writeFile(join(root, 'vendor/codemirror.js'), 'export const editor=2;');
    const after = (await readShell(root))('sw.js').toString();
    assert.notEqual(/const SHELL_CACHE = "([^"]+)"/u.exec(before)[1], /const SHELL_CACHE = "([^"]+)"/u.exec(after)[1]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('离线 PDF 在干净 Electron 中翻页、渲染与选区定位，零外网与 CSP 错误', {skip:process.platform!=='win32',timeout:25000},async()=>{
  const root=await mkdtemp(join(tmpdir(),'ordo-pdf-native-'));
  try {
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    const {stdout,stderr}=await promisify(execFile)(createRequire(import.meta.url)('electron'),['test/pdf-native.js',root],{env,windowsHide:true,timeout:20000});
    assert.match(stdout,/PDF_NATIVE_OK/u,stderr);
    const shell=await readShell();assert.ok(shell('vendor/pdf/worker.js'));
    assert.ok(shell('vendor/pdf/standard_fonts/FoxitSerif.pfb'));
    assert.ok(shell('vendor/pdf/cmaps/UniGB-UCS2-H.bcmap'));
  } finally {await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});
