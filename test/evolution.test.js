import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { decideEvolution, evolutionStatus, previewEvolution, readEvolution, reflectModule as settle, undoEvolution } from '../src/core/evolution.js';
import { skillVersion } from '../src/core/skills.js';
import { withWorkspace } from './workspace-fixture.js';

const turn = (seq, user, assistant, skills = []) =>
  ({ id: 'turn-' + seq, session:'thread-'+seq, seq, user, assistant, mode: 'EXPLORE', status: 'complete', skills });
const reflectModule = (o) => settle({...o,sessionId:o.turns.at(-1)?.session});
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
test('原线程方法修订：已实际加载的模块 Skill 自动发表，留原文可撤回；换行不丢', () => fixture(async ctx=>{
  const file='skills/mechanism/SKILL.md', original='保持目标。\r\n逐项讲解。\r\n';
  await mkdir(join(ctx.directory,'skills/mechanism')); await ctx.write(file,original);
  const t={...first,skills:[{path:file,version:skillVersion(original)}]};
  const done=await reflectModule({...ctx,turns:[t],ask:async prompt=>{
    const index=input(prompt); assert.equal(index.turns[0].id,t.id); assert.ok(!prompt.includes(t.assistant));
    return JSON.stringify(shape({state:{text:'STATUS: 已讲协作，未考核',evidence:[proof(t)]},
      memories:[{turn:t.id,quote:t.user,conflictsWith:null}],proposal:patch(t,file,'逐项讲解。')}));
  }});
  assert.equal(done.pending,null); assert.equal(await ctx.read(file),'保持目标。\r\n用交接对象描述协作。\r\n');
  const book=await readEvolution(ctx.directory), h=book.history.at(-1);
  assert.equal(h.auto,true); assert.match(evolutionStatus(book),/等待可比任务/);
  const second=turn(2,'再说一次','甲移交给乙。',[{path:file,version:h.version}]);
  await reflectModule({...ctx,turns:[second],ask:()=>JSON.stringify(shape({observations:[
    {id:h.id,turn:second.id,status:'behavior_changed',note:'必定比以前好',evidence:proof(second,'assistant')}] }))});
  assert.match(evolutionStatus(await readEvolution(ctx.directory)),/已观察到行为变化/);
  await ctx.write(file,'用户手改'); await assert.rejects(undoEvolution(ctx.directory),/保留/);
  await ctx.write(file,h.after); await undoEvolution(ctx.directory); assert.equal(await ctx.read(file),original);
}));
test('不更新未加载、过期或其他域的方法，不进 EXAM/其他会话，不重审同场',()=>fixture(async ctx=>{
  const request = q=>({...ctx,turns:[first],ask:()=>JSON.stringify(shape({proposal:q}))});
  await assert.rejects(reflectModule(request(patch())),/实际加载/);
  await assert.rejects(reflectModule(request(patch(first,'goal.md','旧'))),/本模块/);
  await assert.rejects(reflectModule({...ctx,turns:[first]}),/原会话/);
  await settle({...ctx,sessionId:'else',turns:[first],ask:()=>assert.fail()});
  await reflectModule({...ctx,turns:[{...first,mode:'EXAM'}],ask:()=>assert.fail()});
  await reflectModule({...ctx,turns:[first],ask:()=>JSON.stringify(shape())});
  await assert.rejects(reflectModule({...ctx,turns:[first],ask:()=>assert.fail()}),/已有收尾/);
}));
test('有候选必须独立提供本批原话；整批拒绝不丢断点、记忆或待审状态，明确无候选才完成结算', () => fixture(async (ctx) => {
  const original = await Promise.all(['state.md', 'memory.md', 'skills/trace.md'].map(ctx.read));
  const before = await readEvolution(ctx.directory);
  const state = { text: 'STATUS: 应在本批通过后才保存', evidence: [proof(first)] };
  const candidate = patch(first,'skills/new-thing.md','');
  const plans = [
    [{ state: { ...state, evidence: [] } }, /state\.evidence：收到 0 条/],
    [{ state, proposal: { ...candidate, evidence: [] } }, /proposal\.evidence：收到 0 条/],
    [{ proposal: { ...candidate, evidence: Array(7).fill(proof(first)) } }, /proposal\.evidence：收到 7 条/],
    [{ state: { ...state, evidence: {} } }, /state\.evidence：需要引文列表/],
    [{ state: { ...state, evidence: [{ ...proof(first), turn: '不存在' }] } }, /state\.evidence\[0\].*轮次/],
    [{ state: { ...state, evidence: [{ ...proof(first), role: 'assistant' }] } }, /state\.evidence\[0\].*原话/],
    [{ memories: [{ turn:'other-thread',quote:first.user,conflictsWith:null }] }, /memories\[0\].*轮次/],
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
  assert.equal(done.pending,null);
  assert.equal((await readEvolution(ctx.directory)).closures[first.session].through,first.seq);
  assert.deepEqual(await Promise.all(['state.md', 'memory.md', 'skills/trace.md'].map(ctx.read)), original);
}));
test('已有待审不吞掉新错误提案；修订缺引文也保留原预览直到用户决定', () => fixture(async (ctx) => {
  const proposed = await reflectModule({ ...ctx, turns: [first], ask: () => JSON.stringify(shape({ proposal: patch(first,'skills/new-thing.md','') })) });
  const old = await readEvolution(ctx.directory);
  const next = turn(2, '先看另一个实例。', '这里列了两个例子。');
  await assert.rejects(reflectModule({ ...ctx, turns: [next], ask: () => JSON.stringify(shape({ proposal: patch(next,'skills/other.md','') })) }), /征询/);
  await assert.rejects(decideEvolution({ ...ctx, id: proposed.pending.id, decision: 'o', feedback: '写短一些',
    ask: () => JSON.stringify({ ...patch(first,'skills/new-thing.md',''), evidence: [] }) }), /revision\.evidence：收到 0 条/);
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
  const {recoverEvolution}=await import('../src/core/evolution-store.js'); await recoverEvolution(ctx.directory);
  assert.deepEqual(await readEvolution(ctx.directory), next);
}));
