import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { PassThrough, Writable } from 'node:stream';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { proposeArchive } from '../src/core/archive.js';
import { saveArchive } from '../src/core/archive-files.js';
import { openLobby } from '../src/core/lobby.js';
import { driveTerminal } from '../src/tui/terminal.js';
import { terminalFrame } from '../src/tui/frame.js';
import { createPresenter } from '../src/tui/presenter.js';
import { plain } from '../src/tui/layout.js';
import { withWorkspace } from './workspace-fixture.js';


const progressLine = (state, memory) => '\n\n[[ORDO_PROGRESS: ' + JSON.stringify({ state, memory }) + ']]';
const completedState = 'STATUS: 已讲到 ret_from_fork_asm\n下一步：查 fork_frame.regs 如何恢复用户态。';

test('完整一轮立即保存；不走 /close 也能接续，/close 只显示磁盘内容', () => withWorkspace(async (workspace) => {
  const directory = join(workspace, 'modules', 'os');
  const statePath = join(directory, 'state.md');
  const memoryPath = join(directory, 'memory.md');
  const original = await readFile(memoryPath, 'utf8');
  const lesson = '每次只追一个边界；讲过不等于理解。';
  let calls = 0;
  let latestContext;
  const connect = async ({ context }) => {
    latestContext = context;
    return {
      async send(_input, delta, options) {
        assert.equal(options?.outputSchema, undefined);
        if (++calls > 1) {
          assert.match(_input, /查 fork_frame\.regs/u);
          assert.match(latestContext, /已讲到 ret_from_fork_asm[\s\S]*下一步：查 fork_frame\.regs/u);
          const reply = '接着看 ' + 'fork_frame.regs。' + progressLine(null, [lesson]);
          delta(reply);
          return reply;
        }
        const reply = '已讲完新 task 的首次内核入口。' + progressLine(completedState, [lesson, lesson]);
        for (const char of reply) delta(char);
        return reply;
      },
      async close() {},
    };
  };
  const first = await openLobby(workspace, { connect, initialModule: 'os' });
  const live = [];
  first.listen(() => live.push(first.snapshot().body));
  try {
    await first.submit('继续上一节');
    assert.match(first.snapshot().mounted.state, /fork_frame\.regs/u);
    assert.ok(live.every((view) => !view.includes('ORDO_PROGRESS')));
    assert.equal(await readFile(statePath, 'utf8'), completedState.replace(/\n/g, '\r\n') + '\r\n');
    assert.equal(await readFile(memoryPath, 'utf8'), original + '\n\n- ' + lesson + '\n');
    assert.equal(calls, 1);
  } finally { await first.shutdown(); }
  assert.equal(await readFile(join(workspace, 'modules', 'ops', 'state.md'), 'utf8'), 'STATUS: OPS_ONLY\n');

  const seen = await createPresenter(workspace, { connect, initialModule: 'os', refreshEvery: 0 });
  try {
    await seen.quickKey('enter');
    assert.equal(calls, 2);
    await seen.submit('/close');
    assert.equal(seen.snapshot().home, true);
    assert.equal(seen.snapshot().approval, false);
    assert.equal(seen.snapshot().archiveReceipt, true);
    assert.match(seen.snapshot().note, /已保存的状态与记忆[\s\S]*fork_frame\.regs[\s\S]*讲过不等于理解/u);
    const frame = terminalFrame({ ...seen.snapshot(), scrollKeys: true }, [], 0, Infinity, 44, 15);
    const screen = frame.lines.map(plain).join('\n');
    assert.match(screen, /已保存的状态与记忆[\s\S]*ret_from_fork_asm[\s\S]*↑\/↓/u);
    assert.equal(calls, 2);
    assert.equal(await readFile(memoryPath, 'utf8'), original + '\n\n- ' + lesson + '\n');
  } finally { await seen.shutdown(); }
}));

test('未完成、非法回执和并发改动不污染已保存的数据', () => withWorkspace(async (workspace) => {
  const dir = join(workspace, 'modules', 'os');
  const state = join(dir, 'state.md'), memory = join(dir, 'memory.md');
  const before = await Promise.all([readFile(state, 'utf8'), readFile(memory, 'utf8')]);
  const external = 'STATUS: 用户手工更新\n';
  let mode;
  const lobby = await openLobby(workspace, { initialModule: 'os', connect: async () => ({
    async send(_text, delta) {
      let reply = '本轮答复' + progressLine(completedState, ['不应写入']);
      if (mode === 'invalid') reply = '本轮答复' + progressLine('缺 STATUS', ['不应写入']);
      if (mode === 'duplicate') reply += progressLine(completedState, ['不应写入']);
      if (mode === 'missing') reply = '本轮答复';
      if (mode === 'conflict') await writeFile(state, external);
      delta(reply);
      if (mode === 'failed') throw new Error('正在流式返回时断开');
      return reply;
    },
    async close() {},
  }) });
  try {
    for (mode of ['failed', 'invalid', 'duplicate', 'missing', 'conflict']) {
      await lobby.submit('继续');
      assert.equal(await readFile(state, 'utf8'), mode === 'conflict' ? external : before[0]);
      assert.equal(await readFile(memory, 'utf8'), before[1]);
      if (mode !== 'failed') assert.match(lobby.snapshot().progressWarning, /未自动保存/u);
      assert.doesNotMatch(lobby.snapshot().body, /ORDO_PROGRESS/u);
    }
  } finally { await lobby.shutdown(); }
}));

const skill = {
  action: 'create', file: 'schedule-trace.md',
  content: '# 调度追踪\n先圈定切换点，再按进程和 CPU 对照日志；交接处必须匹配。',
  reason: '下次面对日志可直接定位和核对切换点。',
};

const draft = {
  state: 'STATUS: 已完成调度追踪\n下一步：核对调用栈。',
  memory: {
    entries: ['没有实测输出时只写待验证。', '先给心智模型再讲细节。', '保留原始函数名。', '区分源码版本。'],
    reason: '用户明确纠正过结论口径。',
  },
  skills: [skill, {
    action: 'create', file: 'source-reading.md',
    content: '# 源码阅读\n先选一个能用调用链回答的问题，再用小例子检查解释。',
    reason: '下次读新机制时可直接复用。',
  }],
  hygiene: { incidents: [], sample: null },
};

function model(proposal) {
  return {
    async send(input, onDelta, options) {
      if (!options) { onDelta?.('收到本轮记录。'); return; }
      assert.equal(options.outputSchema.properties.skills.type, 'array');
      return JSON.stringify(proposal);
    },
    async close() {},
  };
}

async function start(workspace, proposal = draft) {
  const lobby = await openLobby(workspace, { connect: async () => model(proposal) });
  await lobby.submit('/use os');
  await lobby.submit('本轮记录');
  await lobby.submit('/close review');
  return lobby;
}

test('预览和 n 不动磁盘；y 可保存多条记忆和多个 Skill，下一会话可读取', () => withWorkspace(async (workspace) => {
  const directory = join(workspace, 'modules', 'os');
  const collect = async () => Promise.all([
    readFile(join(directory, 'state.md'), 'utf8'), readFile(join(directory, 'memory.md'), 'utf8'),
    readdir(join(directory, 'skills')),
  ]);
  const before = await collect();
  for (const choice of ['n', 'y']) {
    const lobby = await start(workspace);
    assert.equal(lobby.snapshot().approval, true);
    assert.match(lobby.snapshot().body, /原文：[\s\S]*拟写：[\s\S]*用户明确纠正过结论口径/);
    assert.match(lobby.snapshot().body, /skills\/schedule-trace\.md[\s\S]*理由：下次面对日志[\s\S]*skills\/source-reading\.md/);
    await lobby.submit('/use ops');
    assert.equal(lobby.snapshot().approval, true);
    assert.deepEqual(await collect(), before);
    await lobby.submit(choice);
    assert.equal(lobby.snapshot().approval, false);
    assert.match(lobby.snapshot().header, /MODULE: lobby/);
    if (choice === 'n') assert.deepEqual(await collect(), before);
    else assert.match(lobby.snapshot().body, /STATUS: 已完成调度追踪/);
    await lobby.shutdown();
  }
  const [state, memory, skills] = await collect();
  assert.equal(state, draft.state.replace(/\n/g, '\r\n') + '\r\n');
  assert.equal(memory, before[1] + '\n\n' + draft.memory.entries.map((entry) => '- ' + entry + '\n').join(''));
  assert.deepEqual(skills.sort(), ['schedule-trace.md', 'source-reading.md', 'trace.md']);
  for (const { file, content } of draft.skills) {
    assert.equal(await readFile(join(directory, 'skills', file), 'utf8'), content + '\n');
  }
  let usedContext;
  const next = await openLobby(workspace, { connect: async ({ context }) => {
    usedContext = context;
    return model(draft);
  } });
  await next.submit('/use os');
  await next.submit('从上次继续');
  assert.ok(usedContext.includes('STATUS: 已完成调度追踪'));
  assert.ok(usedContext.includes(draft.memory.entries[0]));
  assert.ok(usedContext.includes('skills/schedule-trace.md'));
  assert.ok(!usedContext.includes(skill.content));
  await next.shutdown();
}, 'ordo-m3-'));

test('可补强已有 Skill，不抹掉原文；跳过已经存在的记忆条目', () => withWorkspace(async (workspace) => {
  const directory = join(workspace, 'modules', 'os');
  const file = join(directory, 'skills', 'trace.md');
  const old = await readFile(file, 'utf8');
  const existingState = await readFile(join(directory, 'state.md'), 'utf8');
  const content = '## 校验\n核对交接前后的 CPU 编号。';
  const archive = await proposeArchive(workspace, directory, model({
    state: existingState,
    memory: { ...draft.memory, entries: ['测试记忆：先复述，再求证。'] },
    skills: [{ ...skill, action: 'append', file: 'skills/trace.md', content }],
    hygiene: draft.hygiene,
  }));
  assert.deepEqual(archive.changes.map(({ file }) => file), ['skills/trace.md']);
  await saveArchive(archive);
  assert.equal(await readFile(file, 'utf8'), old + '\n\n' + content + '\n');
}, 'ordo-m3-'));

test('预览后文件被编辑，y 不覆盖，也不写其它文件', () => withWorkspace(async (workspace) => {
  const lobby = await start(workspace);
  const directory = join(workspace, 'modules', 'os');
  const state = join(directory, 'state.md');
  await writeFile(state, 'STATUS: 用户的更新\n');
  await lobby.submit('y');
  assert.match(lobby.snapshot().body, /state\.md 在归档期间已变化/);
  assert.equal(lobby.snapshot().approval, false);
  assert.equal(await readFile(state, 'utf8'), 'STATUS: 用户的更新\n');
  assert.deepEqual(await readdir(join(directory, 'skills')), ['trace.md']);
  assert.match(await readFile(join(directory, 'memory.md'), 'utf8'), /^测试记忆：先复述，再求证。$/);
  await lobby.shutdown();
}, 'ordo-m3-'));

test('非法状态、重复写入目标、越界 Skill 路径不会进入预览', () => withWorkspace(async (workspace) => {
  const directory = join(workspace, 'modules', 'os');
  for (const [proposal, error] of [
    [{ ...draft, state: '没有 STATUS' }, /STATUS/],
    [{ ...draft, state: 'STATUS: 有效\n' + '下一行\n'.repeat(30) }, /30 行/],
    [{ ...draft, skills: [skill, { ...skill, file: 'skills/Schedule-Trace/SKILL.md' }] }, /多次修改.*schedule-trace\.md/],
    [{ ...draft, skills: [{ ...skill, file: 'skills/../memory.md' }] }, /文件名无效.*skills\/\.\.\/memory\.md/],
    [{ ...draft, skills: [{ ...skill, file: 'ops/skills/work.md' }] }, /文件名无效/],
    [{ ...draft, skills: [{ ...skill, file: 'skills/AUX.md' }] }, /文件名无效/],
    [{ ...draft, skills: [{ ...skill, file: 'trace.md' }] }, /与磁盘.*不一致/],
  ]) await assert.rejects(proposeArchive(workspace, directory, model(proposal)), error);
  await mkdir(join(workspace, 'outside-skills'));
  const ops = join(workspace, 'modules', 'ops');
  await symlink(join(workspace, 'outside-skills'), join(ops, 'skills'), 'junction');
  await assert.rejects(proposeArchive(workspace, ops, model(draft)), /普通目录/);
  assert.deepEqual(await readdir(join(workspace, 'outside-skills')), []);
}, 'ordo-m3-'));

test('Other 只说方法，归档预览显示实际 Skill 名，y 写入后大厅首屏可见回执', { timeout: 12_000 }, () => withWorkspace(async (workspace) => {
  const instructions = '把这次按源码对照两条分支的做法做成 Skill，偏好继续留在记忆。';
  const directory = join(workspace, 'modules', 'os', 'skills');
  const name = 'compare-kernel-branches.md';
  const content = '# 对照内核分支\n在同一版本定位两条分支，按真实源码核对字段差异。';
  const first = { ...draft, skills: [] };
  let previews = 0;
  const presenter = await createPresenter(workspace, { initialModule: 'os', refreshEvery: 0, connect: async () => ({
    async send(input, delta, options) {
      if (!options?.outputSchema) {
        assert.doesNotMatch(input, /\[内置 Skill：create-skill\]/u);
        delta('已说明源码对照方法。');
        return '已说明源码对照方法。';
      }
      assert.match(input, /\[内置 Skill：create-skill\][\s\S]*何时用、怎么做、如何知道做对了/u);
      if (!previews++) return JSON.stringify(first);
      assert.ok(input.includes(JSON.stringify(instructions)));
      return JSON.stringify({ ...first, skills: [
        { ...skill, file: '`skills\\Compare-Kernel-Branches\\SKILL.md`', content },
        { ...skill, file: 'skills/Kernel-Checkpoint' },
      ] });
    },
    async close() {},
  }) });
  await presenter.submit('怎样核对两条分支？');
  const input = Object.assign(new PassThrough(), { setRawMode() {} });
  const screen = [];
  const output = Object.assign(new Writable({ write(chunk, _encoding, done) {
    for (const [, row, line] of chunk.toString().matchAll(/\x1b\[(\d+);1H(.*?)\x1b\[0m\x1b\[K/gu)) {
      screen[Number(row) - 1] = plain(line);
    }
    done();
  } }), { columns: 72, rows: 25 });
  const running = driveTerminal(presenter, { input, output });
  async function see(pattern) {
    for (let i = 0; i < 200 && !pattern.test(screen.join('\n')); i++) await delay(15);
    assert.match(screen.join('\n'), pattern);
  }
  try {
    input.write('/close review\r');
    await see(/归档预览/);
    assert.doesNotMatch(screen.join('\n'), /compare-kernel-branches/);
    input.write('o');
    await see(/Enter 生成新版/);
    input.write(`\x1b[200~${instructions}\x1b[201~\r`);
    await see(/skills\/compare-kernel-branches\.md · 新建/);
    await see(/skills\/kernel-checkpoint\.md · 新建/);
    assert.deepEqual(await readdir(directory), ['trace.md']);
    input.write('y');
    await see(/lobby[\s\S]*已保存：[\s\S]*skills\/compare-kernel-branches\.md/);
    assert.equal(await readFile(join(directory, name), 'utf8'), content + '\n');
    assert.ok((await readdir(directory)).includes('kernel-checkpoint.md'));
    assert.equal(previews, 2);
  } finally { input.end(); await running; }
}));

test('Windows 覆写失败时回滚已写入的记忆和 Skill', { skip: process.platform !== 'win32' }, () => withWorkspace(async (workspace) => {
  const directory = join(workspace, 'modules', 'os');
  const state = join(directory, 'state.md');
  const memory = join(directory, 'memory.md');
  const archive = await proposeArchive(workspace, directory, model(draft));
  const before = await readFile(memory, 'utf8');
  await chmod(state, 0o444);
  try {
    await assert.rejects(saveArchive(archive), /EPERM|EACCES/);
    assert.equal(await readFile(memory, 'utf8'), before);
    assert.deepEqual(await readdir(join(directory, 'skills')), ['trace.md']);
    assert.ok(!(await readdir(directory)).some((entry) => entry.startsWith('.ordo-archive-')));
  } finally {
    await chmod(state, 0o644);
  }
}, 'ordo-m3-'));

test('终端显示审批后才接收单键，粘贴的 y 不保存', async () => {
  const input = Object.assign(new PassThrough(), { setRawMode() {} });
  const output = Object.assign(new PassThrough(), { columns: 80, rows: 24 });
  const calls = [];
  let listener;
  let view = { header: '[ORDO]', body: '工作中', busy: true, approval: false };
  const lobby = {
    snapshot: () => view,
    listen(fn) { listener = fn; return () => {}; },
    async submit(key) {
      calls.push(key);
      view = { ...view, stopped: true };
      listener();
    },
    async shutdown() {},
  };
  const task = driveTerminal(lobby, { input, output });
  input.emit('keypress', 'y', { name: 'y' });
  view = { ...view, busy: false, approval: true };
  listener();
  input.emit('keypress', 'y', { name: 'y' });
  await new Promise(setImmediate);
  input.write('\x1b[200~y\x1b[201~');
  assert.deepEqual(calls, []);
  input.emit('keypress', 'n', { name: 'n' });
  await task;
  assert.deepEqual(calls, ['n']);
});

test('Other 可补充多行要求；失败保留之前草案，仅 y 写入最新预览', () => withWorkspace(async (workspace) => {
  const path = join(workspace, 'modules', 'os', 'state.md');
  const memory = join(workspace, 'modules', 'os', 'memory.md');
  const saved = await readFile(path, 'utf8');
  const oldMemory = await readFile(memory, 'utf8');
  const correction = '删掉记忆\n下一步补充锁的检查。';
  const revised = { ...draft, state: 'STATUS: 追踪完成\n下一步：检查锁。', memory: null };
  let attempt = 0;
  const lobby = await openLobby(workspace, { connect: async () => ({
    ...model(draft),
    async send(input, delta, options) {
      if (!options) { delta?.('正在学习调度。'); return '正在学习调度。'; }
      if (!attempt++) return JSON.stringify(draft);
      assert.ok(input.includes(JSON.stringify(draft)));
      assert.ok(input.includes(JSON.stringify(correction)));
      if (attempt === 2) throw new Error('连接失败');
      return JSON.stringify(revised);
    },
  }) });
  try {
    await lobby.submit('/use os');
    await lobby.submit('记下本轮进度');
    await lobby.submit('/close review');
    assert.equal(lobby.snapshot().approval, true);
    await lobby.submit('other ' + correction);
    assert.match(lobby.snapshot().body, /已完成调度追踪[\s\S]*保留原草案/);
    await lobby.submit('other ' + correction);
    assert.match(lobby.snapshot().body, /STATUS: 追踪完成/);
    assert.doesNotMatch(lobby.snapshot().body, /── memory\.md/u);
    assert.equal(await readFile(path, 'utf8'), saved);
    await lobby.submit('y');
    assert.match(await readFile(path, 'utf8'), /下一步：检查锁。/);
    assert.equal(await readFile(memory, 'utf8'), oldMemory);
  } finally { await lobby.shutdown(); }
}));
