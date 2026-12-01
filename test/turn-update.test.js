import { stewardReply } from './steward-fixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createPresenter } from '../src/tui/presenter.js';
import { createDialogue } from '../src/core/dialogue.js';
import { readEvolution } from '../src/core/evolution-store.js';
import { readJournal, createJournal } from '../src/core/session-log.js';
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

test('普通轮直接提炼两段真实经历，不等收尾；保留逐条来源、边界与无损撤回',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os'),memory='- 先看对象和状态。\n';
  await writeFile(join(directory,'memory.md'),memory);
  const journal=createJournal(directory),prior='新机制先给我对象关系，不要一上来列全部函数。';
  await journal.finish(await journal.begin({text:prior}),{text:'先建立对象与状态地图。'});
  let mode='pattern',right=0;
  const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async()=>({close(){},refreshContext(){},
    send(_t,emit){emit('局部疑问直接解释，不重复全景。');return '局部疑问直接解释，不重复全景。';},
    steward(text){
      right++;const t=JSON.parse(text.slice(text.indexOf('\n')+1)),old=t.memoryReview.recentExperiences.find(x=>x.user===prior);
      assert.ok(old);assert.equal(t.memoryReview.memory,memory);
      const ref=(turn,quote)=>({turn,role:'user',quote});
      const refs=[ref(t.turnId,t.user),...(mode==='pattern'?[ref(old.id,prior)]:[])];
      return stewardReply({evolution:{basis:'experience_pattern',memories:[],proposal:null,globalPromotion:null,consolidation:{
        reason:'两次真实反馈界定何时建立地图、何时直答。',
        axioms:[{when:'进入陌生机制且尚未建立整体关系时',structure:'先标出对象、状态与交接，再选择当前需要的一条路径。',
          whenNot:'仅追问一个局部分支时，不重画完整地图。',evidence:refs}],guardrails:[],
        counterfactual:{positive:{turn:old.id,quote:prior,action:'先画对象和状态关系'},
          negative:{turn:t.turnId,quote:t.user,vetoed:'对局部分支重复全景'}}}}});
    }} )});
  try {
    await p.submit('这次只是问一个分支，不用重新讲全景。');
    const book=await readEvolution(directory),h=book.history.find(x=>x.kind==='consolidation');
    assert.ok(h,'没有点击收尾也必须完成抽象');assert.equal(h.axioms[0].evidence.length,2);
    assert.match(await readFile(join(directory,'memory.md'),'utf8'),/When NOT：仅追问/u);
    await p.submit('/evolve undo');assert.equal(await readFile(join(directory,'memory.md'),'utf8'),memory);
    mode='single';await p.submit('这次只是问一个分支，不用重新讲全景。');
    assert.match(p.snapshot().notice,/至少两轮/u);
    assert.equal(await readFile(join(directory,'memory.md'),'utf8'),memory);
    assert.equal(right,2,'没有另开模型做提炼');
  } finally {await p.shutdown();}
}));

test('长期反馈可归并已有同义散句；旧资产出处不冒充新原话，下一轮实投并可撤回',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os'),hard='禁止用虚构片段替代原始代码。';
  const memory='- 陌生设备先画对象。\n- 陌生内核先画输入输出。\n- '+hard+'\n';
  await writeFile(join(directory,'memory.md'),memory);
  let delivered,reviews=0;
  const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async o=>{
    assert.match(o.stewardContext,/已有结构化规则已经覆盖且仅漏执行/);
    assert.match(o.stewardContext,/existing_memory.*不证明本人在本轮说过/u);
    delivered=o.context;
    return {close(){},refreshContext(c){delivered=c;},
      send(_text,emit){emit('直接解释当前局部问题。');return '直接解释当前局部问题。';},
      steward(text){
        if(++reviews>1)return stewardReply();
        const t=JSON.parse(text.slice(text.indexOf('\n')+1));
        const existing=quote=>({turn:'existing_memory',role:'user',quote});
        return stewardReply({evolution:{basis:'durable_feedback',memories:[],proposal:null,globalPromotion:null,consolidation:{
          reason:'明确反馈重申旧规则，整理同义散句而非再追加一条。',
          axioms:[{when:'进入陌生机制时',structure:'画出对象与输入输出关系，再沿当前请求追踪交接。',
            whenNot:'局部追问不重复完整地图。',evidence:[{turn:t.turnId,role:'user',quote:t.user},existing('陌生设备先画对象。'),existing('陌生内核先画输入输出。')]}],
          guardrails:[{rule:hard,evidence:[existing(hard)]}],graduated:[],counterfactual:{
            positive:{turn:t.turnId,quote:t.user,action:'先画对象关系'},
            negative:{turn:t.turnId,quote:t.assistant,vetoed:'对局部追问重复完整地图'}}}}});
      }};
  }});
  try {
    await p.submit('以后遇到陌生机制，先建立对象关系，再沿请求追踪。');
    const h=(await readEvolution(directory)).history.at(-1);
    assert.equal(h.kind,'consolidation');assert.equal(h.axioms[0].evidence.filter(e=>e.turn==='existing_memory').length,2);
    const after=await readFile(join(directory,'memory.md'),'utf8');
    assert.match(after,/When NOT：局部追问/u);assert.ok(after.includes(hard));
    await p.submit('只解释这个字段。');
    assert.ok(delivered.includes(after.trim()));assert.equal(await readFile(join(directory,'memory.md'),'utf8'),after);
    assert.equal(reviews,2,'每轮仅原有一次 Steward，没有额外提炼模型');
    await p.submit('/evolve undo');assert.equal(await readFile(join(directory,'memory.md'),'utf8'),memory);
  } finally {await p.shutdown();}
}));

test('跨模块共性在普通轮自动提出，只有本人确认才写全局',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os'),quote='以后先给对象和输入输出，再讲当前路径。';
  await writeFile(join(workspace,'modules/ops/memory.md'),'- 定位问题时先核对输入输出与对象边界。\n');
  const global=join(workspace,'global/memory.md');let calls=0;
  const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async()=>({close(){},refreshContext(){},
    send(_t,emit){emit('先核对对象和输入输出。');return '先核对对象和输入输出。';},steward(text){
      calls++;const t=JSON.parse(text.slice(text.indexOf('\n')+1));assert.equal(t.memoryReview.peerModules[0].id,'ops');
      return stewardReply({evolution:{basis:'durable_feedback',memories:[],proposal:null,consolidation:null,globalPromotion:{
        kind:'cognition',when:'进入陌生系统且尚未定位问题时',structure:'先核对对象和输入输出，再沿当前路径验证因果。',
        whenNot:'局部事实追问不重新展开全局。',reason:'两个模块都出现对象和边界定位需求。',peerModule:'ops',
        peerQuote:'定位问题时先核对输入输出与对象边界。',evidence:[{turn:t.turnId,role:'user',quote:t.user}]}}});
    }} )});
  try {
    await p.submit(quote);const book=await readEvolution(directory);
    assert.equal(book.pending.kind,'global_promotion');
    assert.equal(await readFile(global,'utf8').catch(e=>e.code==='ENOENT'?'':Promise.reject(e)),'');
    await p.submit('/evolve');await p.submit('y');
    assert.match(await readFile(global,'utf8'),/核对对象和输入输出/u);
    assert.equal(calls,1,'确认不增加模型调用');
  } finally {await p.shutdown();}
}));

test('归并过程中记忆或历史引文发生漂移，保留本人版本与回答，不发布旧候选',async()=>{
  for(const drift of ['memory','journal'])await withWorkspace(async workspace=>{
    const directory=join(workspace,'modules/os'),prior='先核对对象关系，再追踪状态。',memory='- 先看对象。\n';
    await writeFile(join(directory,'memory.md'),memory);
    const log=createJournal(directory);await log.finish(await log.begin({text:prior}),{text:'先画对象关系。'});
    const d=createDialogue({workspace,directory,connect:async()=>({close(){},refreshContext(){},
      send(_t,emit){emit('局部追问直接解释。');return '局部追问直接解释。';},async steward(text){
        const t=JSON.parse(text.slice(text.indexOf('\n')+1)),old=t.memoryReview.recentExperiences.find(x=>x.user===prior);
        if(drift==='memory')await writeFile(join(directory,'memory.md'),memory+'- 本人并发修改。\n');
        else {
          const file=join(directory,'sessions/active.jsonl');
          await writeFile(file,(await readFile(file,'utf8')).replace(prior,prior.replace('对象','其他')));
        }
        return stewardReply({evolution:{basis:'experience_pattern',memories:[],proposal:null,consolidation:{reason:'核对地图与局部分支的边界。',
          axioms:[{when:'陌生机制尚未定位时',structure:'核对对象关系，再追踪状态迁移。',whenNot:'局部追问不重讲全景。',
            evidence:[{turn:old.id,role:'user',quote:prior},{turn:t.turnId,role:'user',quote:t.user}]}],guardrails:[],
          counterfactual:{positive:{turn:old.id,quote:prior,action:'先画对象关系'},negative:{turn:t.turnId,quote:t.user,vetoed:'重讲全景'}}}}});
      }})});
    try {
      const result=await d.speak('局部问题不要重讲全景。',()=>{});
      assert.equal(result.text,'局部追问直接解释。');assert.match(result.notice,/未写入|已变化|已被编辑/u);
      assert.equal(await readFile(join(directory,'memory.md'),'utf8'),drift==='memory'?memory+'- 本人并发修改。\n':memory);
      assert.equal((await readEvolution(directory)).history.length,0);
    }finally{await d.close();}
  });
});

test('Actor 纯对话、Steward 当轮发布；先落盘，再更新；下一轮加载新版本且收尾去重',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os'),memory=await readFile(join(directory,'memory.md'),'utf8');
  let sends=0,reviews=0,opens=0,liveContext,firstTurn;
  const presenter=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async o=>{
    opens++;liveContext=o.context;
    assert.equal(o.proposeUpdate,undefined);assert.equal(o.reportLearningTarget,undefined);assert.equal(o.recordNote,undefined);
    return {close(){},refreshContext(c){liveContext=c;},async send(_text,emit){
      const loaded=await o.loadSkill('trace');
      if(++sends===1)assert.match(loaded,new RegExp(before));
      else {assert.ok(liveContext.includes(preference));assert.ok(loaded.includes(after));}
      emit('先看地图，再选一个点。');return '先看地图，再选一个点。';
    },async steward(text,{outputSchema}){
      if(outputSchema.properties.posture){
        reviews++;const t=JSON.parse(text.slice(text.indexOf('\n')+1));
        assert.equal(t.user,reviews===1?preference:'继续');assert.equal(t.assistant,'先看地图，再选一个点。');
        if(reviews===1){
          firstTurn=t.turnId;assert.equal(t.deliveredSkills[0].content,before);
          assert.equal(await readFile(join(directory,file),'utf8'),before);assert.equal(await readFile(join(directory,'memory.md'),'utf8'),memory);
          assert.equal((await readJournal(directory)).turns.length,0);
          return stewardReply({evolution:candidate(),steer:'下一轮先给对象地图。'});
        }
        assert.equal(t.deliveredSkills[0].content,reviews===2?after:undefined);return stewardReply();
      }
      const index=JSON.parse(text.slice(text.lastIndexOf('\n')+1));assert.equal(index.applied[0].turnId,firstTurn);
      return JSON.stringify(empty());
    },steer(note){assert.match(note,/对象地图/);}};
  }});
  const phone=bridge(presenter);
  try{
    await presenter.submit(preference);assert.equal(sends,1);assert.equal(reviews,1);assert.equal(opens,1);
    const s=phone.snapshot(),r=s.turnChange;assert.equal(r.turnId,firstTurn);assert.equal(r.method.version,skillVersion(after));
    assert.equal(s.entries.find(e=>e.turnId===firstTurn && e.role==='assistant').text,'先看地图，再选一个点。');
    assert.equal(r.assets[0].triggers[0].quote,preference);assert.match(s.notice,/本轮已保存/);
    await presenter.submit('继续');assert.equal(reviews,2);await presenter.submit('继续');assert.equal(reviews,3);await presenter.submit('/close');
    const book=await readEvolution(directory);assert.equal(book.history.length,1);assert.equal(Object.values(book.closures)[0].status,'done');
    assert.equal((await readFile(join(directory,'memory.md'),'utf8')).split(preference).length,2);
  }finally{phone.dispose();await presenter.shutdown();}
}));

test('普通无变化、事实纠正、一次性选择和漏执行均不固化；中断轮不调用右脑',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os');let basis=null,reviews=0;
  const d=createDialogue({workspace,directory,context:'隔离材料',connect:async({loadSkill})=>({close(){},refreshContext(){},
    async send(_text,emit){await loadSkill('trace');emit('本轮纠正。');if(basis==='interrupted')throw Object.assign(Error('中止'),{code:turnInterrupted});return '本轮纠正。';},
    steward(){reviews++;return stewardReply({evolution:basis?{basis,memories:[],proposal:null}:null});}})});
  try{
    for(const b of [null,'execution_lapse','fact_correction','one_time']){basis=b;await d.speak(preference,()=>{});}
    basis='interrupted';await assert.rejects(d.speak(preference,()=>{}),/中止/);assert.equal(reviews,4);
    assert.equal(await readFile(join(directory,file),'utf8'),before);assert.equal((await readEvolution(directory)).history.length,0);
    const turns=(await readJournal(directory)).turns;assert.equal(turns.at(-1).status,'interrupted');
    assert.deepEqual(turns.slice(1,-1).map(t=>t.updateBasis),['execution_lapse','fact_correction','one_time']);
  }finally{await d.close();}
}));

test('Steward 抛错、非法 JSON 或非法 evolution 不丢掉已完成回答与其他字段',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os');let kind='throw';
  const d=createDialogue({workspace,directory,connect:async()=>({close(){},refreshContext(){},send(_t,emit){emit('完整回答');return '完整回答';},
    steward(){if(kind==='throw')throw Error('右脑失联');if(kind==='json')return '{bad';
      return stewardReply({posture:{layer:'concept',assumed:'已知输入输出'},evolution:{basis:'bad'}});}})});
  try{
    for(const k of ['throw','json','evolution']){kind=k;const r=await d.speak('普通问题',()=>{});assert.equal(r.text,'完整回答');assert.match(r.notice,/答复已保留/);}
    const turns=(await readJournal(directory)).turns;assert.ok(turns.every(t=>t.status==='complete'));assert.equal(turns[2].turnState.layer,'concept');
    assert.equal((await readEvolution(directory)).history.length,0);
  }finally{await d.close();}
}));

test('新 Skill 与冲突记忆只征询，原文保留且审批不额外调用模型',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os'),memory=await readFile(join(directory,'memory.md'),'utf8');let kind='new',sends=0;
  const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async()=>({close(){},refreshContext(){},
    send(_t,emit){sends++;emit('已提出候选，等你决定。');return '已提出候选，等你决定。';},steward(){
      const c=candidate('method_defect','skills/map.md');c.proposal.remove='';
      if(kind==='conflict'){c.basis='durable_feedback';c.memories=[{quote:preference,conflictsWith:memory}];c.proposal={...c.proposal,file:'memory.md',remove:memory,insert:preference};}
      return stewardReply({evolution:c});}})});
  try{
    await p.submit(preference);assert.match(p.snapshot().notice,/待听取意见/);await assert.rejects(readFile(join(directory,'skills/map.md')),{code:'ENOENT'});
    await p.submit('/evolve');await p.submit('n');kind='conflict';await p.submit(preference);
    assert.equal(await readFile(join(directory,'memory.md'),'utf8'),memory);assert.equal((await readEvolution(directory)).pending.file,'memory.md');
    await p.submit('/evolve');await p.submit('y');assert.equal(await readFile(join(directory,'memory.md'),'utf8'),preference);assert.equal(sends,2);
  }finally{await p.shutdown();}
}));

test('外部编辑保留实际版本；日志未落盘不得发布',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os');let behavior='human';
  const d=createDialogue({workspace,directory,connect:async({loadSkill})=>({close(){},refreshContext(){},
    async send(_t,emit){await loadSkill('trace');emit('正常答复');return '正常答复';},async steward(){
      if(behavior==='human')await writeFile(join(directory,file),'本人编辑后的当前版本。');
      else {const log=join(directory,'sessions/active.jsonl');await unlink(log);await mkdir(log);}
      return stewardReply({evolution:candidate('method_defect')});}})});
  try{
    const r=await d.speak(preference,()=>{});assert.match(r.notice,/未写入/);assert.equal(await readFile(join(directory,file),'utf8'),'本人编辑后的当前版本。');
    assert.equal((await readEvolution(directory)).history.length,0);await writeFile(join(directory,file),before);behavior='journal';
    await assert.rejects(d.speak(preference,()=>{}),/日志必须/);assert.equal(await readFile(join(directory,file),'utf8'),before);
  }finally{await d.close();}
}));

test('同模块两个双脑会话并发，最多发表一份旧版本修订，不覆盖彼此证据',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os'),ready=Promise.withResolvers(),release=Promise.withResolvers();let staged=0;
  const make=insert=>createDialogue({workspace,directory,connect:async({loadSkill})=>({close(){},refreshContext(){},
    async send(_t,emit){await loadSkill('trace');emit('各自任务回复');return '各自任务回复';},async steward(){
      const c=candidate('method_defect');c.proposal.insert=insert;if(++staged===2)ready.resolve();await release.promise;return stewardReply({evolution:c});}})});
  const a=make('会话甲的修订。'),b=make('会话乙的修订。');
  try{
    const left=a.speak(preference,()=>{}),right=b.speak(preference,()=>{});await ready.promise;release.resolve();
    const results=await Promise.all([left,right]);assert.equal(results.filter(r=>r.notice.includes('本轮已保存')).length,1);
    assert.equal(results.filter(r=>r.notice.includes('未写入')).length,1);
    const book=await readEvolution(directory);assert.equal(book.history.length,1);assert.equal(Object.keys(book.turnUpdates).length,1);
    assert.equal(await readFile(join(directory,file),'utf8'),book.history[0].after);assert.equal((await readJournal(directory)).turns.length,2);
  }finally{release.resolve();await a.close();await b.close();}
}));

test('回复期间改私域提供方拒绝旧双脑候选，保留回答并提示',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os');
  const d=createDialogue({workspace,directory,connect:async({loadSkill})=>({close(){},refreshContext(){},async send(_t,emit){
    await loadSkill('trace');await writeFile(join(directory,'module.yaml'),'name: 已改为私域\nforeground: {provider: agy, model: private}\n');
    emit('旧线程答复保留。');return '旧线程答复保留。';},steward:()=>stewardReply({evolution:candidate()})})});
  try{
    const result=await d.speak(preference,()=>{});assert.match(result.notice,/模块配置已改变/);assert.equal(result.text,'旧线程答复保留。');
    assert.equal((await readEvolution(directory)).history.length,0);assert.equal(await readFile(join(directory,file),'utf8'),before);
    assert.ok(!(await readFile(join(directory,'memory.md'),'utf8')).includes(preference));
  }finally{await d.close();}
}));
