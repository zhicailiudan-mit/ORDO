import { stewardReply, targetReply } from './steward-fixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { appendFile, mkdir, readFile, unlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withWorkspace } from './workspace-fixture.js';
import { createPresenter } from '../src/tui/presenter.js';
import { openWeb } from '../src/web/http.js';
import { createJournal } from '../src/core/session-log.js';
import { bridge } from '../src/web/bridge.js';
import { readEvolution, commitEvolution } from '../src/core/evolution-store.js';
import { restartBlocker } from '../src/web/cli.js';

test('暂离驻留保持双脑、历史、模型和重启门禁；编号与 @ 续接不重连，换模块才释放',()=>withWorkspace(async workspace=>{
  const connections=[], preference={model:'kept',effort:'high'};
  const p=await createPresenter(workspace,{initialModule:'os',initialPreference:preference,refreshEvery:0,connect:async options=>{
    const connection={options,closed:0,sent:[]};connections.push(connection);
    return {close(){connection.closed++;},refreshContext(){},steward:()=>stewardReply(),async send(text){connection.sent.push(text);return '同一热线程回答';}};
  }});
  const b=bridge(p);
  try {
    await p.submit('第一轮'); const history=p.snapshot().entries, key=p.snapshot().liveSessionId;
    await p.submit('/list');
    assert.equal(connections[0].closed,0);assert.equal(p.snapshot().mounted,undefined);
    assert.equal(b.snapshot().module,null);assert.equal(p.snapshot().unsettledSession,true);
    assert.equal(restartBlocker(p.snapshot(),false,false),'保留原会话，结束本次后更新');
    assert.deepEqual([b.snapshot().resumeCard.moduleId,b.snapshot().resumeCard.live,b.snapshot().resumeCard.unsettledTurns],['os',true,1]);
    assert.equal(b.snapshot().modules.find(m=>m.id==='os').live,true);
    await writeFile(join(workspace,'modules/os/state.md'),'STATUS: 暂离期间有外部更新\n下一步：核对热同步。\n');
    await p.submit('/use os');
    assert.equal(connections.length,1);assert.equal(p.snapshot().liveSessionId,key);
    assert.deepEqual(p.snapshot().entries,history);assert.deepEqual(p.snapshot().modelSettings,preference);
    assert.equal(p.snapshot().mounted.status,'STATUS: 暂离期间有外部更新');
    await p.submit('/list');await p.submit(String(p.snapshot().modules.findIndex(m=>m.id==='os')+1));
    assert.equal(connections.length,1);assert.deepEqual(p.snapshot().entries,history);
    await p.submit('/list');await p.submit('@os 第二个问题');
    assert.equal(connections.length,1);assert.deepEqual(connections[0].sent,['第一轮','第二个问题']);
    assert.equal(p.snapshot().entries.at(-2).text,'第二个问题');
    await p.submit('/list');await p.submit('/use ops');
    assert.equal(connections[0].closed,1);assert.equal(p.snapshot().unsettledSession,false);
    await p.submit('新模块');assert.equal(connections.length,2);
    await p.submit('/list');await p.submit('/quit');assert.equal(connections[1].closed,1);
  } finally {b.dispose();await p.shutdown();}
}));

test('EXAM/待定范围不驻留；暂离前后 provider/profile 漂移均释放旧线程',()=>withWorkspace(async workspace=>{
  await mkdir(join(workspace,'global/skills/active-gate'),{recursive:true});
  await writeFile(join(workspace,'global/skills/active-gate/SKILL.md'),'独立作答');
  const connections=[];
  const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async options=>{
    const c={closed:0,provider:options.foreground?.provider};connections.push(c);
    return {close(){c.closed++;},refreshContext(){},async send(){return '回答';}};
  }});
  try {
    await p.submit('普通问题');await p.submit('/exam 1m');assert.ok(p.snapshot().examRequest);
    await p.submit('/list');assert.equal(connections[0].closed,1);assert.equal(p.snapshot().liveModuleId,undefined);
    await p.submit('/use os');await p.submit('/exam 1m 指定主题');assert.ok(p.snapshot().examRequest);
    await p.submit('不考细节');assert.ok(p.snapshot().exam);
    await p.submit('/list');assert.equal(connections[1].closed,1);assert.equal(p.snapshot().exam,undefined);
    await p.submit('/use os');await p.submit('旧配置');await p.submit('/list');
    await writeFile(join(workspace,'modules/os/module.yaml'),'name: 操作系统\nforeground: {provider: agy, model: fixture}\n');
    await p.submit('/use os');assert.equal(connections[2].closed,1);await p.submit('新提供方');
    assert.equal(connections[3].provider,'agy');
    await p.submit('/list');
    const profile=join(workspace,'profile.md');await writeFile(profile,'# 私人档案\n');
    await writeFile(join(workspace,'modules/os/module.yaml'),`name: 操作系统\nprofile: '${profile}'\nforeground: {provider: agy, model: fixture}\n`);
    await p.submit('/use os');assert.equal(connections[3].closed,1);
    await p.submit('档案配置');
    await writeFile(join(workspace,'modules/os/module.yaml'),'name: 操作系统\n');
    await p.submit('/list');assert.equal(connections[4].closed,1);assert.equal(p.snapshot().liveModuleId,undefined);
  } finally {await p.shutdown();}
}));

test('resumeCard 冷态选 active/state 最新工程模块，私域即使最新或正在访问也不泄露',()=>withWorkspace(async workspace=>{
  const os=join(workspace,'modules/os'),ops=join(workspace,'modules/ops');
  for(const [id,yaml] of [['private','name: 私人\nforeground: {provider: agy, model: fixture}\n'],['evolution','name: 演化\n']]) {
    const dir=join(workspace,'modules',id);await mkdir(dir,{recursive:true});
    await writeFile(join(dir,'module.yaml'),yaml);await writeFile(join(dir,'state.md'),'STATUS: PRIVATE_SECRET\n隐私断点');
    await utimes(join(dir,'state.md'),9000,9000);
  }
  await mkdir(join(os,'sessions'),{recursive:true});await writeFile(join(os,'sessions/active.jsonl'),'');
  await writeFile(join(os,'goal.md'),'# 目标\n<!-- ORDO:GOAL_DIGEST_START -->\n\n## 摘要\n- 能解释新机制\n<!-- ORDO:GOAL_DIGEST_END -->\n');
  await utimes(join(os,'state.md'),1000,1000);await utimes(join(ops,'state.md'),2000,2000);
  await utimes(join(os,'sessions/active.jsonl'),3000,3000);
  const p=await createPresenter(workspace,{refreshEvery:0}),b=bridge(p);
  try {
    assert.deepEqual(b.snapshot().resumeCard,{moduleId:'os',name:'操作系统',title:'ORDO_M1_CONTEXT_OK',summary:'',nextAction:'查验状态交接。',goalRef:{file:'goal.md',line:5},goalLabel:'能解释新机制',status:'ORDO_M1_CONTEXT_OK',checkpoint:'查验状态交接。',
      goal:'能解释新机制',hasGoal:true,canExam:true,live:false,unsettledTurns:0});
    for(const id of ['private','evolution']) {
      const m=b.snapshot().modules.find(m=>m.id===id);assert.equal(m.locked,true);assert.equal(m.status,'');assert.equal(m.live,false);
      await p.submit('/use '+id);assert.equal(b.snapshot().resumeCard.moduleId,'os');assert.equal(b.snapshot().resumeCard.live,false);
      await p.submit('/list');assert.equal(b.snapshot().resumeCard.moduleId,'os');
    }
    await utimes(join(ops,'state.md'),4000,4000);await p.submit('/list');
    assert.equal(b.snapshot().resumeCard.moduleId,'ops');assert.equal(b.snapshot().resumeCard.canExam,false);
    for(const id of ['os','ops'])await writeFile(join(workspace,'modules',id,'module.yaml'),'name: 私人\nforeground: {provider: agy, model: fixture}\n');
    await p.submit('/list');assert.equal(b.snapshot().resumeCard,null);
  } finally {b.dispose();await p.shutdown();}
}));

test('目标自测带三字段快照：不改变模块范围键，拒绝过时/伪造目标，独立考场不送旧讲解',()=>withWorkspace(async workspace=>{
  const ability={ability:'能判断锁交接时的执行者',criterion:'独立预测新情形中的持有者并解释依据',boundary:'不考汇编细节'};
  await mkdir(join(workspace,'global/skills/active-gate'),{recursive:true});
  await writeFile(join(workspace,'global/skills/active-gate/SKILL.md'),'只按本场独立作答裁决。');
  await writeFile(join(workspace,'modules/os/goal.md'),'# 目标\n## 标准与禁考\n考锁交接，不考汇编。');
  let action='set'; const sent=[];
  const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async o=>({
    close(){},refreshContext(){},steward:()=>action==='keep'?stewardReply():targetReply(action==='set'?ability:null),async send(text){
      sent.push(text);
      if(text.startsWith('进入 EXAM'))return '在新调度情境中，请独立作答。';
      return '旧讲解答案：本段已经详细讲完。';
    },
  })});
  const phone=bridge(p); const status=n=>e=>e.status===n;
  const exam=(s,target)=>({action:'send',text:'/exam 30m',module:s.module,closeRevision:s.closeRevision,learningTarget:target});
  try{
    const initial=phone.snapshot();assert.equal(initial.learningTarget,null);
    assert.throws(()=>phone.act(exam(initial,ability)),status(409));
    await p.submit('源码带读');const active=phone.snapshot();assert.deepEqual(active.learningTarget,ability);
    assert.equal(active.closeRevision,initial.closeRevision);
    for(const target of [null,{}, {...ability,boundary:'其他边界'}, {...ability,criterion:''}, {...ability,answer:'原答案'}, {...ability,ability:' '+ability.ability}])
      assert.throws(()=>phone.act(exam(active,target)),status(409));
    action='clear'; await p.submit('先停一下');
    assert.equal(phone.snapshot().closeRevision,active.closeRevision);
    assert.throws(()=>phone.act(exam(active,ability)),status(409));
    action='set';await p.submit('回到原题');action='keep';await p.submit('这里是相同线程？');
    const followup=phone.snapshot();assert.deepEqual(followup.learningTarget,ability);
    assert.throws(()=>phone.act({...exam(followup,ability),text:'/exam 30m 其他主题'}),status(400));
    assert.throws(()=>phone.act(exam(followup,ability),'photo.png'),status(409));
    await phone.act(exam(followup,{...ability}));const locked=phone.snapshot();
    assert.equal(locked.resumeCard,null);
    assert.ok(locked.exam);assert.equal(locked.learningTarget,null);
    assert.notEqual(locked.closeRevision,followup.closeRevision);
    assert.ok(Object.values(ability).every(x=>sent.at(-1).includes(x)));
    assert.doesNotMatch(sent.at(-1),/旧讲解答案/);
    assert.ok(locked.entries.every(e=>!e.text.includes('旧讲解答案')));
    await p.submit('/exam abort');
    assert.equal(phone.snapshot().learningTarget,null);
    await phone.act({action:'send',text:'/exam 20m 旧主题',module:'os',closeRevision:phone.snapshot().closeRevision});
    assert.equal(phone.snapshot().exam.topic,'旧主题');
    await p.submit('/exam abort');await p.submit('/use ops');
    assert.equal(phone.snapshot().learningTarget,null);
    assert.throws(()=>phone.act(exam(followup,ability)),status(409));
  }finally{phone.dispose();await p.shutdown();}
}));

async function pendingSkill(dir) {
  const book=await readEvolution(dir);
  await commitEvolution(dir,book,{...book,pending:{id:'pending-new', file:'skills/follow.md',before:null,after:'方法', insert:'方法',remove:'',
    reason:'需要独立方法',expected:'下次按方法操作',evidence:[{role:'user',quote:'可否新增',turn:'fixture'}]}});
}

test('桌面启动只接受本机签发的一次性票据，不从网址、同网或其他来源授予登录',()=>withWorkspace(async workspace=>{
  const origin='https://other.test:43171',p=await createPresenter(workspace,{refreshEvery:0});
  const w=await openWeb(p,{workspace,port:0,origin,deviceTrust:async()=>undefined});
  try {
    const entry=new URL(w.desktopURL()),ticket=entry.hash.slice(1);
    assert.equal(entry.search,''); assert.equal(entry.pathname,'/desktop');
    const page=await fetch(entry); assert.equal(page.status,200);
    assert.ok(!(await page.text()).includes(ticket));
    const login=(value,headers={})=>fetch(w.url+'/api/desktop-login',{method:'POST',
      headers:{origin:w.url,'content-type':'application/json',...headers},body:JSON.stringify({ticket:value})});
    assert.equal((await fetch(w.url+'/api/ledger')).status,401);
    assert.equal((await fetch(w.url+'/api/goal-map')).status,401);
    assert.equal((await fetch(w.url+'/api/turn-input')).status,401);
    assert.equal((await login(ticket,{origin})).status,403);
    assert.equal((await login(ticket,{'x-forwarded-for':'100.64.0.1'})).status,403);
    assert.equal((await login('not-a-ticket')).status,401);
    const res=await login(ticket); assert.equal(res.status,200);
    const cookie=res.headers.get('set-cookie'); assert.match(cookie,/HttpOnly; SameSite=Strict/);
    assert.equal(res.headers.get('cache-control'),'no-store'); assert.equal(res.headers.get('referrer-policy'),'no-referrer');
    assert.equal((await fetch(w.url+'/api/state',{headers:{cookie:cookie.split(';')[0]}})).status,200);
    assert.equal((await login(ticket)).status,401);
  } finally {await w.close();await p.shutdown();}
}));


test('手机只结束所见的那次挂载：真实断点、纯导航及失败均沿用 Core',()=>withWorkspace(async workspace=>{
  let calls=0;
  const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,
    connect:async()=>{calls++;throw Error('本地导航不应调用模型');}});
  const phone=bridge(p), dir=join(workspace,'modules/os');
  const target=()=>{const {module,closeRevision}=phone.snapshot();return {module,closeRevision};};
  const status=(code)=>error=>error.status===code;
  try {
    const first=target(), close={...first,action:'close'};
    for (const text of ['/quit','/close review'])
      assert.throws(()=>phone.act({...first,action:'send',text}),status(400));
    assert.throws(()=>phone.act({...first,action:'send',text:'/close'},'photo.png'),status(400));
    await p.submit('/use ops'); assert.throws(()=>phone.act(close),status(409));
    await p.submit('/use os'); assert.throws(()=>phone.act(close),status(409));
    assert.throws(()=>phone.act({...first,action:'send',text:'旧页面里的问题'}),status(409));
    await pendingSkill(dir); await p.submit('/evolve'); const approval=phone.snapshot().approval;
    assert.ok(approval.dismissible);
    await phone.act({...target(),action:'close'});
    assert.equal(phone.snapshot().module,null);assert.ok((await readEvolution(dir)).pending);
    await phone.act({action:'use',module:'os'});await p.submit('/evolve');
    const current=target();
    await phone.act({action:'reject',approvalKey:phone.snapshot().approval.key});
    const mounting=p.submit('/brief');
    assert.throws(()=>phone.act({...current,action:'close'}),status(409));
    await mounting;
    await phone.act({...current,action:'close'});
    const receipt=phone.snapshot();
    assert.equal(receipt.module,null); assert.equal(receipt.approval,null);
    for(const file of ['state.md','memory.md'])
      assert.ok(receipt.receipt.includes((await readFile(join(dir,file),'utf8')).trimEnd()));
    assert.ok(!receipt.notice.includes('已保存的状态与记忆'));
    assert.ok(p.snapshot().home && !p.snapshot().stopped);
    await phone.act({action:'use',module:'os'});
    await phone.act({...target(),action:'send',text:' /close '});
    assert.equal(phone.snapshot().receipt,receipt.receipt);
    await phone.act({action:'use',module:'os'});
    await phone.act({...target(),action:'send',text:'/list'});
    assert.equal(phone.snapshot().module,null);assert.equal(phone.snapshot().receipt,null);
    await phone.act({action:'use',module:'os'});
    await phone.act({action:'list'}); // previously deployed pages keep their original navigation
    assert.equal(phone.snapshot().module,null);assert.equal(phone.snapshot().receipt,null);
    await phone.act({action:'use',module:'os'});
    await unlink(join(dir,'state.md'));
    await phone.act({...target(),action:'close'});
    assert.equal(phone.snapshot().module,'os');assert.equal(phone.snapshot().receipt,null);
    assert.ok(phone.snapshot().entries.some(e=>e.text.includes('缺少 state.md')));
    assert.equal(calls,0);
  } finally { phone.dispose(); await p.shutdown(); }
}));

test('手机和桌面共用一个执行者：历史、配对、贴图、流式重连和重发保护',()=>withWorkspace(async workspace=>{
  const journal=createJournal(join(workspace,'modules/os'));
  await journal.finish(await journal.begin({text:'关窗前的问题'}),{text:'上次的回复'});
  let calls=0, photo, append;
  const entered=Promise.withResolvers(), release=Promise.withResolvers();
  const p=await createPresenter(workspace,{refreshEvery:0,connect:async()=>({
    close:async()=>{},refreshContext:async()=>{},send:async(_text,delta,opts)=>{
      calls++; append=delta; photo=await readFile(opts.images[0]); delta('回复前半'); entered.resolve(); await release.promise;
      delta('，以及后半'); return '回复前半，以及后半';
    },
  })});
  const origin='https://study.private.ts.net:43171';
  const w=await openWeb(p,{workspace,port:0,origin});
  try {
    let cookie='';
    const headers=()=>({origin:w.url,cookie,'content-type':'application/json'});
    const get=async(path)=>fetch(w.url+path,{headers:{cookie}});
    const post=(path,obj,extra={})=>fetch(w.url+path,{method:'POST',headers:{...headers(),...extra},body:JSON.stringify(obj)});
    const state=async()=>(await get('/api/state')).json();
    assert.equal((await get('/api/state')).status,401);
    assert.equal((await post('/api/pair',{code:w.code},{origin:'https://untrusted.test'})).status,403);
    const remote=await post('/api/pair',{code:w.code},{origin,host:new URL(origin).host});
    assert.equal(remote.status,200);
    assert.match(remote.headers.get('set-cookie'),/; Secure/u);
    const paired=await post('/api/pair',{code:w.code}); assert.equal(paired.status,200);
    assert.match(paired.headers.get('set-cookie'),/HttpOnly; SameSite=Strict/u);
    cookie=paired.headers.get('set-cookie').split(';')[0];
    await w.desktop.submit('/phone');
    assert.match(w.desktop.snapshot().note,new RegExp(w.code));
    assert.ok(!JSON.stringify(await state()).includes(w.code));
    await w.desktop.submit('/use os');
    assert.deepEqual((await state()).entries.map(e=>e.text),['关窗前的问题','上次的回复']);
    const badImage=await fetch(w.url+'/api/image',{method:'POST',headers:{...headers(),'content-type':'image/png'},body:'text'});
    assert.equal(badImage.status,415);
    const image=await readFile(new URL('../src/web/public/icon-180.png',import.meta.url));
    const uploaded=await fetch(w.url+'/api/image',{method:'POST',headers:{...headers(),'content-type':'image/png'},body:image});
    assert.equal(uploaded.status,201);
    const send={id:'phone-turn',action:'send',module:'os',text:'/proc 的布局，请看这张图',...(await uploaded.json())};
    assert.equal((await post('/api/action',{...send,module:'ops'})).status,409);
    assert.equal((await post('/api/action',send)).status,202);
    await entered.promise;
    assert.equal((await post('/api/action',send)).status,202);
    assert.deepEqual(photo,image);
    assert.equal((await state()).draftReply,'回复前半');
    for(let i=0;i<2;i++){
      const abort=new AbortController();
      const res=await fetch(w.url+'/api/events',{headers:{cookie},signal:abort.signal});
      const chunk=await res.body.getReader().read(); abort.abort();
      assert.match(Buffer.from(chunk.value).toString(),/event: state[\s\S]*回复前半/u);
    }
    const ctrl=new AbortController();
    const compact=await fetch(w.url+'/api/events?compact=1',{headers:{cookie},signal:ctrl.signal});
    const reader=compact.body.getReader();
    assert.match(Buffer.from((await reader.read()).value).toString(),/关窗前的问题/u);
    append('…');
    const live=Buffer.from((await reader.read()).value).toString(); ctrl.abort();
    assert.match(live,/event: live[\s\S]*回复前半…/u);
    assert.ok(!live.includes('关窗前的问题'));
    release.resolve();
    for(let i=0;i<100 && p.snapshot().busy;i++) await delay(20);
    const s=await state();
    assert.equal(s.busy,false);
    assert.deepEqual(s.entries.map(e=>e.role),['user','assistant','user','assistant']);
    assert.equal(s.entries.at(-1).text,'回复前半…，以及后半');
    assert.equal(p.snapshot().entries.at(-1).text,s.entries.at(-1).text);
    assert.equal(calls,1);
    await pendingSkill(join(workspace,'modules/os')); await w.desktop.submit('/evolve');
    const preview=(await state()).approval;
    assert.match(preview.text,/skills\/follow/u);
    assert.equal((await post('/api/action',{id:'wrong-approval',action:'approve',approvalKey:'old'})).status,409);
    assert.equal((await post('/api/action',{id:'decline',action:'reject',approvalKey:preview.key})).status,202);
    for(let i=0;i<100 && p.snapshot().busy;i++) await delay(20);
    assert.equal((await state()).approval,null);
  } finally { release.resolve(); await p.shutdown(); await w.close(); }
}));

test('模块首选讲解员同时用于手机与桌面；未配置模块沿用默认，手选及重启交接优先',()=>withWorkspace(async workspace=>{
  const lecturer={model:'gpt-6.1-terra',effort:'high'}, manual={model:'alternate',effort:'low'};
  await appendFile(join(workspace,'modules/os/module.yaml'),'foreground: {model: gpt-6.1-terra, effort: high}\n');
  const defaults={model:'factory',effort:'medium'}, sent=[];
  const models=[lecturer,manual].map(({model,effort})=>({model,supportedReasoningEfforts:[{reasoningEffort:effort}]}));
  const options={initialModule:'os',refreshEvery:0,discover:async()=>({models,settings:defaults}),
    connect:async()=>({settings:defaults,async close(){},async send(_,delta,{model,effort}) {
      sent.push({model,effort}); delta('答复'); return '答复';
    }})};
  const p=await createPresenter(workspace,options), phone=bridge(p);
  let restored;
  try {
    assert.deepEqual(phone.snapshot().modelSettings,lecturer);
    assert.deepEqual((await phone.models()).current,lecturer);
    await phone.act({action:'send',module:'os',text:'讲解'});
    assert.deepEqual(sent.at(-1),lecturer);
    assert.equal(p.selectedModel(),undefined); // a module default is not a host-wide choice
    await p.submit('/use ops'); await p.submit('排障');
    assert.deepEqual(sent.at(-1),{model:undefined,effort:undefined});
    await p.submit('/use os');
    const {revision}=await phone.models();
    await phone.act({action:'setModel',revision,...manual});
    assert.deepEqual(p.snapshot().modelSettings,manual);
    await p.submit('继续'); assert.deepEqual(sent.at(-1),manual);
    restored=await createPresenter(workspace,{...options,initialPreference:p.selectedModel()});
    await restored.submit('恢复'); assert.deepEqual(sent.at(-1),manual);
  } finally { await restored?.shutdown(); phone.dispose(); await p.shutdown(); }
}));

test('手机选择模型、推理强度，与桌面共享选择和同一活跃对话',()=>withWorkspace(async workspace=>{
  const defaults={model:'standard',effort:'medium'};
  const models=[
    {model:'standard',defaultReasoningEffort:'medium',supportedReasoningEfforts:[{reasoningEffort:'medium'}]},
    {model:'fast',displayName:'快速模型',defaultReasoningEffort:'low',
      supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}]},
    {model:'fixed'}, {model:'hidden',hidden:true},
  ];
  const sent=[], entered=Promise.withResolvers(), release=Promise.withResolvers();
  let sessions=0, discovery=0;
  const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,
    discover:async()=>{if (!discovery++) throw Error('目录暂不可用'); return {models,settings:defaults};},
    connect:async()=>{sessions++;return {settings:defaults,models:async()=>({models,settings:defaults}),
      refreshContext(){},async close(){},async send(_,delta,opts){
        sent.push({model:opts.model,effort:opts.effort});entered.resolve();
        await release.promise;delta('完成');return '完成';
      },
    };},
  });
  const w=await openWeb(p,{workspace,port:0});
  try {
    const h={origin:w.url,'content-type':'application/json'};
    const post=(path,data)=>fetch(w.url+path,{method:'POST',headers:h,body:JSON.stringify(data)});
    const get=path=>fetch(w.url+path,{headers:{cookie:h.cookie ?? ''}});
    assert.equal((await get('/api/models')).status,401);
    h.cookie=(await post('/api/pair',{code:w.code})).headers.get('set-cookie').split(';')[0];
    assert.equal((await get('/api/models')).status,503);
    const list=await (await get('/api/models')).json();
    assert.deepEqual(list.current,defaults);
    assert.deepEqual(list.models.map(m=>m.id),['standard','fast','fixed']);
    assert.deepEqual(list.models[1],{id:'fast',label:'快速模型',efforts:['low','high'],defaultEffort:'low'});
    let revision=list.revision, id=0;
    const set=(model,effort)=>post('/api/action',{id:'model-'+ ++id,action:'setModel',model,effort,revision});
    assert.equal((await set('fast','invalid')).status,400);
    assert.equal((await set('hidden',null)).status,400);
    assert.equal((await set('fast','high')).status,202);
    assert.deepEqual(w.desktop.snapshot().modelSettings,{model:'fast',effort:'high'});
    assert.equal((await set('standard','medium')).status,409);
    assert.equal(sessions,0);
    assert.equal((await post('/api/action',{id:'turn',action:'send',text:'继续',module:'os'})).status,202);
    await entered.promise;
    assert.deepEqual(sent,[{model:'fast',effort:'high'}]);
    assert.equal((await get('/api/models')).status,409);
    release.resolve();
    for(let i=0;i<100 && p.snapshot().busy;i++) await delay(20);
    revision=(await (await get('/api/models')).json()).revision;
    await w.desktop.submit('/model');
    assert.equal((await set('fixed',null)).status,409);
    w.desktop.modelKey('up');w.desktop.modelKey('enter');w.desktop.modelKey('enter');
    assert.deepEqual((await (await get('/api/state')).json()).modelSettings,defaults);
    assert.equal((await set('fixed',null)).status,409);
    revision=(await (await get('/api/models')).json()).revision;
    assert.equal((await set('fixed',null)).status,202);
    await w.desktop.submit('同一对话的下一轮');
    assert.deepEqual(sent.at(-1),{model:'fixed',effort:undefined});
    assert.equal(sessions,1);
    assert.equal(discovery,2); // after mount's first turn, list on the connected session
  } finally { release.resolve();await p.shutdown();await w.close(); }
}));

test('等待语录到点主动推送；手机重连不抽第二条，对话结束即撤下',()=>withWorkspace(async workspace=>{
  await writeFile(join(workspace,'modules/os/quotes.md'),'- 先看证据 | 甲\n- 再作判断 | 乙\n');
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async()=>({
    async close(){},async send(_,delta){started.resolve();await release.promise;delta('答复');return '答复';},
  })});
  const w=await openWeb(p,{workspace,port:0});
  const ctrl=new AbortController();
  try {
    const pair=await fetch(w.url+'/api/pair',{method:'POST',headers:{origin:w.url,'content-type':'application/json'},
      body:JSON.stringify({code:w.code})});
    const headers={cookie:pair.headers.get('set-cookie').split(';')[0]};
    const done=w.desktop.submit('等待一次回复');await started.promise;
    const stream=await fetch(w.url+'/api/events?compact=1',{headers,signal:AbortSignal.any([ctrl.signal,AbortSignal.timeout(6000)])});
    const reader=stream.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer='';
    async function next() {
      while(!buffer.includes('\n\n')) {
        const part=await reader.read();assert.ok(!part.done);buffer+=part.value;
      }
      const cut=buffer.indexOf('\n\n'), data=buffer.slice(0,cut);buffer=buffer.slice(cut+2);
      return [data.match(/event: (\w+)/u)[1],JSON.parse(data.match(/data: (.+)/u)[1])];
    }
    assert.equal((await next())[1].waitingQuote,null);
    let kind,quote;
    do { let data; [kind,data]=await next();quote=data.waitingQuote; } while (!quote);
    assert.equal(kind,'live');
    assert.ok(['先看证据','再作判断'].includes(quote.text));
    assert.equal(quote.text,p.snapshot().waitingQuote.text);
    const state=async()=> (await fetch(w.url+'/api/state',{headers})).json();
    assert.deepEqual((await state()).waitingQuote,quote);
    ctrl.abort();
    const reconnect=new AbortController();
    try {
      const re=await fetch(w.url+'/api/events?compact=1',{headers,signal:reconnect.signal});
      assert.ok(Buffer.from((await re.body.getReader().read()).value).toString().includes(JSON.stringify(quote)));
    } finally {reconnect.abort();}
    release.resolve();await done;
    const s=await state();assert.equal(s.waitingQuote,null);
    assert.ok(s.entries.every(e=>!e.text.includes(quote.text)));
  } finally {release.resolve();ctrl.abort();await p.shutdown();await w.close();}
}));

test('真实轮次有独立投递回执、重挂后原样；考核不能回读历史或误用过期动作',()=>withWorkspace(async workspace=>{
  const dir=join(workspace,'modules/os');
  const journal=createJournal(dir);
  const old=await journal.begin({text:'历史没有索引快照'});
  await journal.finish(old,{text:'历史正文'});
  await writeFile(join(dir,'skills/active-gate.md'),'闭卷测试协议');
  const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,
    connect:async({loadSkill})=>({close(){},refreshContext(){},async send(q,chunk,settings){
      if(settings?.outputSchema) return JSON.stringify({verdict:'GAP',topic:'调度',summary:'待核对让出条件',verified_points:[],gaps:['没有交代让出条件']});
      if(q==='学一轮'){
        await loadSkill('trace');
        settings.onInput?.({kind:'context',provider:'codex',state:'initial',text:'仅点开时可见的合成指令'});
        settings.onInput?.({kind:'message',label:'本轮消息',text:q});
      }
      chunk('在本轮作答');return '在本轮作答';
    }})});
  const b=bridge(p), scope=()=>({module:'os',closeRevision:b.snapshot().closeRevision});
  const send=text=>b.act({action:'send',...scope(),text});
  try{
    await b.ready();
    assert.equal(b.snapshot().entries.at(-1).basis.indexed,null);
    await send('学一轮');
    const answer=b.snapshot().entries.at(-1);
    assert.equal(b.snapshot().entries.at(-2).turnId,answer.turnId);
    assert.ok(answer.turnId && answer.turnId!==old && answer.basis.skills[0].version);
    assert.deepEqual(answer.basis.skills.map(s=>s.id),['trace']);
    assert.deepEqual(answer.basis.indexed,['Skill · skills/active-gate.md','资料 · xv6']);
    assert.equal(b.turnInput('os',scope().closeRevision,answer.turnId).events[0].text,'学一轮');
    assert.ok(!JSON.stringify(b.snapshot()).includes('仅点开时可见的合成指令'));
    assert.throws(()=>b.turnInput('ops',scope().closeRevision,answer.turnId),e=>e.status===409);
    assert.equal(p.snapshot().unsettledSession,true);
    await b.act({action:'list',...scope()});
    await writeFile(join(dir,'skills/later.md'),'只在之后登记');
    await b.act({action:'use',module:'os'});await b.ready();
    assert.deepEqual(b.snapshot().entries.at(-1).basis,answer.basis);
    assert.equal(b.snapshot().entries.at(-1).turnId,answer.turnId);
    assert.equal(b.turnInput('os',scope().closeRevision,answer.turnId).events[0].text,'学一轮');
    const oldScope=scope();
    await send('/exam 1m 调度');
    assert.equal(b.snapshot().examRequest,true);
    assert.equal(b.snapshot().resumeCard,null);
    assert.deepEqual(b.snapshot().entries,[]);
    assert.equal(b.snapshot().brief,null);
    assert.ok(b.snapshot().modules.every(m=>!m.status));
    assert.throws(()=>b.act({...scope(),action:'send',text:'确认范围'},'scope-photo.png'),e=>e.status===400);
    assert.doesNotMatch(b.snapshot().notice,/历史正文|ORDO_M1_CONTEXT_OK/);
    assert.throws(()=>b.act({action:'send',...oldScope,text:'旧草稿'}),e=>e.status===409);
    await assert.rejects(b.ledger('os',scope().closeRevision),e=>e.status===409);
    await assert.rejects(b.goalMap('os',scope().closeRevision),e=>e.status===409);
    assert.throws(()=>b.turnInput('os',scope().closeRevision,answer.turnId),e=>e.status===409);
    await send('只考调度因果');
    assert.ok(b.snapshot().exam);
    assert.ok(b.snapshot().entries.some(e=>e.role==='assistant'));
    assert.ok(!JSON.stringify(b.snapshot()).includes('历史正文'));
    assert.ok(b.snapshot().entries.every(e=>!e.basis));
    assert.throws(()=>b.act({...scope(),action:'send',text:'回答'},'answer-photo.png'),e=>e.status===400);
    await send('/exam end');
    const approval=b.snapshot().approval;
    await b.act({action:'approve',...scope(),approvalKey:approval.key});
    assert.equal(b.snapshot().exam,null);
    const ledger=await b.ledger('os',scope().closeRevision);
    assert.deepEqual(ledger.evidence.map(e=>[e.kind,e.topic,e.source]),[['GAP','调度','memory.md']]);
    assert.match(ledger.evidence[0].detail,/让出条件/);
    await assert.rejects(b.ledger('ops',scope().closeRevision),e=>e.status===409);
  }finally{b.dispose();await p.shutdown();}
}));

test('切换到私域配置后，旧普通入口在下一次热刷新前也不能读取新目标或方法',()=>withWorkspace(async w=>{
  const dir=join(w,'modules/os');
  await writeFile(join(dir,'goal.md'),'# 原目标\n## 阶段 1：起点\n- 了解结构。\n');
  const p=await createPresenter(w,{initialModule:'os',refreshEvery:0}), b=bridge(p);
  try {
    const rev=b.snapshot().closeRevision;
    assert.equal((await b.goalMap('os',rev)).title,'原目标');
    await appendFile(join(dir,'module.yaml'),'foreground: {provider: agy, model: changed}\n');
    await writeFile(join(dir,'goal.md'),'# 新私域目标\n');
    await assert.rejects(b.goalMap('os',rev),e=>e.status===409);
    await assert.rejects(b.ledger('os',rev),e=>e.status===409);
  } finally { b.dispose(); await p.shutdown(); }
}));

test('本人带着目标节点提问：完成后和重进模块都只记为引用，不算通过',()=>withWorkspace(async w=>{
  const dir=join(w,'modules/os');
  await writeFile(join(dir,'goal.md'),'# 学习主线\n## Phase 1：开始\n**主要学习任务：**\n1. 函数交接。\n');
  const p=await createPresenter(w,{initialModule:'os',refreshEvery:0,
    connect:async()=>({close(){},refreshContext(){},send(q,delta){delta('解释交接。');return '解释交接。';}})}), b=bridge(p);
  try {
    await b.ready();
    const map=()=>b.goalMap('os',b.snapshot().closeRevision);
    const n=(await map()).stages[0].topics[0];
    await p.submit('我想深入「'+n.title+'」（'+n.ref+'）。');
    const current=await map();
    assert.equal(current.discussed[0].nodeId,n.id);
    assert.deepEqual(current.evidence,[]);
    await p.submit('/list');await p.submit('/use os');await b.ready();
    assert.deepEqual((await map()).discussed,current.discussed);
  } finally { b.dispose();await p.shutdown(); }
}));

test('中止绑定原操作：旧按钮不能中止同一模块的下一轮、重挂或新考场',()=>withWorkspace(async workspace=>{
  let job,interrupted=0;
  const dir=join(workspace,'modules/os');
  await writeFile(join(dir,'goal.md'),'# 目标\n独立解释');
  await writeFile(join(dir,'skills/active-gate.md'),'考核练习');
  const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async()=>({
    async close(){},refreshContext(){},interrupt(){interrupted++;job.end.resolve();},
    async send(text,delta){delta('处理中');job.start.resolve();await job.end.promise;return '完成';},
  })}),b=bridge(p);
  const mount=()=>({module:'os',closeRevision:b.snapshot().closeRevision});
  async function start(text) {
    job={start:Promise.withResolvers(),end:Promise.withResolvers()};
    const done=b.act({...mount(),action:'send',text});
    await job.start.promise;
    const key=b.snapshot().cancelKey;
    assert.ok(key && b.snapshot().canCancel);
    assert.equal(b.snapshot().cancelKey,key);
    return {request:{...mount(),action:'cancel',cancelKey:key},done};
  }
  const rejected=req=>assert.throws(()=>b.act(req),err=>err.status===409);
  try{
    await b.ready();
    const first=await start('第一轮');
    job.end.resolve();await first.done;
    assert.equal(b.snapshot().cancelKey,null);
    const second=await start('第二轮');
    rejected(first.request);
    rejected({action:'cancel',module:'os'});
    assert.equal(interrupted,0);
    b.act(second.request);await second.done;
    assert.equal(interrupted,1);
    await b.act({...mount(),action:'list'});
    await b.act({action:'use',module:'os'});
    const third=await start('重挂后');
    rejected({...third.request,closeRevision:first.request.closeRevision});
    rejected({...second.request,closeRevision:third.request.closeRevision});
    job.end.resolve();await third.done;
    const exam=await start('/exam 15m 内存');
    rejected(third.request);
    rejected({...exam.request,closeRevision:third.request.closeRevision});
    assert.equal(interrupted,1);
    b.act(exam.request);await exam.done;assert.equal(interrupted,2);
  }finally{job?.end.resolve();b.dispose();await p.shutdown();}
}));

test('回看只显示本模块的已确认 EXAM 回执、标记盲区和真实方法差异',()=>withWorkspace(async workspace=>{
  const dir=join(workspace,'modules/os');
  const pass='# EXAM PASS · 虚拟内存\n\n- Date: 2026-01-12\n- Module: os · 操作系统\n- Elapsed: 3m / 30m\n- Verdict: PASS\n\n## Summary\n现场解释了映射\n\n## Verified Points\n- 能区分映射与驻留\n';
  const file=name=>join(dir,'evidence',name);
  await writeFile(file('2026-01-12-vm.md'),pass);
  await writeFile(file('2026-01-12-wrong.md'),pass.replace('Module: os','Module: ops'));
  await writeFile(file('2026-01-12-note.md'),'# 读书笔记\nPASS');
  const book=await readEvolution(dir);
  await commitEvolution(dir,book,{...book,history:[{file:'skills/trace.md',decision:'accepted',auto:true,reason:'需要状态协作',
    before:'FULL_PRIVATE_BODY',after:'FULL_PRIVATE_BODY',remove:'罗列函数',insert:'梳理交接',observation:{status:'behavior_changed',turn:'b',quote:'先交接状态'},evidence:[{turn:'a'}]}]});
  const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0}),b=bridge(p);
  try{
    const l=await b.ledger('os',b.snapshot().closeRevision);
    assert.deepEqual(l.evidence.map(e=>[e.kind,e.source]),[['PASS','evidence/2026-01-12-vm.md']]);
    assert.equal(l.methods[0].before,'罗列函数');
    assert.equal(l.methods[0].status,'自动修订 · 已观察到行为变化');
    assert.deepEqual(l.methods[0].turnIds,['a','b']);
    assert.ok(!JSON.stringify(l).includes('FULL_PRIVATE_BODY'));
  }finally{b.dispose();await b.ready();await p.shutdown();}
}));

test('Actor 已回答后独立 checking，忙碌不开放中止，Steward 失败仍保存完整正文',()=>withWorkspace(async workspace=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers();let whisper,actorContext;
  const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async o=>{
    actorContext=o.context;return {close(){},refreshContext(){},refreshSteward(){},steer(note){whisper=note;},
      send(_t,emit){emit('前台完整正文');return '前台完整正文';},async steward(){entered.resolve();await release.promise;throw Error('隔离右脑故障');}};
  }});
  const b=bridge(p);
  try{
    const pending=p.submit('解释机制');await entered.promise;
    const mid=b.snapshot();assert.equal(mid.checking,true);assert.equal(mid.busy,true);assert.equal(mid.canCancel,false);
    assert.ok((mid.draftReply+mid.entries.map(e=>e.text).join('')).includes('前台完整正文'));
    assert.doesNotMatch(actorContext,/hygiene.md|ordo_update/);release.resolve();await pending;
    const end=b.snapshot();assert.equal(end.checking,false);assert.equal(end.busy,false);assert.equal(end.entries.find(e=>e.role==='assistant').text,'前台完整正文');
    assert.match(end.notice,/带外校准未完成/);assert.equal(whisper,undefined);
  }finally{release.resolve();b.dispose();await p.shutdown();}
}));
