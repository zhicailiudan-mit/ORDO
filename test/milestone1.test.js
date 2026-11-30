import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { runCodex } from '../src/adapters/codex.js';
import { assembleContext } from '../src/core/context.js';
import { scanModules } from '../src/core/modules.js';
import { osStatus, privateResource, withWorkspace } from './workspace-fixture.js';

test('动态发现模块，只用 state.md 首行作为进度', () => withWorkspace(async (workspace) => {
  const modules = await scanModules(workspace);
  assert.deepEqual(modules.map(({ id, status }) => [id, status]), [
    ['ops', 'STATUS: OPS_ONLY'],
    ['os', osStatus],
  ]);
  const [, os] = modules;
  assert.deepEqual(os.aliases, ['os', 'xv6']);
  assert.equal(os.resources.xv6, privateResource);
  await writeFile(join(os.directory, 'state.md'), 'STATUS: 读完了首节\n', 'utf8');
  assert.equal((await scanModules(workspace))[1].status, 'STATUS: 读完了首节');
}));

test('单模块上下文只有全局规则、目标模块资料与指针', () => withWorkspace(async (workspace) => {
  const [ops, os] = await scanModules(workspace);
  const operator = '测试规则：用中文回答。\n只在我明确要求时提供表格；完成后先核对实际入口。';
  await writeFile(join(workspace, 'global', 'operator.md'), operator, 'utf8');
  const context = await assembleContext(workspace, os);
  for (const text of ['测试规则', '测试焦点', osStatus, '下一步：查验状态交接。', '测试记忆', 'skills/trace.md', privateResource]) {
    assert.ok(context.includes(text), text);
  }
  assert.doesNotMatch(context, /OPS_ONLY|SKILL_BODY|EVIDENCE_BODY|INCIDENT_BODY/);
  const operatorBlock = '[全局工作提示词：operator.md]\n' + operator;
  assert.ok(context.includes(operatorBlock));
  assert.equal(context.split(operator).length, 2);
  assert.doesNotMatch(context, /默认不用 Markdown 表格/u);
  const minimal = await assembleContext(workspace, ops);
  assert.ok(minimal.includes(operatorBlock));
  assert.ok(minimal.includes('STATUS: OPS_ONLY'));
  assert.doesNotMatch(minimal, /测试记忆|ORDO_M1_CONTEXT_OK|trace\.md/);
  assert.match(minimal, /\[外部资料路径\]\n无/);
}));

test('坏模块本机诊断并隔离，不阻断健康模块', () => withWorkspace(async (workspace) => {
  const directory = join(workspace, 'modules', 'os');
  const state = join(directory, 'state.md');
  await writeFile(state, '# 不是状态\n', 'utf8');
  {const modules=await scanModules(workspace);assert.equal(modules.some(m=>m.id==='os'),false);assert.equal(modules.some(m=>m.id==='ops'),true);assert.equal(modules.problems[0].label,'os');}
  await writeFile(state, `${osStatus}\n${'\n'.repeat(30)}`, 'utf8');
  {const modules=await scanModules(workspace);assert.equal(modules.some(m=>m.id==='os'),false);assert.equal(modules.some(m=>m.id==='ops'),true);assert.equal(modules.problems[0].label,'os');}
  await rm(state);
  {const modules=await scanModules(workspace);assert.equal(modules.some(m=>m.id==='os'),false);assert.equal(modules.some(m=>m.id==='ops'),true);assert.equal(modules.problems[0].label,'os');}
  await writeFile(join(directory, 'module.yaml'), 'name: [', 'utf8');
  {const modules=await scanModules(workspace);assert.equal(modules.some(m=>m.id==='os'),false);assert.equal(modules.some(m=>m.id==='ops'),true);assert.equal(modules.problems[0].label,'os');}
  await writeFile(join(directory, 'module.yaml'), 'name: 模块\nforeground: {effort: high}\n');
  {const modules=await scanModules(workspace);assert.equal(modules.some(m=>m.id==='os'),false);assert.equal(modules.some(m=>m.id==='ops'),true);assert.equal(modules.problems[0].label,'os');}
}));

test('启动 Codex 继承 stdio，以 Full Access 传递原样 prompt 和模块目录', async () => {
  const prompt = '状态："汉字"\nC:\\资料\\foo & bar';
  const directory = join('目录 含空格', 'os');
  const launch = foreground => runCodex({ directory, prompt, foreground }, (bin, args, options) => {
    assert.equal(bin, process.env.CODEX_BIN || (process.platform === 'win32' ? 'codex.exe' : 'codex'));
    assert.deepEqual(args, [
      '--sandbox', 'danger-full-access', '--ask-for-approval', 'never',
      ...(foreground ? ['--model', 'gpt-6.1-terra', '-c', 'model_reasoning_effort="high"'] : []),
      '--disable', 'hooks', '--disable', 'apps', '--no-daemon', '--no-alt-screen', '--', prompt,
    ]);
    assert.deepEqual(options, { cwd: directory, stdio: 'inherit', shell: false });
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('close', 7, null));
    return child;
  });
  assert.equal(await launch(), 7);
  assert.equal(await launch({model:'gpt-6.1-terra',effort:'high'}), 7);
});

function installTestEnv(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const previous = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
}

function missingBinary() {
  const child = new EventEmitter();
  queueMicrotask(() => child.emit('error', Object.assign(new Error('spawn'), { code: 'ENOENT' })));
  return child;
}

test('Windows PATH 只有 npm 入口时用 Node 启动，原样传递提示词', { skip: process.platform !== 'win32' }, (t) =>
  withWorkspace(async (workspace) => {
    const prefix = join(workspace, 'npm 含空格');
    const launcher = join(prefix, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    await mkdir(dirname(launcher), { recursive: true });
    await writeFile(launcher, '');
    await writeFile(join(prefix, 'codex.cmd'), '');
    installTestEnv(t, { PATH: `"${prefix}"`, CODEX_BIN: undefined });
    const prompt = '状态："汉字"\n& echo %PATH%';
    const attempts = [];
    const exit = await runCodex({ directory: workspace, prompt }, (bin, args, options) => {
      attempts.push(bin);
      if (attempts.length === 1) return missingBinary();
      assert.equal(args[0], launcher);
      assert.deepEqual(args.slice(-2), ['--', prompt]);
      assert.deepEqual(options, { cwd: workspace, stdio: 'inherit', shell: false });
      const child = new EventEmitter();
      queueMicrotask(() => child.emit('close', 0, null));
      return child;
    });
    assert.deepEqual(attempts, ['codex.exe', process.execPath]);
    assert.equal(exit, 0);
  }));

test('既无原生程序也无 npm 入口时提示 PATH 和 CODEX_BIN', async (t) => {
  installTestEnv(t, { PATH: '', CODEX_BIN: undefined });
  await assert.rejects(runCodex({ directory: '.', prompt: '测试' }, missingBinary), /PATH.*CODEX_BIN/);
});

test('显式 CODEX_BIN 不存在时报告该路径，不自动换程序', async (t) => {
  installTestEnv(t, { CODEX_BIN: 'missing-codex.exe' });
  const attempts = [];
  await assert.rejects(runCodex({ directory: '.', prompt: '测试' }, (bin) => {
    attempts.push(bin);
    return missingBinary();
  }), /missing-codex\.exe/);
  assert.deepEqual(attempts, ['missing-codex.exe']);
});
