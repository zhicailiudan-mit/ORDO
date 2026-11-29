import { stewardReply } from './steward-fixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { reflectModule, readEvolution, undoEvolution, evolutionStatus } from '../src/core/evolution.js';
import { commitEvolution } from '../src/core/evolution-store.js';
import { consolidateMemory, splitMemory, verifiedHistory } from '../src/core/dream-consolidation.js';
import { reviewSchema } from '../src/core/evolution-evidence.js';
import { updatedAssets, methodView, latestMethod } from '../src/core/change-view.js';
import { moduleLedger } from '../src/core/workbench.js';
import { createPresenter } from '../src/tui/presenter.js';
import { withWorkspace } from './workspace-fixture.js';

const hard='禁止擅自改写用户代码。';
const gap='<!-- ORDO:EXAM_GAP 2026-01-03 queue -->\r\n- 就绪队列不等于等待队列。\r\n<!-- /ORDO:EXAM_GAP -->\r\n';
const gap2='<!-- ORDO:EXAM_GAP 2026-01-04 lock -->\n- 锁粒度需要独立验证。\n<!-- /ORDO:EXAM_GAP -->';
const before='- 先看对象。\r\n- 再看交接。\r\n'+gap+'\r\n- '+hard+'\r\n- 按证据追调用。\r\n- 先定位再深入。\r\n'+gap2;
const current={id:'new-turn',session:'origin',seq:1,mode:'EXPLORE',status:'complete',skills:[],
  user:'我尚未理解就绪队列，请先解释对象交接。',assistant:'先定位输入和输出，再追踪状态转移。',
  turnState:{layer:'mechanism',assumed:'已知 epoll 就绪队列'},episode:{kind:'mismatch',reason:'本人尚未理解就绪队列'}};
const proof=(t=current,role='user')=>({turn:t.id,role,quote:t[role]});
const existing=quote=>({turn:'existing_memory',role:'user',quote});
const draft=()=>({reason:'对象与交接相关散句归并成可按输入选择的状态路径。',
  axioms:[{when:'讲解尚未理解的队列机制时',structure:'先定位输入输出对象，再追踪状态转移与交接路径。',
    whenNot:'仅问地图时不逐行展开实现；禁止擅自改写用户代码。',evidence:[proof(),existing('先看对象。')]}],
  guardrails:[{rule:hard,evidence:[existing(hard)]}],
  counterfactual:{positive:{turn:current.id,quote:current.user,action:'画出输入输出对象与状态交接。'},
    negative:{turn:'existing_memory',quote:hard,vetoed:'直接替用户改写队列代码。'}}});
const shape=extra=>({state:null,memories:[],proposal:null,observations:[],consolidation:null,...extra});
const fixture=fn=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os');await writeFile(join(directory,'memory.md'),before);
  return fn({workspace,directory,read:()=>readFile(join(directory,'memory.md'),'utf8')});
});
const settle=(ctx,raw,extra={})=>reflectModule({...ctx,sessionId:current.session,turns:[current],ask:()=>JSON.stringify(shape(raw)),...extra});

test('原线程普通回合→书签→一次收尾归并→回执与台账→/evolve undo 无损恢复',()=>fixture(async ctx=>{
  let sends=0,opens=0;
  const p=await createPresenter(ctx.workspace,{initialModule:'os',refreshEvery:0,connect:async()=>{
    opens++;return {close(){},refreshContext(){},steward(text,options){
      if(options.outputSchema.properties.posture)return stewardReply({posture:current.turnState,episode:current.episode});
      return this.send(text,undefined,{...options,settling:true});
    },send(text,emit,options){
      sends++;
      if(!options?.settling){const reply=current.assistant;emit(reply);return reply;}
      const input=JSON.parse(text.slice(text.lastIndexOf('\n')+1));
      assert.equal(input.turns.length,1);assert.deepEqual(input.turns[0].turnState,current.turnState);assert.deepEqual(input.turns[0].episode,current.episode);
      assert.doesNotMatch(input.memory,/EXAM_GAP|锁粒度需要独立验证|就绪队列不等于等待队列/);
      const c=draft();c.axioms[0].evidence[0].turn=input.turns[0].id;c.counterfactual.positive.turn=input.turns[0].id;
      return JSON.stringify(shape({consolidation:c,memories:[{turn:'ignored',quote:'归并时不追加散句',conflictsWith:null}]}));
    }};
  }});
  try {
    await p.submit(current.user);await p.submit('/close');assert.equal(opens,1);assert.equal(sends,2);
    assert.ok(p.snapshot().home);assert.match(p.snapshot().notice,/已更新 memory.md/);
    const after=await ctx.read();assert.equal((after.match(/^- When：/gm)??[]).length,1);
    assert.match(after,/Structure：.*状态转移/);assert.match(after,/When NOT：.*禁止/);assert.ok(after.includes('- '+hard));
    assert.ok(after.includes(gap));assert.ok(after.includes(gap2));assert.ok(after.indexOf(gap2)>after.indexOf(gap));
    assert.ok(!after.includes('先看对象。'));assert.ok(!after.includes('归并时不追加散句'));
    const [asset]=p.snapshot().changeReceipt.assets;
    assert.equal(asset.consolidated,true);assert.equal(asset.file,'memory.md');assert.equal(asset.before,before);assert.equal(asset.after,after);
    assert.equal(asset.triggers[0].quote,current.user);assert.equal(p.snapshot().changeReceipt.method,null);
    const book=await readEvolution(ctx.directory),h=book.history.at(-1);
    assert.equal(h.kind,'consolidation');assert.equal(h.auto,true);assert.equal(h.before,before);assert.equal(h.after,after);
    assert.deepEqual(h.counterfactual.negative,draft().counterfactual.negative);assert.match(h.expected,/正向：.*；负向拦截：/);
    assert.equal(latestMethod(book),null);assert.match(evolutionStatus(book),/归并压缩.*可撤回/);
    const ledger=await moduleLedger({id:'os',directory:ctx.directory});assert.equal(ledger.methods[0].status,'归并压缩 · 可撤回');assert.equal(ledger.evidence.length,2);
    await p.submit('/use os');await p.submit('/evolve');assert.match(p.snapshot().body,/evolve undo/);
    await p.submit('/evolve undo');assert.equal(await ctx.read(),before);
    const undone=(await readEvolution(ctx.directory)).history.at(-1);assert.ok(undone.undoneAt);assert.equal(methodView(undone).status,'已撤回');
  } finally {await p.shutdown();}
}));

test('归并 Schema 有界可空；普通追加回执保持原格式，非尾部替换返回完整前后片段',()=>{
  const schema=reviewSchema.properties.consolidation.anyOf.find(s=>s.type==='object');
  assert.equal(schema.properties.axioms.maxItems,6);assert.equal(schema.properties.guardrails.maxItems,6);
  assert.ok(reviewSchema.properties.consolidation.anyOf.some(s=>s.type==='null'));
  const raw=shape({memories:[{turn:current.id,quote:'新短句',conflictsWith:null}]});
  assert.deepEqual(updatedAssets([{file:'memory.md',before:'旧记录\n',after:'旧记录\n- 新短句\n'}],raw),
    [{file:'memory.md',before:'',after:'- 新短句',triggers:[{turn:current.id,role:'user',quote:'新短句'}]}]);
  assert.deepEqual(updatedAssets([{file:'memory.md',before:'旧记录',after:'新结构',evidence:[proof()]}],raw),
    [{file:'memory.md',consolidated:true,before:'旧记录',after:'新结构',triggers:[proof()]}]);
});

test('确定性门禁拒绝假大空、无边界、禁令蒸发、伪造引文、同锚点与容量错误；磁盘一字不动',()=>fixture(async ctx=>{
  const cases=[
    [c=>{c.axioms[0].structure='运用第一性原理思维分析问题';},/空泛口号/],
    [c=>{c.axioms[0].whenNot='持续提高理解深度';},/否定或边界/],
    [c=>{c.guardrails=[];c.axioms[0].whenNot='不逐行展开实现';},/硬禁令/],
    [c=>{c.guardrails[0].rule='禁止越界';c.axioms[0].whenNot='不展开';},/硬禁令/],
    [c=>{c.axioms[0].evidence[0].quote='用户未说过的话';},/逐字原话/],
    [c=>{c.axioms[0].evidence[0].role='assistant';},/逐字原话/],
    [c=>{c.axioms[0].evidence[1]=existing('就绪队列不等于等待队列。');},/逐字原话/],
    [c=>{c.counterfactual.negative={turn:current.id,quote:current.user,vetoed:'直接改代码'};},/双锚点/],
    [c=>{c.counterfactual.negative.vetoed=c.counterfactual.positive.action;},/动作相同/],
    [c=>{c.counterfactual.negative.quote='虚构的反例';},/逐字原话/],
    [c=>{c.axioms=[];},/1～6/],
    [c=>{c.axioms=Array(7).fill(c.axioms[0]);},/1～6/],
    [c=>{c.guardrails=Array(7).fill(c.guardrails[0]);},/1～6/],
    [c=>{c.axioms[0].when='多行\n情境';},/单行/],
    [c=>{c.reason='控制\u202e';},/单行/],
    [c=>{c.axioms[0].evidence=[existing('先看对象。')];c.counterfactual.positive={turn:'existing_memory',quote:'先看对象。',action:'先列对象'};},/本场新证据/],
  ];
  const old=await readEvolution(ctx.directory);
  for(const [mutate,error] of cases) {
    const c=draft();mutate(c);await assert.rejects(settle(ctx,{consolidation:c}),error);
    assert.equal(await ctx.read(),before);assert.deepEqual(await readEvolution(ctx.directory),old);
  }
}));

test('非法归并不吞合法断点或独立方法提案；私人模块拒绝归并，待审记忆不覆盖',()=>fixture(async ctx=>{
  const c=draft();c.axioms[0].whenNot='没有边界';c.axioms[0].evidence[0].quote='伪造';
  const state={text:'STATUS: 保留本场接续点',evidence:[proof()]};
  const result=await settle(ctx,{state,consolidation:c});
  assert.equal(await ctx.read(),before);assert.match(result.notice,/记忆归并未写入/);
  assert.match(await readFile(join(ctx.directory,'state.md'),'utf8'),/保留本场接续点/);
  const next={...current,id:'next',session:'next'};
  await assert.rejects(settle(ctx,{consolidation:draft()},{turns:[next],sessionId:next.session,privateModule:true}),/私人模块/);
  const book=await readEvolution(ctx.directory),pending={id:'pending',file:'memory.md',before,after:'待确认',evidence:[proof()]};
  await commitEvolution(ctx.directory,book,{...book,pending});
  await settle(ctx,{consolidation:c},{turns:[next],sessionId:next.session});
  assert.deepEqual((await readEvolution(ctx.directory)).pending,pending);assert.equal(await ctx.read(),before);
}));

test('归并失败但合法 Skill 修订仍发布；归并与已有 Skill 自动修订按最近顺序分别撤回',()=>fixture(async ctx=>{
  const original=await readFile(join(ctx.directory,'skills/trace.md'),'utf8');
  const {skillVersion}=await import('../src/core/skills.js');
  const t={...current,skills:[{path:'skills/trace.md',version:skillVersion(original)}]};
  const proposal={file:'skills/trace.md',remove:original,insert:'先定位输入输出，再追踪对象交接。',
    reason:'本场真实错位暴露了原方法缺少对象交接。',expected:'先说明对象和交接。',evidence:[proof()]};
  const c=draft();c.axioms[0].structure='系统性思维';
  const result=await settle(ctx,{consolidation:c,proposal},{turns:[t]});
  assert.match(result.notice,/记忆归并未写入/);assert.equal(await ctx.read(),before);
  assert.equal(await readFile(join(ctx.directory,'skills/trace.md'),'utf8'),proposal.insert);
  const second={...current,id:'second',session:'second'};
  const c2=draft();c2.axioms[0].evidence[0].turn=second.id;c2.counterfactual.positive.turn=second.id;
  await settle(ctx,{consolidation:c2},{turns:[second],sessionId:second.session});
  assert.match(await undoEvolution(ctx.directory),/记忆归并/);assert.equal(await ctx.read(),before);
  assert.match(await undoEvolution(ctx.directory),/skills\/trace.md/);
  assert.equal(await readFile(join(ctx.directory,'skills/trace.md'),'utf8'),original);
}));

test('跨场引用已有核验历史与 turnUpdates，至少一条新证据；不将截断回执冒充原话',()=>fixture(async ctx=>{
  const old={turn:'old-turn',role:'assistant',quote:'先定位状态结构，再追踪对象所有权。'};
  const old2={turn:'old-turn-2',role:'user',quote:'不要把地图讲解变成逐行通读。'};
  const book=await readEvolution(ctx.directory);
  await commitEvolution(ctx.directory,book,{...book,history:[{evidence:[old]}],turnUpdates:{old:{evidence:[old2],assets:[{triggers:[{...old2,quote:'不要把地图…'}]}]}}});
  const c=draft();c.axioms[0].evidence.push(old,old2);c.counterfactual.negative={turn:old2.turn,quote:old2.quote,vetoed:'只为看地图就逐行通读。'};
  await settle(ctx,{consolidation:c}, {ask:text=>{
    const input=JSON.parse(text.slice(text.lastIndexOf('\n')+1));assert.deepEqual(input.verifiedEvidence,[old,old2]);
    return JSON.stringify(shape({consolidation:c}));
  }});
  const saved=(await readEvolution(ctx.directory)).history.at(-1);
  assert.ok(saved.evidence.some(r=>r.turn===old.turn));assert.ok(saved.evidence.some(r=>r.turn===old2.turn));
  await undoEvolution(ctx.directory);assert.equal(await ctx.read(),before);
  assert.deepEqual(verifiedHistory({history:[],turnUpdates:{x:{assets:[{triggers:[{...old,quote:'伪造尾号…'}]}]}}}),[]);
}));

test('分离全部闭卷块保留原始换行；不完整块阻止归并，手改后 undo 不覆盖',()=>fixture(async ctx=>{
  const split=splitMemory(before);assert.deepEqual(split.gaps,[gap,gap2]);assert.doesNotMatch(split.ordinary,/EXAM_GAP/);
  assert.throws(()=>consolidateMemory(draft(),before+'\n<!-- ORDO:EXAM_GAP broken -->\n',[current],{}),/不完整/);
  await settle(ctx,{consolidation:draft()});
  await writeFile(join(ctx.directory,'memory.md'),'用户手改');await assert.rejects(undoEvolution(ctx.directory),/保留现有/);
  assert.equal(await ctx.read(),'用户手改');
}));

test('已归并记忆可继续归并，既有 When NOT 的禁令不会因标签阻塞且不得蒸发',()=>{
  const first=consolidateMemory(draft(),before,[current],{});
  const c=draft();c.axioms[0].evidence=[proof(),existing(hard)];
  c.axioms[0].structure='定位输入对象和输出对象，再跟踪所有权转移。';
  const second=consolidateMemory(c,first.after,[current],{history:[first]});
  assert.ok(second.after.includes(hard));assert.ok(second.after.includes(gap));assert.ok(second.after.includes(gap2));
  const noGuardrails=draft();noGuardrails.guardrails=[];noGuardrails.axioms[0].evidence=[proof(),existing(hard)];
  assert.ok(consolidateMemory(noGuardrails,first.after,[current],{history:[first]}).after.includes(hard));
});
