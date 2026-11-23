import assert from 'node:assert/strict';
import { appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { readEvolution, setReviewPermit } from '../src/core/evolution.js';
import { recentJournal } from '../src/core/session-log.js';
import { createPresenter } from '../src/tui/presenter.js';
import { terminalFrame } from '../src/tui/frame.js';
import { driveTerminal } from '../src/tui/terminal.js';
import { plain } from '../src/tui/layout.js';
import { withWorkspace } from './workspace-fixture.js';

async function until(check) {
  for (let i = 0; i < 180; i++) { if (await check()) return; await delay(20); }
  assert.fail('未等到预期状态。');
}
const empty = () => ({ state: null, memories: [], proposal: null, observations: [] });

test('普通终端入口：直接关窗接续，授权空闲复盘，审批、真实方法加载和回看', () => withWorkspace(async (workspace) => {
  const directory = join(workspace, 'modules/os'), skill = 'skills/trace.md';
  await appendFile(join(directory,'module.yaml'),'foreground: {model: lecturer, effort: high}\n');
  const file = (path) => readFile(join(directory, path), 'utf8');
  const original = await file(skill), before = await file('memory.md');
  const first = '以后都保留对象名，这次不要只列步骤。';
  let reviews = 0, calls = 0;
  const options = { initialModule: 'os', refreshEvery: 0, reviewIdleMs: 45,
    connect: async ({ context, loadSkill, onModelRun }) => ({
      async send(input, delta) {
        const selected = { requestedModel:'lecturer', requestedEffort:'high' };
        onModelRun(input === '同样方法再看一个对象' ? {...selected, reroutedTo:'other-model'} : selected);
        let text = '按对象串起了两步。';
        if (calls++ === 1) {
          assert.ok(context.includes(first));
          text = '仍接得上之前的提问。';
        } else if (input === '同样方法再看丙和丁') {
          text = '丙把对象移交给丁。'; // Correct-looking output alone does not prove the Skill was used.
        } else if (calls > 2) {
          const method = await loadSkill('trace');
          assert.match(method, /新的方法正文/);
          text = '甲把对象移交给乙。';
        }
        delta(text); return text;
      }, async refreshContext() {}, async close() {},
    }),
    reviewConnect: async ({ readOnly }) => ({
      async send(prompt, _, settings) {
        reviews++;
        assert.equal(readOnly, true);
        assert.equal(settings.model, undefined); assert.equal(settings.effort, undefined);
        const input = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)), t = input.turns[0];
        assert.equal(t.modelRun.requestedModel,'lecturer');
        if (t.user === '同样方法再看一个对象') assert.equal(t.modelRun.reroutedTo,'other-model');
        const quote = { role: 'user', turn: t.id, quote: t.user };
        return JSON.stringify(!input.observe.length ? { ...empty(),
          state: { text: 'STATUS: 已讲交接，未验证\n下一步：核对下一个对象。', evidence: [quote] },
          memories: [{ turn: t.id, quote: '以后都保留对象名', conflictsWith: null }],
          proposal: { file: skill, remove: original, insert: '新的方法正文：讲清移交双方。', expected: '下次说明双方。',
            reason: '缺少当前交接的主体。', evidence: [quote] },
        } : { ...empty(), observations: [{ id: input.observe[0].id, turn: t.id, status: 'behavior_changed',
          note: '一定只是 Skill 导致质量上升。', evidence: { role: 'assistant', turn: t.id, quote: t.assistant } }] });
      }, async close() {},
    }),
  };
  let view = await createPresenter(workspace, options);
  const screen = () => terminalFrame(view.snapshot(), [], 0, Infinity, 72, 29).lines.map(plain).join('\n');
  try {
    await view.submit(first);
    assert.equal(await file('memory.md'), before);
    assert.doesNotMatch(await file('state.md'), /交接，未验证/);
    await view.shutdown();
    view = await createPresenter(workspace, options);
    assert.match(screen(), /最近提问：以后都保留对象名/);
    await view.submit('还能接续吗？');
    await view.submit('/evolve on');
    assert.match(screen(), /消耗额度或产生费用/);
    await view.submit('n');
    await delay(70);
    assert.equal(reviews, 0);
    await view.submit('/evolve on'); await view.submit('y');
    await until(() => view.snapshot().reviewHint.includes('改进'));
    assert.match(await file('state.md'), /已讲交接，未验证/);
    assert.match(await file('memory.md'), /以后都保留对象名/);
    assert.equal(await file(skill), original);
    await view.submit('/evolve');
    assert.equal(view.snapshot().approvalKind, 'evolution');
    assert.match(screen(), /下次应看到：下次说明双方/);
    await view.submit('y');
    assert.match(await file(skill), /新的方法正文/);
    await view.submit('同样方法再看丙和丁');
    assert.deepEqual((await recentJournal(directory)).at(-1).skills, []);
    await until(async () => (await readEvolution(directory)).history.at(-1)?.observation?.status === 'not_loaded');
    await view.submit('同样方法再看一个对象');
    const turns = await recentJournal(directory);
    assert.equal(turns.length, 4);
    assert.equal(turns.at(-1).skills[0].path, skill);
    await until(async () => (await readEvolution(directory)).history.at(-1)?.observation?.status === 'behavior_changed');
    await view.submit('/evolve');
    assert.match(view.snapshot().body, /已观察到行为变化.*甲把对象移交给乙/);
    const {observation,evidence}=(await readEvolution(directory)).history.at(-1);
    assert.equal(observation.modelRun.reroutedTo,'other-model');
    assert.equal(evidence[0].modelRun.reroutedTo,undefined);
    assert.doesNotMatch(view.snapshot().body, /一定只是 Skill/);
    assert.match(view.snapshot().body, /模型条件.+请求 lecturer.*服务端改派至 other-model/);
    assert.equal(reviews, 3);
    await view.submit('/close'); assert.ok(view.snapshot().home);
  } finally { await view.shutdown(); }
}));

test('已授权模块：普通对话后立即结束，切去其他模块也能完成原复盘，重开后真正读到新记忆', () => withWorkspace(async workspace => {
  const dir = join(workspace,'modules/os'), ops = join(workspace,'modules/ops');
  await setReviewPermit(dir, 'on');
  const preference = '以后讲交接时保留双方名字';
  const finish = Promise.withResolvers();
  let started = 0, mountedContext;
  const opts = {initialModule:'os',refreshEvery:0,reviewIdleMs:230,
    connect:async ({context}) => {
      mountedContext = context;
      return {async send(_, emit) { const text='甲把队列交给乙。'; emit(text); return text; }, async close(){}, async refreshContext(){}};
    },
    reviewConnect:async ({directory,readOnly}) => ({async send(prompt) {
      ++started; assert.equal(directory,dir); assert.equal(readOnly,true);
      const {turns} = JSON.parse(prompt.slice(prompt.lastIndexOf('\n')+1));
      const last = turns.at(-1); assert.equal(last.user,'对，这样就清楚了。'+preference);
      await finish.promise;
      return JSON.stringify({...empty(), memories:[{turn:last.id,quote:preference,conflictsWith:null}]});
    }, async close(){} })
  };
  let view = await createPresenter(workspace,opts);
  try {
    await view.submit('上一轮只有函数名，请解释谁把队列交给谁。');
    await view.submit('对，这样就清楚了。'+preference);
    await view.submit('/close'); assert.ok(view.snapshot().home);
    await until(()=>started===1);
    await view.submit('/use ops');
    assert.equal(view.snapshot().module,'ops');
    assert.equal(view.snapshot().reviewRunning,true); // resident maintenance must wait even after the originating module unmounts
    await view.submit('这个模块的独立问题');
    assert.ok(!mountedContext.includes(preference));
    finish.resolve();
    await until(async()=> (await readEvolution(dir)).cursor>0 && !view.snapshot().reviewRunning);
    assert.equal((await readEvolution(dir)).permit,'on'); assert.equal((await readEvolution(ops)).cursor,0);
    await view.shutdown(); view=await createPresenter(workspace,opts);
    await view.submit('接着讲');
    assert.ok(mountedContext.includes('- '+preference));
    assert.ok(!mountedContext.includes('对，这样就清楚了。'));
    assert.equal(started,1);
  } finally {finish.resolve(); await view.shutdown();}
}));

test('后台引文不足不写入、不自动重试；新挂载重试相同批次需再次确认', () => withWorkspace(async (workspace) => {
  const directory = join(workspace, 'modules/os');
  let calls = 0;
  const reviewed = [];
  const options = { initialModule: 'os', refreshEvery: 0, reviewIdleMs: 10,
    connect: async () => ({ async send(_, emit) { emit('可接续'); return '可接续'; }, async close() {} }),
    reviewConnect: async () => ({ async send(prompt) {
      reviewed.push(JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)).turns.map(t => t.id));
      const result = empty();
      if (++calls === 1) result.state = {text:'STATUS: 无依据不能写', evidence:[]};
      return JSON.stringify(result);
    }, async close() {} }) };
  let view = await createPresenter(workspace, options);
  try {
    await view.submit('问题'); await view.submit('/evolve on'); await view.submit('y');
    await until(() => view.snapshot().reviewHint.includes('未自动重试'));
    assert.match(view.snapshot().reviewHint, /state\.evidence：收到 0 条.*额度.*\/evolve retry.*y/);
    const rejected = await readEvolution(directory);
    assert.equal(rejected.permit, 'held'); assert.equal(rejected.cursor, 0); assert.equal(rejected.pending, null);
    await view.shutdown(); view = await createPresenter(workspace, options);
    await delay(50); assert.equal(calls, 1);
    await view.submit('/evolve retry'); await view.submit('n'); await delay(25); assert.equal(calls, 1);
    await view.submit('/evolve retry'); await view.submit('y');
    await until(async () => (await readEvolution(directory)).permit === 'on' && (await readEvolution(directory)).cursor > 0);
    assert.equal(calls, 2);
    assert.deepEqual(reviewed[1], reviewed[0]);
    await view.submit('/evolve off'); assert.equal((await readEvolution(directory)).permit, 'off');
  } finally { await view.shutdown(); }
}));

test('窄栏实际键盘入口 /evolve on → n，再开启 → y，均不发无数据的模型请求', () => withWorkspace(async (workspace) => {
  const dir = join(workspace, 'modules/os');
  const presenter = await createPresenter(workspace, { initialModule: 'os', refreshEvery: 0, reviewIdleMs: 15,
    connect: () => assert.fail('无新对话时无需模型') });
  const input = Object.assign(new PassThrough(), { setRawMode() {} }), screen = [];
  const output = Object.assign(new Writable({ write(chunk, _, done) {
    for (const [, row, line] of chunk.toString().matchAll(/\x1b\[(\d+);1H(.*?)\x1b\[0m\x1b\[K/gu)) screen[Number(row) - 1] = plain(line);
    done();
  } }), { columns: 60, rows: 23 });
  const running = driveTerminal(presenter, { input, output });
  const see = (s) => until(() => screen.join('\n').includes(s)).catch(() => assert.fail(s + '\n' + screen.join('\n')));
  try {
    input.write('/evolve on\r'); await see('可能消耗额度');
    input.write('n'); await see('没有变更复盘授权'); assert.notEqual((await readEvolution(dir)).permit, 'on');
    input.write('/evolve on\r'); await see('[y] 授权'); input.write('y');
    await see('本模块已授权'); assert.equal((await readEvolution(dir)).permit, 'on');
  } finally { input.end(); await running; }
}));
