import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, mkdir, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const entry = fileURLToPath(new URL('../src/ordo.js', import.meta.url));
const launcher = fileURLToPath(new URL('../src/desktop/launch.js', import.meta.url));
const repo = fileURLToPath(new URL('../', import.meta.url));
const hook = 'data:text/javascript,' + encodeURIComponent(`import {register} from 'node:module';register(${JSON.stringify(new URL('./entry-loader.js', import.meta.url).href)});`);

async function isolatedEntry(run) {
  const root = await mkdtemp(join(tmpdir(), 'ordo-entry-')); let sequence = 0;
  async function command(args, { available = true } = {}) {
    const trace = join(root, 'trace-' + ++sequence + '.jsonl');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', LOCALAPPDATA: root,
      ORDO_ENTRY_TRACE: trace, ORDO_ENTRY_AVAILABLE: available ? '1' : '0' };
    delete env.NODE_OPTIONS;
    const result = await exec(process.execPath, ['--import', hook, ...args], { env, windowsHide: true });
    const text = await readFile(trace, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
    return { ...result, calls: text.trim() ? text.trim().split('\n').map(line => JSON.parse(line)) : [] };
  }
  try { await run({ root, command }); }
  finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
}

function oneDesktop(calls) {
  assert.equal(calls.filter(call => call.kind === 'spawn').length, 1);
  assert.equal(calls.filter(call => call.kind === 'unref').length, 1);
  const spawn = calls.find(call => call.kind === 'spawn');
  assert.match(basename(spawn.file), /^electron(?:\.exe)?$/iu);
  assert.equal(basename(spawn.args[0]), 'main.js');
  assert.deepEqual({ detached: spawn.detached, windowsHide: spawn.windowsHide, stdio: spawn.stdio, electronRunAsNode: spawn.electronRunAsNode },
    { detached: true, windowsHide: true, stdio: 'ignore', electronRunAsNode: false });
  return spawn;
}

test('裸 ordo、--desktop 及直接 bin 均仅启动一次；单纯 import 无副作用', () => isolatedEntry(async ({ command }) => {
  for (const args of [[entry], [entry, '--desktop'], [launcher], ...(process.platform === 'win32' ? [[launcher.toLowerCase()]] : [])]) {
    const result = await command(args); oneDesktop(result.calls);
    if (args[0] === entry) assert.match(result.stdout, /已启动 ORDO 桌面书桌/u);
  }
  const imported = await command(['--input-type=module', '-e', `await import(${JSON.stringify(new URL('../src/desktop/launch.js', import.meta.url).href)});`]);
  assert.deepEqual(imported.calls, []);
  const extra = ['--safe-example', 'path with spaces & quotes'];
  const invoked = await command(['--input-type=module', '-e', `const {launchDesktop}=await import(${JSON.stringify(new URL('../src/desktop/launch.js', import.meta.url).href)});launchDesktop(${JSON.stringify(extra)});`]);
  assert.deepEqual(oneDesktop(invoked.calls).args.slice(1), extra);
}));

test('npm node_modules/ordo junction 的 bin 路径也能识别为直接入口', { skip: process.platform !== 'win32' }, () => isolatedEntry(async ({ root, command }) => {
  const packages = join(root, 'node_modules'); await mkdir(packages);
  const linked = join(packages, 'ordo'); await symlink(repo, linked, 'junction');
  try { oneDesktop((await command([join(linked, 'src/desktop/launch.js')])).calls); }
  finally { await unlink(linked); }
}));

test('--web/--attach 保持浏览器及附连语义，--tui/旧首问/--mobile 原参数不变', () => isolatedEntry(async ({ command }) => {
  assert.deepEqual((await command([entry, '--web', 'os'])).calls, [{ kind: 'browser', module: 'os' }]);
  assert.deepEqual((await command([entry, '--attach', 'os'])).calls, [{ kind: 'attach', module: 'os' }]);
  assert.deepEqual((await command([entry, '--web', 'os'], { available: false })).calls,
    [{ kind: 'browser', module: 'os' }, { kind: 'web', args: ['os'], browser: true }]);
  assert.deepEqual((await command([entry, '--attach'], { available: false })).calls,
    [{ kind: 'attach', module: null }, { kind: 'web', args: [], browser: false }]);
  const firstQuestion = '第一句 "原话"\n& 不交给 shell';
  for (const [args, expected] of [[['--tui', 'os', firstQuestion], ['os', firstQuestion]],
    [['os', firstQuestion], ['os', firstQuestion]], [['--mobile', 'os'], ['--mobile', 'os']]]) {
    assert.deepEqual((await command([entry, ...args])).calls, [{ kind: 'tui', args: expected }]);
  }
}));
