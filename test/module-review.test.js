import { stewardReply } from './steward-fixture.js';
import assert from 'node:assert/strict';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { createPresenter } from '../src/tui/presenter.js';
import { readEvolution } from '../src/core/evolution.js';
import { openLobby } from '../src/core/lobby.js';
import { profileMarker } from '../src/core/profile.js';
import { withWorkspace } from './workspace-fixture.js';

const empty=()=>({state:null,memories:[],proposal:null,observations:[]});
const index=text=>JSON.parse(text.slice(text.lastIndexOf('\n')+1));
test('自然交谈当轮查本人相关档案而非追加一次提问；问候不带整档、收尾及其他模块不能查',()=>withWorkspace(async w=>{
  const dir=join(w,'modules/os'),file=join(w,'private.md'),ask='想聊聊我的健康';
  await appendFile(join(dir,'module.yaml'),"foreground: {provider: agy, model: private}\nprofile: '"+file+"'\n");
  await writeFile(join(dir,'state.md'),'STATUS: 私人断点样本\n');
  const original=profileMarker+'\n- 2026-01-10 · 身体 · #p-12345678\n  内容：上周入睡要很久。\n  来源：仅本机出处\n\n- 2026-01-11 · 学业 · #p-22345678\n  内容：学业乙。\n  来源：另外的出处\n';
  await writeFile(file,original);
  let opens=0, read; const calls=[];
  const v=await openLobby(w,{initialModule:'os',connect:async({context,readProfile,recordNote})=>{
    opens++;read=readProfile;assert.doesNotMatch(context,/私人档案路径|入睡要很久|学业乙|仅本机出处/);
    return {close(){},refreshContext(){},async send(text,emit,s){
      calls.push(text);
      if(s?.outputSchema){await assert.rejects(readProfile({topic:'身体'}));return JSON.stringify(empty());}
      let answer='我在听。';
      if(text==='这次不查档案')await assert.rejects(readProfile({topic:'身体'}));
      if(text===ask){
        const excerpt=await readProfile({topic:'身体'});
        assert.match(excerpt,/上周入睡要很久/);assert.doesNotMatch(excerpt,/学业乙|出处|private\.md/);
        assert.match(await readProfile({topic:'身体',id:'p-12345678'}),/入睡/);
        await assert.rejects(readProfile({topic:'学业'}),/本轮/);
        assert.throws(()=>recordNote({kind:'profile_read',topic:'身体',text:ask}));
        answer='你提到上周入睡很慢，最近有变化吗？';
      }
      emit(answer);return answer;
    }};
  }});
  try {
    await v.submit('/profile');assert.equal(opens,0);
    await v.submit('你好');assert.equal(calls[0],'你好');
    await v.submit(ask);assert.equal(v.snapshot().approval,false);assert.match(v.snapshot().body,/最近有变化吗/);
    await v.submit('这次不查档案');
    assert.deepEqual(calls,['你好',ask,'这次不查档案']);assert.equal(opens,1);await assert.rejects(read({topic:'身体'}));
    assert.equal(await readFile(file,'utf8'),original);
    await v.submit('/close');assert.ok(v.snapshot().home);assert.doesNotMatch(v.snapshot().body,/私人断点样本|学业乙|入睡/);
    await v.submit('/use ops');await v.submit('你好');assert.equal(read,undefined);
  }finally{await v.shutdown();}
}));
test('提供方热变更不能向原线程发送新输入或另一私域的收尾内容',()=>withWorkspace(async w=>{
  let requests=0;const dir=join(w,'modules/os');
  const v=await openLobby(w,{initialModule:'os',connect:async()=>({close(){},refreshContext(){throw Error('越界刷新');},
    send(text,emit){requests++;emit('好');return '好';}})});
  try{
    await v.submit('旧线程');await appendFile(join(dir,'module.yaml'),'foreground: {provider: agy, model: changed}\n');
    await writeFile(join(dir,'state.md'),'STATUS: 新私域断点不可见\n');
    await v.submit('不应发');assert.equal(requests,1);await v.submit('/close');assert.equal(requests,1);
    assert.ok(v.snapshot().home);assert.match(v.snapshot().notice,/未完成收尾/);assert.doesNotMatch(v.snapshot().body,/新私域断点不可见/);
  }finally{await v.shutdown();}
}));
test('发起原线程收尾前留回执；收尾中断不能把延迟响应说成已完成',()=>withWorkspace(async w=>{
  let notify,sendLate;const sent=new Promise(resolve=>{notify=resolve;});
  const v=await openLobby(w,{initialModule:'os',connect:async()=>({close(){sendLate?.(JSON.stringify(empty()));},refreshContext(){},
    async send(text,emit,s){if(!s?.settling){emit('答复');return '答复';}notify();return new Promise(resolve=>{sendLate=resolve;});}})});
  try {
    await v.submit('先聊再关');const closing=v.submit('/close');await sent;
    const directory=join(w,'modules/os');
    assert.equal(Object.values((await readEvolution(directory)).closures)[0].status,'closing');
    await v.shutdown();await closing;
    assert.equal(Object.values((await readEvolution(directory)).closures)[0].status,'incomplete');
  }finally{await v.shutdown();}
}));
test('普通使用→同一线程全场收尾→原模块状态、偏好与已投放方法→下次真正投放→撤回',()=>withWorkspace(async w=>{
  const dir=join(w,'modules/os'), path='skills/trace.md', original=await readFile(join(dir,path),'utf8');
  await appendFile(join(dir,'module.yaml'),'foreground: {model: lecturer, effort: high}\n');
  const pref='以后讲交接请保留对象名称', questions=Array.from({length:11},(_,i)=>i===0?pref:'第'+i+'问'+'.'.repeat(100));
  let opened=0,closes=0;
  const options={initialModule:'os',refreshEvery:0,connect:async({context,loadSkill,onModelRun})=>{
    const n=++opened, user=[];
    return {async close(){}, async refreshContext(){}, async send(text,emit,s) {
      assert.equal(s.model,'lecturer');assert.equal(s.effort,'high');
      if (!s.outputSchema) {
        user.push(text); const skill=await loadSkill('trace');
        if(n===2) {assert.match(context,/已讲未考核/);assert.ok(context.includes(pref));assert.match(skill,/明确移交双方/);}
        onModelRun({requestedModel:'lecturer',requestedEffort:'high'});
        emit('甲把对象交接给乙。');return '甲把对象交接给乙。';
      }
      closes++;assert.equal(s.settling,true);
      const {turns,observe}=index(text);assert.equal(turns.length,user.length);
      if(n===1) {
        assert.equal(turns.length,11);assert.ok(!text.includes(questions[1]));assert.equal(turns[0].start,pref);
        const proof={turn:turns[0].id,role:'user',quote:pref};
        return JSON.stringify({...empty(),state:{text:'STATUS: 已讲未考核',evidence:[proof]},memories:[{turn:proof.turn,quote:pref,conflictsWith:null}],
          proposal:{file:path,remove:original,insert:'明确移交双方',expected:'指出交接双方',reason:'原方法缺少交接',evidence:[proof]}});
      }
      return JSON.stringify({...empty(),observations:[{id:observe[0].id,turn:turns[0].id,status:'behavior_changed',note:'不是因果证据',
        evidence:{turn:turns[0].id,role:'assistant',quote:'把对象交接给'}}]});
    }};
  }};
  const v=await createPresenter(w,options);
  try {
    for(const q of questions) await v.submit(q);
    await v.submit('/close');assert.ok(v.snapshot().home);assert.equal(closes,1);
    assert.match(v.snapshot().notice,/11 轮/);assert.equal(opened,1);
    const changes=v.snapshot().changeReceipt;
    assert.equal(changes.method.after,'明确移交双方');assert.equal(changes.method.triggers[0].quote,pref);
    assert.deepEqual(changes.assets.map(x=>x.file),['state.md','memory.md']);
    assert.equal(changes.assets[0].triggers[0].role,'user');
    await v.submit('/use os');assert.equal(v.snapshot().latestChange.id,changes.method.id);
    await v.submit('另一个可比任务'); await v.submit('/close');
    assert.equal(opened,2);assert.equal(closes,2);
    assert.equal((await readEvolution(dir)).history.at(-1).observation.status,'behavior_changed');
    await v.submit('/use os');await v.submit('/evolve undo');assert.equal(await readFile(join(dir,path),'utf8'),original);
    await v.submit('/close');assert.equal(closes,2);assert.equal(opened,2);assert.ok(!v.snapshot().changeReceipt);
  } finally {await v.shutdown();}
}));
test('为空、切模块、分离均不派单；无效收尾只说原话留存，不重试；另一同模块终端不被结算',()=>withWorkspace(async w=>{
  const dir=join(w,'modules/os');let turns=0, closes=0;
  const opts={initialModule:'os',refreshEvery:0,connect:async()=>({async close(){},async refreshContext(){},
    async send(text,emit,s){if(!s?.outputSchema){turns++;emit('回复');return '回复';} closes++;
      if(text.includes('另一终端')) assert.fail('串会话');
      return '无法解析';}})};
  const a=await createPresenter(w,opts),b=await createPresenter(w,opts);
  try {
    await a.submit('/close');assert.equal(turns+closes,0);await a.submit('/use os');
    await b.submit('另一终端');await a.submit('这次');await a.submit('/close');assert.ok(a.snapshot().home);
    assert.match(a.snapshot().notice,/未完成收尾/);assert.equal(closes,1);
    assert.equal(Object.values((await readEvolution(dir)).closures)[0].status,'incomplete');
    await a.submit('/use ops');await a.submit('/list');await b.submit('/list');assert.equal(closes,1);
  } finally {await Promise.all([a.shutdown(),b.shutdown()]);}
}));
test('新方法只进建议，回大厅不代批；重新进入可提出意见或采纳，未挂载原线程不花额度',()=>withWorkspace(async w=>{
  const dir=join(w,'modules/os'),file='skills/new-way.md';let calls=0;
  const v=await createPresenter(w,{initialModule:'os',refreshEvery:0,connect:async()=>({async close(){},async refreshContext(){},
    async send(text,emit,s){calls++;if(!s?.outputSchema){emit('需要一种新方法');return '需要一种新方法';}const t=index(text).turns[0];
      return JSON.stringify({...empty(),proposal:{file,remove:'',insert:'新方法正文',reason:'独立用途',expected:'走完专属流程',
        evidence:[{turn:t.id,role:'assistant',quote:'需要一种新方法'}]}});}})});
  try {
    await v.submit('开始');await v.submit('/close');assert.ok(v.snapshot().home);assert.match(v.snapshot().notice,/待听取意见/);
    await assert.rejects(readFile(join(dir,file)),{code:'ENOENT'});
    await v.submit('/use os');await v.submit('/evolve');assert.equal(v.snapshot().approvalKind,'evolution');
    await v.submit('/close');assert.ok(v.snapshot().home);assert.equal(calls,2);
    await v.submit('/use os');await v.submit('/evolve');await v.submit('y');
    assert.match(await readFile(join(dir,file),'utf8'),/新方法正文/);assert.equal(calls,2);
  }finally{await v.shutdown();}
}));

test('工程收尾和 Other 修订均走原 Steward；Actor 不再接收收尾 JSON 请求',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os'),file='skills/new-way.md';let closes=0,revisions=0,actors=0;
  const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async()=>({close(){},refreshContext(){},
    send(text,emit,opts){assert.ok(!opts.outputSchema);actors++;emit('需要一种新方法');return '需要一种新方法';},
    steward(text,{outputSchema}){
      if(outputSchema.properties.posture)return stewardReply();
      if(outputSchema.properties.state){closes++;const t=index(text).turns[0];return JSON.stringify({...empty(),proposal:{file,remove:'',insert:'先定位对象',reason:'独立用途',expected:'先定位对象',evidence:[{turn:t.id,role:'assistant',quote:'需要一种新方法'}]}});}
      revisions++;const args=index(text);assert.equal(args.feedback,'增加边界');return JSON.stringify({file,remove:'',insert:'先定位对象，再核对边界',reason:'补充边界',expected:'指出对象边界',evidence:args.previous.evidence});
    }})});
  try{
    await p.submit('开始');await p.submit('/close');assert.equal(closes,1);assert.equal(actors,1);
    await p.submit('/use os');await p.submit('继续');await p.submit('/evolve');await p.submit('other 增加边界');
    assert.equal(revisions,1);assert.match(p.snapshot().text,/边界/);assert.equal(actors,2);
    await p.submit('y');assert.equal(await readFile(join(directory,file),'utf8'),'先定位对象，再核对边界\n');
  }finally{await p.shutdown();}
}));
