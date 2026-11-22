import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { decideEvolution, evolutionStatus, previewEvolution, readEvolution, reflectModule } from '../src/core/evolution.js';
import { skillVersion } from '../src/core/skills.js';
import { withWorkspace } from './workspace-fixture.js';

const turn = (seq, user, assistant, skills = []) =>
  ({ id: 'turn-' + seq, seq, user, assistant, mode: 'EXPLORE', status: 'complete', skills });
const first = turn(1, '以后都先描述交接对象。', '这次先说明交接对象。');
const proof = (t, role = 'user') => ({ turn: t.id, role, quote: t[role] });
const shape = (extra = {}) => ({ state: null, memories: [], proposal: null, observations: [], ...extra });
const input = (s) => JSON.parse(s.slice(s.lastIndexOf('\n') + 1));
const patch = (t = first, file = 'skills/trace.md', remove = 'SKILL_BODY_NOT_IN_CONTEXT') => ({
  file, remove, insert: '用交接对象描述协作。', reason: '相同任务已发现叙述缺口。',
  expected: '可比任务中说明交接前后的对象。', evidence: [proof(t), proof(t, 'assistant')],
});
const fixture = (fn) => withWorkspace((workspace) => {
  const directory = join(workspace, 'modules/os');
  return fn({ workspace, directory, read: (file) => readFile(join(directory, file), 'utf8'),
    write: (file, text) => writeFile(join(directory, file), text) });
});
test('独立复盘：原话 → 自动断点/显式偏好 → 精准修订 → 同一文件版本实际使用 → 观察', () => fixture(async (ctx) => {
  const file = 'skills/mechanism/SKILL.md';
  await mkdir(join(ctx.directory, 'skills/mechanism'));
  await ctx.write(file, '保持整体目标。\r\n逐项讲解。\r\n');
  const off = await readEvolution(ctx.directory);
  assert.equal(off.cursor, 0);
  const proposed = await reflectModule({ ...ctx, turns: [first], ask: async (prompt) => {
    const { turns, skills } = input(prompt);
    assert.equal(turns[0].id, first.id);
    assert.equal(skills[file], await ctx.read(file));
    return JSON.stringify(shape({ state: { text: 'STATUS: 已讲对象，未考核\n下一步：看协作。', evidence: [proof(first)] },
      memories: [{ turn: first.id, quote: first.user, conflictsWith: null }], proposal: patch(first, file, '逐项讲解。') }));
  } });
  assert.match(await ctx.read('state.md'), /^STATUS: 已讲对象/);
  assert.match(await ctx.read('memory.md'), /以后都先描述交接对象/);
  assert.match(previewEvolution(proposed.pending), /− 逐项讲解。\n\+ 用交接对象描述协作。/);
  assert.match(await ctx.read(file), /逐项讲解/);
  const revision = await decideEvolution({ ...ctx, decision: 'o', feedback: '先解释谁交给谁', id: proposed.pending.id,
    ask: async () => JSON.stringify({ ...patch(first, file, '逐项讲解。'), insert: '先交代谁把对象交给谁。' }) });
  await assert.rejects(decideEvolution({ ...ctx, decision: 'y', id: proposed.pending.id }), /已变化/);
  await decideEvolution({ ...ctx, decision: 'y', id: revision.pending.id });
  const published = await ctx.read(file);
  assert.equal(published, '保持整体目标。\r\n先交代谁把对象交给谁。\r\n');
  let book = await readEvolution(ctx.directory);
  assert.match(evolutionStatus(book), /等待可比任务/);
  const id = revision.pending.id;
  const t2 = turn(2, '再讲进程之间的另一种协作。', 'A 把对象交给 B。', [{ path: file, version: skillVersion(published) }]);
  await reflectModule({ ...ctx, turns: [t2], ask: async () => JSON.stringify(shape({ observations: [
    { id, turn: t2.id, status: 'behavior_changed', note: '回答明确列出双方。', evidence: proof(t2, 'assistant') },
  ] })) });
  book = await readEvolution(ctx.directory);
  assert.match(evolutionStatus(book), /已观察到行为变化.*A 把对象交给 B/);
  const t3 = turn(3, '请再讲一次。', '列出函数。');
  await reflectModule({ ...ctx, turns: [t3], ask: async () => JSON.stringify(shape({ observations: [
    { id, turn: t3.id, status: 'recurred', note: '不能把没载入算作规则失效。', evidence: proof(t3) },
  ] })) });
  assert.match(evolutionStatus(await readEvolution(ctx.directory)), /未加载该版本/);
}));
test('拒绝后同一经历不再结算，EXAM 和中断不进状态与记忆', () => fixture(async (ctx) => {
  const result = await reflectModule({ ...ctx, turns: [first], ask: async () => JSON.stringify(shape({ proposal: patch() })) });
  const unchanged = await ctx.read('skills/trace.md');
  await decideEvolution({ ...ctx, id: result.pending.id, decision: 'n' });
  assert.equal(await ctx.read('skills/trace.md'), unchanged);
  const turns = [first, { ...first, seq: 2, mode: 'EXAM' }, { ...first, seq: 3, status: 'interrupted' }];
  await reflectModule({ ...ctx, turns, ask: () => assert.fail('不应调用模型') });
  assert.equal((await readEvolution(ctx.directory)).cursor, 3);
  const t4 = turn(4, '继续。', '继续。');
  await assert.rejects(reflectModule({ ...ctx, turns: [t4], ask: async () =>
    JSON.stringify(shape({ proposal: patch() })) }), /没有新的/);
}));
test('拒绝伪造引文、域外写入、无授权调用以及冲突覆盖', () => fixture(async (ctx) => {
  const plan = (s, ask = async () => JSON.stringify(shape(s))) => reflectModule({ ...ctx, turns: [first], ask });
  await assert.rejects(reflectModule({ ...ctx, turns: [first] }), /尚未授权/);
  await assert.rejects(plan({ memories: [{ turn: first.id, quote: '编造。', conflictsWith: null }] }), /原话/);
  await assert.rejects(plan({ proposal: patch(first, 'goal.md', '原文') }), /本模块/);
  const { pending } = await plan({ proposal: patch() });
  await ctx.write('skills/trace.md', '用户手工修改。');
  await assert.rejects(decideEvolution({ ...ctx, decision: 'y', id: pending.id }), /已被编辑/);
  assert.equal(await ctx.read('skills/trace.md'), '用户手工修改。');
  await decideEvolution({ ...ctx, decision: 'n', id: pending.id });
}));
test('有候选必须独立提供本批原话；整批拒绝不丢断点、记忆或待审状态，明确无候选才完成结算', () => fixture(async (ctx) => {
  const original = await Promise.all(['state.md', 'memory.md', 'skills/trace.md'].map(ctx.read));
  const before = await readEvolution(ctx.directory);
  const state = { text: 'STATUS: 应在本批通过后才保存', evidence: [proof(first)] };
  const candidate = patch();
  const plans = [
    [{ state: { ...state, evidence: [] } }, /state\.evidence：收到 0 条/],
    [{ state, proposal: { ...candidate, evidence: [] } }, /proposal\.evidence：收到 0 条/],
    [{ proposal: { ...candidate, evidence: Array(7).fill(proof(first)) } }, /proposal\.evidence：收到 7 条/],
    [{ state: { ...state, evidence: {} } }, /state\.evidence：需要引文列表/],
    [{ state: { ...state, evidence: [{ ...proof(first), turn: '不存在' }] } }, /state\.evidence\[0\].*轮次/],
    [{ state: { ...state, evidence: [{ ...proof(first), role: 'assistant' }] } }, /state\.evidence\[0\].*原话/],
  ];
  for (const [change, error] of plans) {
    await assert.rejects(reflectModule({ ...ctx, turns: [first], ask: () => JSON.stringify(shape({
      memories: [{ turn: first.id, quote: first.user, conflictsWith: null }], ...change,
    })) }), error);
    assert.deepEqual(await readEvolution(ctx.directory), before);
    assert.deepEqual(await Promise.all(['state.md', 'memory.md', 'skills/trace.md'].map(ctx.read)), original);
  }
  const done = await reflectModule({ ...ctx, turns: [first], ask: (prompt, schema) => {
    assert.ok(prompt.includes(JSON.stringify(shape())));
    for (const key of ['state', 'proposal']) {
      const { anyOf } = schema.properties[key];
      assert.ok(anyOf.some(s => s.type === 'null'));
      const refs = anyOf.find(s => s.type === 'object').properties.evidence;
      assert.deepEqual([refs.minItems, refs.maxItems, ...refs.items.required], [1, 6, 'turn', 'role', 'quote']);
    }
    return JSON.stringify(shape());
  } });
  assert.equal(done.changed, false);
  assert.equal((await readEvolution(ctx.directory)).cursor, first.seq);
  assert.deepEqual(await Promise.all(['state.md', 'memory.md', 'skills/trace.md'].map(ctx.read)), original);
}));
test('已有待审不吞掉新错误提案；修订缺引文也保留原预览直到用户决定', () => fixture(async (ctx) => {
  const proposed = await reflectModule({ ...ctx, turns: [first], ask: () => JSON.stringify(shape({ proposal: patch() })) });
  const old = await readEvolution(ctx.directory);
  const next = turn(2, '先看另一个实例。', '这里列了两个例子。');
  await assert.rejects(reflectModule({ ...ctx, turns: [next], ask: () => JSON.stringify(shape({ proposal: patch(next) })) }), /proposal.*待审/);
  await assert.rejects(decideEvolution({ ...ctx, id: proposed.pending.id, decision: 'o', feedback: '写短一些',
    ask: () => JSON.stringify({ ...patch(), evidence: [] }) }), /revision\.evidence：收到 0 条/);
  assert.deepEqual(await readEvolution(ctx.directory), old);
  assert.equal(await ctx.read('skills/trace.md'), 'SKILL_BODY_NOT_IN_CONTEXT');
}));
test('有冲突的偏好只做审批替换；跨崩溃恢复不重写已落盘文件', () => fixture(async (ctx) => {
  const old = await ctx.read('memory.md'), t = turn(4, '以后先自己推理，再问我。', '了解。');
  const { pending } = await reflectModule({ ...ctx, turns: [t], ask: async () => JSON.stringify(shape({
    memories: [{ turn: t.id, quote: t.user, conflictsWith: old }],
    proposal: { ...patch(t, 'memory.md', old), insert: t.user },
  })) });
  assert.equal(await ctx.read('memory.md'), old);
  await decideEvolution({ ...ctx, decision: 'y', id: pending.id });
  assert.equal(await ctx.read('memory.md'), t.user);
  const book = await readEvolution(ctx.directory);
  const state = await ctx.read('state.md'), updated = 'STATUS: 断点已整理\n';
  const next = { ...book, cursor: 5 };
  await ctx.write('sessions/evolution.json', JSON.stringify({ ...book, applying: { next,
    changes: [{ file: 'state.md', before: state, after: updated }] } }));
  await ctx.write('state.md', updated);
  await reflectModule({ ...ctx, turns: [] });
  assert.deepEqual(await readEvolution(ctx.directory), next);
}));
