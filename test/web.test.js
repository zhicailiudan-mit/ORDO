import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { appendFile, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withWorkspace } from './workspace-fixture.js';
import { createPresenter } from '../src/tui/presenter.js';
import { openWeb } from '../src/web/http.js';
import { createJournal } from '../src/core/session-log.js';
import { bridge } from '../src/web/bridge.js';
import { readEvolution, commitEvolution } from '../src/core/evolution-store.js';

async function pendingSkill(dir) {
  const book=await readEvolution(dir);
  await commitEvolution(dir,book,{...book,pending:{id:'pending-new', file:'skills/follow.md',before:null,after:'方法', insert:'方法',remove:'',
    reason:'需要独立方法',expected:'下次按方法操作',evidence:[{role:'user',quote:'可否新增',turn:'fixture'}]}});
}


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
