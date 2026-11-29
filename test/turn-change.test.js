import { stewardReply } from './steward-fixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createPresenter } from '../src/tui/presenter.js';
import { openWeb } from '../src/web/http.js';
import { readEvolution } from '../src/core/evolution-store.js';
import { withWorkspace } from './workspace-fixture.js';

test('第4与21轮的实际变化随各自回答重连/重挂，最新通知独立；普通无变化、私域与考场不泄漏回执',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os'),file='skills/trace.md',original=await readFile(join(directory,file),'utf8');
  const feedback=new Map([[4,{quote:'以后先讲对象关系再挑细节。',before:original,after:'先讲对象关系，再挑细节。'}],
    [21,{quote:'以后选定细节后先预测可观察结果。',before:'先讲对象关系，再挑细节。',after:'先讲对象关系；选定细节后先预测可观察结果。'}]]);
  let calls=0,opens=0,evolution=null;
  const presenter=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async({loadSkill})=>{
    opens++;
    return {close(){},refreshContext(){},steward:()=>stewardReply({evolution}),async send(_text,emit){
      evolution=null;const n=++calls,step=feedback.get(n);
      if(step){
        await loadSkill('trace');(evolution = {basis:'durable_feedback',memories:[{quote:step.quote,conflictsWith:null}],
          proposal:{file,remove:step.before,insert:step.after,reason:'本轮明确长期反馈指出原方法缺口。',expected:'下一次执行新增步骤。',
            evidence:[{role:'user',quote:step.quote}]}});
      }
      const reply='这是第'+n+'轮的实际回复。';emit(reply);return reply;
    }};
  }});
  const web=await openWeb(presenter,{workspace,port:0,deviceTrust:async()=>undefined});
  let cookie;
  const state=async()=>{
    const res=await fetch(web.url+'/api/state',{headers:{cookie}});assert.equal(res.status,200);return res.json();
  };
  const changes=s=>s.entries.filter(e=>e.role==='assistant'&&e.change).map(e=>({turnId:e.turnId,text:e.text,change:e.change}));
  try{
    const paired=await fetch(web.url+'/api/pair',{method:'POST',headers:{origin:web.url,'content-type':'application/json'},body:JSON.stringify({code:web.code})});
    cookie=paired.headers.get('set-cookie').split(';')[0];
    for(let n=1;n<=21;n++)await presenter.submit(feedback.get(n)?.quote ?? '隔离普通问题 '+n);
    const first=await state(),saved=changes(first);assert.equal(saved.length,2);assert.equal(opens,1);assert.equal(calls,21);
    assert.deepEqual(saved.map(e=>e.text),['这是第4轮的实际回复。','这是第21轮的实际回复。']);
    assert.deepEqual(saved.map(e=>e.change.method.triggers[0].quote),[feedback.get(4).quote,feedback.get(21).quote]);
    assert.ok(saved.every(e=>e.change.turnId===e.turnId));assert.equal(first.turnChange.turnId,saved[1].turnId);
    assert.ok(first.entries.some(e=>e.role==='assistant'&&e.change===null));
    assert.equal(first.turnUpdates,undefined);assert.equal(first.turnChanges,undefined);
    assert.deepEqual(changes(await state()),saved,'同一授权客户端重连只读当前快照');
    await presenter.submit('/list');await presenter.submit('/use os');
    assert.deepEqual(changes(await state()),saved,'重新挂载从已有回执按真实回合恢复两张卡片');
    assert.equal(calls,21);assert.equal(opens,1,'重挂只读，不为恢复回执打开模型线程');
    assert.equal(Object.keys((await readEvolution(directory)).turnUpdates).length,2);
    await presenter.submit('/use ops');const other=await state();assert.equal(changes(other).length,0);assert.equal(other.turnChange,null);
    await presenter.submit('/use os');
    await mkdir(join(workspace,'global/skills/active-gate'),{recursive:true});
    await writeFile(join(workspace,'global/skills/active-gate/SKILL.md'),'按本场独立作答裁决。');
    await writeFile(join(directory,'goal.md'),'# 隔离目标\n只考当前对象关系。');
    await presenter.submit('/exam 1m 对象关系');const exam=await state();assert.ok(exam.exam);
    assert.equal(exam.turnChange,null);assert.ok(exam.entries.every(e=>!Object.hasOwn(e,'change')));
    await presenter.submit('/exam abort');await presenter.submit('/list');
    await writeFile(join(directory,'module.yaml'),'name: 隔离私域\nforeground: {provider: agy, model: private}\n');
    await presenter.submit('/use os');const privateView=await state();
    assert.equal(privateView.turnChange,null);assert.ok(privateView.entries.every(e=>!Object.hasOwn(e,'change')));
  }finally{await web.close();await presenter.shutdown();}
}));

test('冲突记忆当轮留待征询：文件未动，最新通知和回答回执含受限真实片段，重连/重挂保留事件且不进入私域或考场',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os'),path=join(directory,'memory.md'),quote='以后讲解先给整体地图。';
  const before='旧偏好：'+'先逐项讲细节。'.repeat(220),after='建议偏好：'+'先给地图，再按需要选点。'.repeat(180);
  const original='其它记忆 NOT_FOR_RECEIPT\n\n'+before+'\n\n保留其它有效经验。\n';
  await writeFile(path,original);
  let calls=0,evolution=null;
  const presenter=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async({})=>({
    close(){},refreshContext(){},steward:()=>stewardReply({evolution}),async send(_text,emit){
      evolution=null;if(++calls===1)(evolution = {basis:'durable_feedback',memories:[{quote,conflictsWith:before}],
        proposal:{file:'memory.md',remove:before,insert:after,reason:'本人提出与旧记忆不同的长期偏好，须先确认替换。',
          expected:'本人确认后才按新偏好跨会话沿用。',evidence:[{role:'user',quote}]}});
      emit('先按本轮要求给地图，长期记录等你确认。');return '先按本轮要求给地图，长期记录等你确认。';
    }})});
  const web=await openWeb(presenter,{workspace,port:0,deviceTrust:async()=>undefined});
  let cookie;
  const state=async()=>{
    const response=await fetch(web.url+'/api/state',{headers:{cookie}});assert.equal(response.status,200);return response.json();
  };
  try{
    const paired=await fetch(web.url+'/api/pair',{method:'POST',headers:{origin:web.url,'content-type':'application/json'},body:JSON.stringify({code:web.code})});
    cookie=paired.headers.get('set-cookie').split(';')[0];
    await presenter.submit(quote);assert.equal(await readFile(path,'utf8'),original);
    const current=await state(),receipt=current.turnChange,pending=receipt.pendingMemory;
    assert.equal(receipt.method,null);assert.deepEqual(receipt.assets,[],'征询不是实际写入');
    assert.deepEqual(Object.keys(pending).sort(),['after','before','triggers']);
    assert.equal(pending.before,before.slice(0,1200)+'…');assert.equal(pending.after,after.slice(0,1200)+'…');
    assert.deepEqual(pending.triggers,[{turn:receipt.turnId,role:'user',quote}]);
    assert.deepEqual(current.entries.find(e=>e.role==='assistant'&&e.turnId===receipt.turnId).change,receipt);
    assert.ok(!JSON.stringify(current).includes('NOT_FOR_RECEIPT'),'只公开实际替换片段，不发其它记忆');
    assert.equal((await readEvolution(directory)).pending.file,'memory.md');
    assert.deepEqual((await state()).turnChange,receipt);
    await presenter.submit('/list');await presenter.submit('/use os');const remounted=await state();
    assert.deepEqual(remounted.turnChange,receipt);
    assert.deepEqual(remounted.entries.find(e=>e.role==='assistant'&&e.turnId===receipt.turnId).change,receipt);
    await presenter.submit('/evolve');await presenter.submit('n');
    assert.equal(await readFile(path,'utf8'),original);assert.equal((await readEvolution(directory)).pending,null);
    assert.deepEqual((await state()).entries.find(e=>e.role==='assistant'&&e.turnId===receipt.turnId).change,receipt,
      '回执保留当轮提出征询的事实，不随之后决定改写历史');
    assert.equal(calls,1);
    await mkdir(join(workspace,'global/skills/active-gate'),{recursive:true});
    await writeFile(join(workspace,'global/skills/active-gate/SKILL.md'),'只按本场独立作答裁决。');
    await writeFile(join(directory,'goal.md'),'# 隔离目标\n只考对象关系。');
    await presenter.submit('/exam 1m 对象关系');const exam=await state();
    assert.ok(exam.exam);assert.equal(exam.turnChange,null);assert.ok(exam.entries.every(e=>!Object.hasOwn(e,'change')));
    await presenter.submit('/exam abort');await presenter.submit('/list');
    await writeFile(join(directory,'module.yaml'),'name: 隔离私域\nforeground: {provider: agy, model: private}\n');
    await presenter.submit('/use os');const privateView=await state();
    assert.equal(privateView.turnChange,null);assert.ok(privateView.entries.every(e=>!Object.hasOwn(e,'change')));
    assert.equal(await readFile(path,'utf8'),original);
  }finally{await web.close();await presenter.shutdown();}
}));
