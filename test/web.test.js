import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withWorkspace } from './workspace-fixture.js';
import { createPresenter } from '../src/tui/presenter.js';
import { openWeb } from '../src/web/http.js';
import { createJournal } from '../src/core/session-log.js';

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
    const send={id:'phone-turn',action:'send',module:'os',text:'请看这张图',...(await uploaded.json())};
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
    await w.desktop.submit('/evolve on');
    const preview=(await state()).approval;
    assert.match(preview.text,/费用/u);
    assert.equal((await post('/api/action',{id:'wrong-approval',action:'approve',approvalKey:'old'})).status,409);
    assert.equal((await post('/api/action',{id:'decline',action:'reject',approvalKey:preview.key})).status,202);
    for(let i=0;i<100 && p.snapshot().busy;i++) await delay(20);
    assert.equal((await state()).approval,null);
  } finally { release.resolve(); await p.shutdown(); await w.close(); }
}));
