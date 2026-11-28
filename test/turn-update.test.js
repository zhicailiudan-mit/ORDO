import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createPresenter } from '../src/tui/presenter.js';
import { createDialogue } from '../src/core/dialogue.js';
import { readEvolution } from '../src/core/evolution-store.js';
import { readJournal } from '../src/core/session-log.js';
import { skillVersion } from '../src/core/skills.js';
import { turnInterrupted } from '../src/adapters/codex-session.js';
import { bridge } from '../src/web/bridge.js';
import { withWorkspace } from './workspace-fixture.js';

const preference='以后都先给地图，再选择一个点深入。', file='skills/trace.md';
const before='SKILL_BODY_NOT_IN_CONTEXT', after='先给当前模块地图，再选择一个点深入。';
const empty=()=>({state:null,memories:[],proposal:null,observations:[]});
const candidate=(basis='durable_feedback',target=file)=>({basis,
  memories:basis==='durable_feedback'?[{quote:preference,conflictsWith:null}]:[],
  proposal:{file:target,remove:before,insert:after,reason:'原方法要求通读，缺少按需要选点。',expected:'下一次先给整体关系，再按需要选点。',
    evidence:[{role:'user',quote:preference}]}});

test('普通原会话当轮发布，下一轮投放新版本，真实回合回执与收尾去重，无逐轮第二次调用',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os'), memory=await readFile(join(directory,'memory.md'),'utf8');
  let requests=0,opens=0,liveContext,firstTurn;
  const presenter=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,
    connect:async({context,loadSkill,proposeUpdate})=>{
      opens++;liveContext=context;
      return {close(){},refreshContext(c){liveContext=c;},async send(text,emit,settings){
        requests++;
        if(settings.outputSchema){
          const index=JSON.parse(text.slice(text.lastIndexOf('\n')+1));
          assert.equal(index.applied.length,1);assert.equal(index.applied[0].turnId,firstTurn);
          const raw=candidate();
          return JSON.stringify({...empty(),memories:[{...raw.memories[0],turn:firstTurn}],
            proposal:{...raw.proposal,evidence:raw.proposal.evidence.map(e=>({...e,turn:firstTurn}))}});
        }
        const loaded=await loadSkill('trace');
        if(requests===1){
          assert.match(loaded,new RegExp(before));
          assert.match(await proposeUpdate(candidate()),/暂存/);
          assert.equal(await readFile(join(directory,file),'utf8'),before);
          assert.equal(await readFile(join(directory,'memory.md'),'utf8'),memory);
          assert.equal((await readJournal(directory)).turns.length,0);
        }else{
          assert.ok(liveContext.includes(preference));assert.ok(loaded.includes(after));
        }
        emit('先看地图，再选一个点。');return '先看地图，再选一个点。';
      }};
    }});
  const phone=bridge(presenter);
  try{
    await presenter.submit(preference);assert.equal(requests,1);assert.equal(opens,1);
    const s=phone.snapshot(),receipt=s.turnChange;firstTurn=receipt.turnId;
    assert.ok(s.entries.some(e=>e.role==='assistant'&&e.turnId===firstTurn));
    assert.equal(s.entries.find(e=>e.role==='assistant'&&e.turnId===firstTurn).text,'先看地图，再选一个点。');
    assert.equal(receipt.method.version,skillVersion(after));assert.equal(s.latestChange.id,receipt.method.id);
    assert.equal(receipt.assets[0].triggers[0].quote,preference);assert.match(s.notice,/本轮已保存/);
    await presenter.submit('现在选择其中一部分');assert.equal(requests,2);
    assert.equal(presenter.snapshot().entries.filter(e=>e.type==='agent').at(-1).receipt.skills[0].version,skillVersion(after));
    await presenter.submit('/close');assert.equal(requests,3);assert.equal(opens,1);
    const book=await readEvolution(directory);assert.equal(book.history.length,1);
    assert.equal(Object.values(book.closures)[0].status,'done');assert.equal(Object.values(book.closures)[0].count,2);
    assert.equal((await readFile(join(directory,'memory.md'),'utf8')).split(preference).length,2);
    assert.deepEqual(presenter.snapshot().changeReceipt.assets,[]);assert.equal(presenter.snapshot().changeReceipt.method,null);
  }finally{phone.dispose();await presenter.shutdown();}
}));

test('候选未提交、事实纠正、一次性选择和已有规则漏执行不固化；中断和迟到调用不发布',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os');let mode='none',propose;
  const d=createDialogue({workspace,directory,context:'仅隔离材料',connect:async({loadSkill,proposeUpdate})=>{
    propose=proposeUpdate;
    return {close(){},refreshContext(){},async send(_text,emit){
      await loadSkill('trace');
      if(mode==='interrupted'){
        await proposeUpdate(candidate());emit('尚未完成');throw Object.assign(Error('中止'),{code:turnInterrupted});
      }
      if(mode!=='none')await proposeUpdate(candidate(mode));
      emit('本轮按反馈纠正。');return '本轮按反馈纠正。';
    }};
  }});
  try{
    for(const basis of ['none','execution_lapse','fact_correction','one_time']){mode=basis;await d.speak(preference,()=>{});}
    mode='interrupted';await assert.rejects(d.speak(preference,()=>{}),/中止/);
    await assert.rejects(propose(candidate()),/本轮/);
    assert.equal(await readFile(join(directory,file),'utf8'),before);
    assert.equal((await readEvolution(directory)).history.length,0);assert.equal(d.turnChange,undefined);
    const turns=(await readJournal(directory)).turns;assert.equal(turns.at(-1).status,'interrupted');
    assert.deepEqual(turns.slice(1,-1).map(t=>t.updateBasis),['execution_lapse','fact_correction','one_time']);
  }finally{await d.close();}
}));

test('新 Skill 与冲突记忆仅提出征询，保留原文，采用仍走原审批且不另请模型',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os'), memory=await readFile(join(directory,'memory.md'),'utf8');
  let kind='new',requests=0;
  const presenter=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async({proposeUpdate})=>({
    close(){},refreshContext(){},async send(_text,emit){
      requests++;
      const c=candidate('method_defect','skills/map.md');c.proposal.remove='';
      if(kind==='conflict'){
        c.basis='durable_feedback';c.memories=[{quote:preference,conflictsWith:memory}];
        c.proposal={...c.proposal,file:'memory.md',remove:memory,insert:preference};
      }
      await proposeUpdate(c);emit('已提出候选，等你决定。');return '已提出候选，等你决定。';
    }} )});
  try{
    await presenter.submit(preference);assert.match(presenter.snapshot().notice,/待听取意见/);
    await assert.rejects(readFile(join(directory,'skills/map.md')),{code:'ENOENT'});
    await presenter.submit('/evolve');await presenter.submit('n');
    kind='conflict';await presenter.submit(preference);
    assert.equal(await readFile(join(directory,'memory.md'),'utf8'),memory);
    assert.equal((await readEvolution(directory)).pending.file,'memory.md');
    await presenter.submit('/evolve');await presenter.submit('y');
    assert.equal(await readFile(join(directory,'memory.md'),'utf8'),preference);assert.equal(requests,2);
  }finally{await presenter.shutdown();}
}));

test('手改保留实际版本，失败回执不冒充已写入；未成功落盘不能发布',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os');let behavior='human';
  const d=createDialogue({workspace,directory,context:'隔离并发',connect:async({loadSkill,proposeUpdate})=>({
    close(){},refreshContext(){},async send(_text,emit){
      await loadSkill('trace');await proposeUpdate(candidate('method_defect'));
      if(behavior==='human')await writeFile(join(directory,file),'本人编辑后的当前版本。');
      else {const log=join(directory,'sessions/active.jsonl');await unlink(log);await mkdir(log);}
      emit('正常答复');return '正常答复';
    }})});
  try{
    const result=await d.speak(preference,()=>{});assert.match(result.notice,/未写入/);
    assert.equal(await readFile(join(directory,file),'utf8'),'本人编辑后的当前版本。');
    assert.equal((await readEvolution(directory)).history.length,0);
    await writeFile(join(directory,file),before);behavior='journal';
    await assert.rejects(d.speak(preference,()=>{}),/日志必须/);
    assert.equal(await readFile(join(directory,file),'utf8'),before);assert.equal((await readEvolution(directory)).history.length,0);
  }finally{await d.close();}
}));

test('同模块两个原会话并发，最多发布一份旧版本修订，不覆盖对方或借用对方证据',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os'),ready=Promise.withResolvers(),release=Promise.withResolvers();
  let staged=0;
  const make=(insert)=>createDialogue({workspace,directory,context:'隔离并发',connect:async({loadSkill,proposeUpdate})=>({
    close(){},refreshContext(){},async send(_text,emit){
      await loadSkill('trace');const c=candidate('method_defect');c.proposal.insert=insert;
      await proposeUpdate(c);if(++staged===2)ready.resolve();await release.promise;
      emit('已按各自任务回复。');return '已按各自任务回复。';
    }})});
  const a=make('会话甲的修订。'),b=make('会话乙的修订。');
  try{
    const left=a.speak(preference,()=>{}),right=b.speak(preference,()=>{});
    await ready.promise;release.resolve();const results=await Promise.all([left,right]);
    assert.equal(results.filter(r=>r.notice.includes('本轮已保存')).length,1);
    assert.equal(results.filter(r=>r.notice.includes('未写入')).length,1);
    const book=await readEvolution(directory);assert.equal(book.history.length,1);
    const h=book.history[0];assert.equal(await readFile(join(directory,file),'utf8'),h.after);
    assert.equal(h.evidence.length,1);assert.equal(Object.keys(book.turnUpdates).length,1);
    assert.equal((await readJournal(directory)).turns.length,2);
  }finally{release.resolve();await a.close();await b.close();}
}));

test('回复中更换提供方后，旧原会话不能按新配置快照提交方法或记忆',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os');
  const d=createDialogue({workspace,directory,context:'旧普通模块上下文',connect:async({loadSkill,proposeUpdate})=>({
    close(){},refreshContext(){},async send(_text,emit){
      await loadSkill('trace');
      await writeFile(join(directory,'module.yaml'),'name: 已改为私域\nforeground: {provider: agy, model: private}\n');
      await assert.rejects(proposeUpdate(candidate()),/本轮模块配置已改变/);
      emit('旧线程的这轮答复保留。');return '旧线程的这轮答复保留。';
    }})});
  try{
    await d.speak(preference,()=>{});assert.equal((await readEvolution(directory)).history.length,0);
    assert.equal(await readFile(join(directory,file),'utf8'),before);
    assert.ok(!(await readFile(join(directory,'memory.md'),'utf8')).includes(preference));
  }finally{await d.close();}
}));
