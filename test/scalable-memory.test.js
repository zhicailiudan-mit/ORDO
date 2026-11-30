import test from 'node:test';
import assert from 'node:assert/strict';
import { link, lstat, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { withWorkspace } from './workspace-fixture.js';
import { assembleContext } from '../src/core/context.js';
import { scanModules } from '../src/core/modules.js';
import { workspaceStamp } from '../src/core/workspace-refresh.js';
import { memoryTopics, readMemoryTopic, archiveTopics } from '../src/core/memory-topics.js';
import { topicFile } from '../src/core/archive-files.js';
import { createDialogue } from '../src/core/dialogue.js';
import { openCodexSession } from '../src/adapters/codex-session.js';
import { parseStewardTurn } from '../src/core/steward.js';
import { stewardReply } from './steward-fixture.js';
import { turnBasis } from '../src/core/workbench.js';
import { consolidateMemory } from '../src/core/dream-consolidation.js';
import { readEvolution, reflectModule, undoEvolution, decideEvolution, previewEvolution } from '../src/core/evolution.js';
import { commitEvolution, recoverEvolution } from '../src/core/evolution-store.js';
import { buildGlobalPromotion, globalReferences, appendGlobal } from '../src/core/global-promotion.js';
import { methodView, latestMethod } from '../src/core/change-view.js';
import { withModuleLock } from '../src/core/session-log.js';

const put=async(workspace,file,text)=>{const path=join(workspace,file);await mkdir(dirname(path),{recursive:true});await writeFile(path,text);};
const turn={id:'fresh',session:'origin',seq:1,mode:'EXPLORE',status:'complete',skills:[],
  user:'我已经能独立写调度器，现在要比较不同工程方案的证据和边界。',assistant:'先记录输入输出与边界条件，再用反例核对结论。'};
const ref=(role='user',t=turn)=>({turn:t.id,role,quote:t[role]});
const shape=extra=>({state:null,memories:[],proposal:null,observations:[],consolidation:null,topicArchives:[],globalPromotion:null,...extra});
const settle=(workspace,extra,options={})=>reflectModule({workspace,directory:join(workspace,'modules/os'),turns:[turn],
  sessionId:turn.session,ask:()=>JSON.stringify(shape(extra)),...options});
const archive=()=>({topic:'scheduler',title:'调度器架构经验',entries:[{summary:'追踪状态转移前先明确输入输出和所有权边界。',evidence:[ref('assistant')]}]});
const peer='先记录输入输出与边界条件，再用反例核对结论。';
const promotion=()=>({kind:'cognition',when:'从一个现象推导通用结论时',structure:'先记录输入输出和边界条件，再用反例核对结论。',
  whenNot:'证据未覆盖的边界不外推。',reason:'两个工程模块均以对象边界和反例校准推断，不依赖领域术语。',peerModule:'ops',peerQuote:peer,evidence:[ref()]});
const privateFixture=async workspace=>{
  await put(workspace,'modules/evolution/module.yaml','name: 私人\nforeground:\n  provider: agy\n  model: fixture\n');
  await put(workspace,'modules/evolution/state.md','STATUS: 私人\n');
  await put(workspace,'modules/evolution/memory.md','SECRET_PRIVATE_MEMORY\n');
  await put(workspace,'modules/personal/module.yaml','name: 私人档案\nprofile: "'+join(workspace,'private.md').replaceAll('\\','/')+'"\n');
  await put(workspace,'modules/personal/state.md','STATUS: 私人档案\n');
  await put(workspace,'modules/personal/memory.md','SECRET_PROFILE_MEMORY\n');
};

test('全局 Core 记忆可选、紧随 operator 注入、热重载；私域与 profile 工程档案隔离',()=>withWorkspace(async workspace=>{
  const modules=await scanModules(workspace),os=modules.find(m=>m.id==='os');
  assert.doesNotMatch(await assembleContext(workspace,os,{managed:true}),/全局核心记忆/);
  const before=await workspaceStamp(workspace,modules,os);
  await put(workspace,'global/memory.md','- 全局校准：先核对证据再外推。\n');
  const context=await assembleContext(workspace,os,{managed:true});
  assert.match(context,/全局核心记忆：跨模块认知与行为校准 · global\/memory.md/);
  assert.ok(context.indexOf('operator.md')<context.indexOf('全局核心记忆'));
  assert.ok(context.indexOf('全局核心记忆')<context.indexOf('focus.md'));
  assert.notEqual(await workspaceStamp(workspace,modules,os),before);
  assert.doesNotMatch(context,/layer=|\[\[STATE|hygiene.md/);
  await privateFixture(workspace);
  for(const module of (await scanModules(workspace)).filter(m=>['evolution','personal'].includes(m.id))) {
    await put(workspace,'modules/'+module.id+'/memory/hidden.md','# 隐私\nSECRET_TOPIC\n');
    const text=await assembleContext(workspace,module,{managed:true});
    assert.doesNotMatch(text,/全局核心记忆|SECRET_TOPIC|长期经验档案目录|概念升维逃生阀/);
    assert.deepEqual(await memoryTopics(module.directory),[]);
    await assert.rejects(readMemoryTopic(module.directory,{topic:'hidden'}),/不开放/);
  }
  await put(workspace,'global/memory.md','  \n');
  assert.doesNotMatch(await assembleContext(workspace,os),/全局核心记忆/);
}));

test('concept 结构化坐标不进入逐字符正文，成功轮坐标经 turnBasis 暴露',()=>withWorkspace(async workspace=>{
  assert.deepEqual(parseStewardTurn(stewardReply({posture:{layer:'concept',assumed:'已知当前机制的输入输出'}}),{learning:true}).turnState,{layer:'concept',assumed:'已知当前机制的输入输出'});
  const answer='用状态机与不变量描述计算模型。';
  const d=createDialogue({workspace,directory:join(workspace,'modules/os'),connect:async()=>({close(){},refreshContext(){},
    steward:()=>stewardReply({posture:{layer:'concept',assumed:'已知当前机制的输入输出'}}),
    send(_text,emit){for(const c of answer)emit(c);return answer;}})});
  try {
    await d.speak('这里的通用计算模型是什么？',text=>assert.doesNotMatch(text,/STATE|\[\[/));
    assert.deepEqual(turnBasis(d.lastJournalTurn).posture,{layer:'concept',assumed:'已知当前机制的输入输出'});
    assert.equal(d.completedTurns[0].turnState.layer,'concept');
  } finally {await d.close();}
}));

test('L3 目录只挂摘要且最多30项，按需读取、缺页拒绝、路径与链接拒绝',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os'),modules=await scanModules(workspace),os=modules.find(m=>m.id==='os');
  await put(workspace,'modules/os/memory/scheduler.md','# 调度器\nBODY_NOT_STARTUP\n');
  const text=await assembleContext(workspace,os,{managed:true});
  assert.match(text,/scheduler：调度器/);assert.doesNotMatch(text,/BODY_NOT_STARTUP/);
  assert.ok(text.indexOf('模块记忆：memory.md')<text.indexOf('模块长期经验档案目录'));
  assert.match(await readMemoryTopic(directory,{topic:'scheduler'}),/BODY_NOT_STARTUP/);
  const stamp=await workspaceStamp(workspace,modules,os);
  await put(workspace,'modules/os/memory/scheduler.md','# 调度器\nCHANGED_BODY\n');
  assert.notEqual(await workspaceStamp(workspace,modules,os),stamp);
  await assert.rejects(readMemoryTopic(directory,{topic:'scheduler'},{mode:'EXAM'}),/不开放/);
  await assert.rejects(readMemoryTopic(directory,{topic:'scheduler'},{privateModule:true}),/不开放/);
  await assert.rejects(readMemoryTopic(directory,{topic:'missing'}),/没有此长期主题/);
  for(const topic of ['../memory','..','a/b','A','x.md','con','nul','com1','lpt0','a'.repeat(49),''])
    assert.throws(()=>topicFile(topic),/主题名/);
  await assert.rejects(readMemoryTopic(directory,{topic:'scheduler',extra:1}),/只接受/);
  await link(join(directory,'memory/scheduler.md'),join(directory,'memory/hard.md'));
  await assert.rejects(readMemoryTopic(directory,{topic:'hard'}),/独立普通文件/);
  await rm(join(directory,'memory/hard.md'));
  await mkdir(join(workspace,'outside'));
  await symlink(join(workspace,'outside'),join(directory,'memory/link.md'),'junction');
  await assert.rejects(readMemoryTopic(directory,{topic:'link'}),/独立普通文件/);
  await rm(join(directory,'memory/link.md'));
  for(let i=0;i<35;i++) await put(workspace,'modules/os/memory/topic-'+i+'.md','# 主题'+i+'\n');
  assert.equal((await memoryTopics(directory)).length,30);
  await rm(join(directory,'memory'),{recursive:true});
  await symlink(join(workspace,'outside'),join(directory,'memory'),'junction');
  await assert.rejects(readMemoryTopic(directory,{topic:'hidden'}),/普通目录/);
}));

test('ordo_read_memory 走真实动态工具协议并记入本轮输入；EXAM、迟到、私域禁用',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os');await put(workspace,'modules/os/memory/scheduler.md','# 调度器\nTOOL_READ_BODY\n');
  let handler,wire,number=0;
  const d=createDialogue({workspace,directory,context:'测试上下文',connect:options=>openCodexSession(options,async(_dir,event,_fail,call)=>{
    handler=call;
    return {close(){},async request(method,p){
      if(method==='thread/start'){if(p.dynamicTools)wire=p;return {thread:{id:p.dynamicTools?'thread':'steward',path:null}};}
      if(method==='turn/start') {
        if(p.threadId==='steward'){event('item/completed',{threadId:'steward',item:{type:'agentMessage',id:'s',text:stewardReply()}});event('turn/completed',{threadId:'steward',turn:{status:'completed'}});return {turn:{id:'s'}};}
        const id=String(++number);event('turn/started',{threadId:'thread',turn:{id}});
        const use=()=>handler({threadId:'thread',turnId:id,tool:'ordo_read_memory',arguments:{topic:'scheduler'}});
        if(p.input[0].text==='EXAM') await assert.rejects(use(),/不开放/);
        else assert.match((await use()).contentItems[0].text,/TOOL_READ_BODY/);
        event('item/completed',{threadId:'thread',turnId:id,item:{type:'agentMessage',id:'msg'+id,text:'按经验比较边界。'}});
        event('turn/completed',{threadId:'thread',turn:{id,status:'completed'}});return {turn:{id}};
      }
      return {};
    }};
  })});
  try {
    await d.speak('按需读调度经验',()=>{});
    assert.ok(wire.dynamicTools.some(t=>t.name==='ordo_read_memory'));
    const input=d.readTurnInput(d.lastJournalTurn.id);
    assert.ok(input.tools.includes('ordo_read_memory'));
    assert.ok(input.events.some(e=>e.kind==='tool' && e.label==='ordo_read_memory' && e.text.includes('TOOL_READ_BODY')));
    await assert.rejects(handler({threadId:'thread',turnId:'1',tool:'ordo_read_memory',arguments:{topic:'scheduler'}}),/不开放/);
    await d.speak('EXAM',()=>{},[],{mode:'EXAM'});
  } finally {await d.close();}
  await privateFixture(workspace);
  const privateD=createDialogue({workspace,directory:join(workspace,'modules/evolution'),foreground:()=>({provider:'agy'}),
    connect:async options=>{assert.equal(options.readMemory,undefined);return {close(){},send(_t,emit){emit('私人回答');return '私人回答';}};}});
  try {await privateD.speak('聊聊',()=>{});} finally {await privateD.close();}
}));

test('收尾自动归档主题、严格新引文、去重与历史回执；undo 精确恢复或删除新文件',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os'),file=join(directory,'memory/scheduler.md');
  const result=await settle(workspace,{topicArchives:[archive()]});
  assert.match(result.notice,/memory\/scheduler.md/);
  assert.equal(result.changes.assets[0].topicArchive,true);assert.equal(result.changes.assets[0].before,'');
  const body=await readFile(file,'utf8');assert.match(body,/^# 调度器架构经验\n- \[\d{4}-\d{2}-\d{2}\]/u);
  const history=(await readEvolution(directory)).history.at(-1);assert.equal(history.kind,'topic_archive');assert.equal(history.before,null);
  const duplicate=await archiveTopics(directory,[archive()], [turn]);assert.deepEqual(duplicate,[]);
  await withModuleLock(directory,()=>undoEvolution(directory));await assert.rejects(lstat(file),{code:'ENOENT'});
  const previous='# 原标题\r\n- [2026-01-01] 旧经验。\r\n';await writeFile(file,previous);
  const next={...turn,id:'second',session:'second'},draft=archive();draft.entries[0].evidence=[ref('assistant',next)];
  await settle(workspace,{topicArchives:[draft]},{turns:[next],sessionId:'second'});
  assert.ok((await readFile(file,'utf8')).startsWith(previous));
  await undoEvolution(directory);assert.equal(await readFile(file,'utf8'),previous);
  draft.entries[0].evidence[0].quote='伪造的原话';
  await assert.rejects(archiveTopics(directory,[draft],[next]),/本场真实逐字原话/);
  await privateFixture(workspace);
  await assert.rejects(archiveTopics(join(workspace,'modules/evolution'),[archive()],[turn]),/私人模块/);
}));

const consolidation=()=>({reason:'已经进入独立实现阶段，保留具体工程边界。',axioms:[{when:'比较工程方案时',structure:'先记录输入输出，再核对状态转移边界。',
  whenNot:'不外推未验证的边界。',evidence:[ref()]}],guardrails:[],graduated:[],counterfactual:{
    positive:{turn:turn.id,quote:turn.user,action:'按输入输出比较状态转移。'},
    negative:{turn:turn.id,quote:turn.assistant,vetoed:'把未验证的边界当成结论。'}}});
test('阶段毕业须新证据、完整历史与 undo；未毕业硬禁令和工具禁令不得蒸发',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os'),old='目前阶段禁止深入实现调度器。',tool='禁止 answer-me-with-html。';
  const memory='- '+old+'\n- '+tool+'\n';await writeFile(join(directory,'memory.md'),memory);
  const c=consolidation();c.guardrails=[{rule:tool,evidence:[{turn:'existing_memory',role:'user',quote:tool}]}];
  assert.throws(()=>consolidateMemory(c,memory,[turn],{}),/硬禁令/);
  c.graduated=[{oldClause:old,reason:'本人已经能独立实现调度器，旧入门保护不再适用。',evidence:[ref()]}];
  await settle(workspace,{consolidation:c});
  const book=await readEvolution(directory),h=book.history.at(-1);
  assert.equal(h.graduated[0].oldClause,old);assert.doesNotMatch(h.after,/目前阶段禁止/);assert.ok(h.after.includes(tool));
  await undoEvolution(directory);assert.equal(await readFile(join(directory,'memory.md'),'utf8'),memory);
  const noFresh=structuredClone(c);noFresh.graduated[0].evidence=[{turn:'existing_memory',role:'user',quote:old}];
  assert.throws(()=>consolidateMemory(noFresh,memory,[turn],{}),/本场真实新证据/);
  const removeTool=structuredClone(c);removeTool.guardrails=[];removeTool.graduated.push({oldClause:tool,reason:'进入新阶段',evidence:[ref()]});
  assert.throws(()=>consolidateMemory(removeTool,memory,[turn],{}),/工具级死禁令/);
  const notRevoked={...turn,user:'我升级了，但仍然'+tool};
  const misleading=structuredClone(removeTool);misleading.graduated.forEach(g=>g.evidence=[ref('user',notRevoked)]);
  misleading.axioms[0].evidence=[ref('user',notRevoked)];misleading.counterfactual.positive.quote=notRevoked.user;
  assert.throws(()=>consolidateMemory(misleading,memory,[notRevoked],{}),/工具级死禁令/);
  const explicit={...turn,user:turn.user+' 我明确取消旧限制：'+tool};
  removeTool.axioms[0].evidence=[ref('user',explicit)];removeTool.graduated.forEach(g=>g.evidence=[ref('user',explicit)]);
  removeTool.counterfactual.positive.quote=explicit.user;
  assert.doesNotMatch(consolidateMemory(removeTool,memory,[explicit],{}).after,/answer-me-with-html/);
  const large=consolidation();large.axioms=Array.from({length:6},()=>({...large.axioms[0]}));
  large.guardrails=Array.from({length:6},(_,i)=>({rule:'不外推边界'+i,evidence:[ref()]}));
  const expanded=consolidateMemory(large,'- 旧阶段普通规则\n',[turn],{});
  assert.ok(expanded.after.split('\n').filter(l=>l.trim()).length<=32);
}));

test('自动双模块全局晋升只生成待审，y 后原子写入、留历史、下一模块挂载',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os');await put(workspace,'modules/ops/memory.md','- '+peer+'\n');
  await privateFixture(workspace);
  const result=await settle(workspace,{globalPromotion:promotion()},{ask:text=>{
    const index=JSON.parse(text.slice(text.lastIndexOf('\n')+1));
    assert.deepEqual(index.peerModules,[{id:'ops',memory:'- '+peer}]);assert.equal(index.globalMemory,null);
    assert.doesNotMatch(JSON.stringify(index),/SECRET_PRIVATE|SECRET_PROFILE/);
    return JSON.stringify(shape({globalPromotion:promotion()}));
  }});
  const p=result.pending;assert.equal(p.scope,'global');assert.equal(p.file,'global/memory.md');
  assert.equal(p.peerModule,'ops');assert.equal(p.before,null);assert.equal(p.remove,'');
  assert.match(result.notice,/跨模块全局认知\/行为共性/);
  assert.equal(methodView(p).status,'待征询 · 跨模块全局晋升');assert.equal(latestMethod(await readEvolution(directory)).id,p.id);
  assert.match(previewEvolution(p),/同侪 ops/);await assert.rejects(lstat(join(workspace,'global/memory.md')),{code:'ENOENT'});
  await withModuleLock(directory,()=>decideEvolution({workspace,directory,id:p.id,decision:'y'}));
  assert.equal(await readFile(join(workspace,'global/memory.md'),'utf8'),p.after);
  const accepted=(await readEvolution(directory)).history.at(-1);assert.equal(accepted.kind,'global_promotion');
  assert.equal(methodView(accepted).status,'已升入全局记忆');assert.equal(accepted.peerQuote,peer);
  const ops=(await scanModules(workspace)).find(m=>m.id==='ops');
  assert.ok((await assembleContext(workspace,ops,{managed:true})).includes(p.insert));
}));

test('晋升拒绝单模块、私域同侪、假引文、旧证据、口号、无边界、重复与超容；不覆盖现有待审',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os');await put(workspace,'modules/ops/memory.md','- '+peer+'\n');await privateFixture(workspace);
  const build=(draft,extra={})=>buildGlobalPromotion({workspace,directory,draft,turns:[turn],book:{history:[]},globalBefore:null,...extra});
  for(const [mutate,error] of [
    [p=>p.peerModule='os',/另一非私域/],[p=>p.peerModule='evolution',/另一非私域/],
    [p=>p.peerModule='personal',/私域/],[p=>p.peerQuote='不存在的原句',/同侪引文/],
    [p=>p.evidence[0].quote='伪造原话',/逐字原话/],[p=>p.structure='运用第一性原理思维',/空泛口号/],
    [p=>p.whenNot='持续提高效率',/否定边界/],
  ]) {const p=promotion();mutate(p);await assert.rejects(build(p),error);}
  const old={...ref(),turn:'old'},p=promotion();p.evidence=[old];
  await assert.rejects(build(p,{book:{history:[{evidence:[old]}]}}),/freshTurns/);
  const valid=await build(promotion());await assert.rejects(build(promotion(),{globalBefore:valid.after}),/相同规则/);
  assert.throws(()=>appendGlobal(Array(34).fill('- existing').join('\n'),valid.insert),/35行/);
  const book=await readEvolution(directory),pending={id:'occupied',file:'memory.md',before:'old',after:'new',evidence:[ref()]};
  await commitEvolution(directory,book,{...book,pending});
  const result=await settle(workspace,{globalPromotion:promotion()});assert.deepEqual(result.pending,pending);
  await assert.rejects(build(promotion(),{directory:join(workspace,'modules/evolution')}),/私人模块/);
  const fresh={...turn,id:'private-fresh',session:'private-fresh'};
  await assert.rejects(settle(workspace,{globalPromotion:promotion()},{privateModule:true,turns:[fresh],sessionId:fresh.session}),/私人模块/);
}));

test('全局提案拒绝并发漂移，保留待审；拒绝不写盘，崩溃恢复在全局锁下完成',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os');await put(workspace,'modules/ops/memory.md','- '+peer+'\n');
  const {pending}=await settle(workspace,{globalPromotion:promotion()});
  await put(workspace,'global/memory.md','- 用户并发改动。\n');
  await assert.rejects(decideEvolution({workspace,directory,id:pending.id,decision:'y'}),/已被编辑/);
  assert.equal((await readEvolution(directory)).pending.id,pending.id);
  await decideEvolution({workspace,directory,id:pending.id,decision:'n'});
  assert.equal(await readFile(join(workspace,'global/memory.md'),'utf8'),'- 用户并发改动。\n');
  assert.equal(methodView((await readEvolution(directory)).history.at(-1)).status,'未采纳');
  const current=await readEvolution(directory),before=await readFile(join(workspace,'global/memory.md'),'utf8');
  const after=appendGlobal(before,pending.insert),next={...current,cursor:current.cursor+1};
  await writeFile(join(directory,'sessions/evolution.json'),JSON.stringify({...current,applying:{next,
    changes:[{scope:'global',file:'global/memory.md',before,after}]}}));
  await recoverEvolution(directory);assert.equal(await readFile(join(workspace,'global/memory.md'),'utf8'),after);
  assert.equal((await readEvolution(directory)).cursor,next.cursor);
}));

test('确认全局晋升前同侪撤权或引文已删除时不发布，仍可拒绝旧提案',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os');await put(workspace,'modules/ops/memory.md','- '+peer+'\n');
  const {pending}=await settle(workspace,{globalPromotion:promotion()});
  await put(workspace,'modules/ops/module.yaml','name: 私人\nprivate: true\n');
  await assert.rejects(decideEvolution({workspace,directory,id:pending.id,decision:'y'}),/私域/);
  await put(workspace,'modules/ops/module.yaml','name: 工程\n');
  await put(workspace,'modules/ops/memory.md','- 本人已撤回原条目。\n');
  await assert.rejects(decideEvolution({workspace,directory,id:pending.id,decision:'y'}),/来源已变化/);
  await assert.rejects(readFile(join(workspace,'global/memory.md')),{code:'ENOENT'});
  assert.equal((await readEvolution(directory)).pending.id,pending.id);
  await decideEvolution({workspace,directory,id:pending.id,decision:'n'});
  assert.equal((await readEvolution(directory)).pending,null);
}));

test('两个工程模块同时确认全局晋升，文件锁只允许一份旧全文提案写入',()=>withWorkspace(async workspace=>{
  await put(workspace,'modules/os/memory.md','- '+peer+'\n');await put(workspace,'modules/ops/memory.md','- '+peer+'\n');
  const first=(await settle(workspace,{globalPromotion:promotion()})).pending;
  const secondDraft=promotion();secondDraft.peerModule='os';secondDraft.structure='先核对证据与边界条件，再记录可复现的输入输出。';
  const second=(await settle(workspace,{globalPromotion:secondDraft},{directory:join(workspace,'modules/ops')})).pending;
  const entries=[['os',first],['ops',second]];
  const results=await Promise.allSettled(entries.map(([id,p])=>{
    const directory=join(workspace,'modules',id);
    return withModuleLock(directory,()=>decideEvolution({workspace,directory,id:p.id,decision:'y'}));
  }));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  const winner=results.findIndex(r=>r.status==='fulfilled'),loser=1-winner;
  assert.match(results[loser].reason.message,/已被编辑/);
  assert.equal(await readFile(join(workspace,'global/memory.md'),'utf8'),entries[winner][1].after);
  assert.equal((await readEvolution(join(workspace,'modules',entries[loser][0]))).pending.id,entries[loser][1].id);
}));

test('同侪参考剥离闭卷块、每模块24行、最多8模块；未注册与私域不进入',()=>withWorkspace(async workspace=>{
  await privateFixture(workspace);
  for(let i=0;i<10;i++) {
    const id='eng-'+i;
    await put(workspace,'modules/'+id+'/module.yaml','name: 工程\n');
    await put(workspace,'modules/'+id+'/state.md','STATUS: 准备\n');
    await put(workspace,'modules/'+id+'/memory.md','<!-- ORDO:EXAM_GAP 2026-01-01 test -->\n- SECRET_EXAM_GAP\n<!-- /ORDO:EXAM_GAP -->\n'+Array(30).fill('- ordinary').join('\n'));
  }
  const data=await globalReferences(workspace,join(workspace,'modules/os'));
  assert.equal(data.peerModules.length,8);assert.ok(data.peerModules.every(m=>m.memory.split('\n').length===24));
  const next=await globalReferences(workspace,join(workspace,'modules/os'),{after:data.nextPeer});
  assert.equal(new Set([...data.peerModules,...next.peerModules].filter(m=>m.id.startsWith('eng-')).map(m=>m.id)).size,10,'同侪分批轮转，不能永远只看按名称排列的前八个模块');
  assert.doesNotMatch(JSON.stringify(data),/SECRET|evolution|personal|not-registered/);
}));
