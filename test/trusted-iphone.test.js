import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { iphoneAccess } from '../src/web/trusted-iphone.js';
import { openWeb } from '../src/web/http.js';
import { createPresenter } from '../src/tui/presenter.js';
import { withWorkspace } from './workspace-fixture.js';

const host='reader.example.ts.net:43171', origin='https://'+host;
const phone={nodeId:'fixture-phone',userId:'17'}, sameUser={nodeId:'another-device',userId:'17'};
const headers={host,'x-forwarded-host':host,'x-forwarded-proto':'https','tailscale-user-login':'fixture',
  'x-forwarded-for':'100.64.0.23'};
const loop=()=>({remoteAddress:'127.0.0.1',localAddress:'127.0.0.1'});

test('只缓存回环对端是否为 Serve，同一代理连接上的每一次请求仍辨认设备和登记所有者',async()=>{
  let seen=0, registered=phone;
  const trust=iphoneAccess({registration:async()=>registered,proxy:async()=>{seen++;return true;},
    whois:async address=>address===headers['x-forwarded-for']?phone:sameUser});
  const socket=loop(), check=(changes={})=>trust({socket,headers:{...headers,...changes}},origin);
  assert.equal(await check(),'iphone:'+phone.nodeId);
  assert.equal(await check({'x-forwarded-for':'100.64.0.24'}),undefined);
  assert.equal(await check({'x-forwarded-for':'fd7a:115c:a1e0::24'}),undefined);
  registered={...phone,userId:'18'};assert.equal(await check(),undefined);
  registered=undefined;assert.equal(await check(),undefined);
  assert.equal(seen,1);
});

test('不信任客户端填写的转发头、Funnel、来源歧义/跨域或不可核实的连接',async()=>{
  const check=(changed={},proxy=async()=>true,whois=async()=>phone,socket=loop())=>
    iphoneAccess({registration:async()=>phone,proxy,whois})({socket,headers:{...headers,...changed}},origin);
  assert.equal(await check({},async()=>false),undefined);
  assert.equal(await check({},async()=>{throw Error('service unavailable');}),undefined);
  assert.equal(await check({},undefined,async()=>{throw Error('identity unknown');}),undefined);
  assert.equal(await check({'tailscale-funnel-request':'?1'}),undefined);
  assert.equal(await check({'x-forwarded-for':'100.64.0.24, 100.64.0.23'}),undefined);
  assert.equal(await check({'x-forwarded-host':'another.example'}),undefined);
  assert.equal(await check({origin:'http://localhost:43171'}),undefined);
  assert.equal(await check({'x-forwarded-proto':'http'}),undefined);
  assert.equal(await check({'tailscale-user-login':''}),undefined);
  assert.equal(await check({},undefined,undefined,{...loop(),remoteAddress:'100.64.0.23'}),undefined);
});

test('不为每个并发的新回环连接无限拉起 Windows 检查进程',async()=>{
  let handshakes=0;
  const ready=Promise.withResolvers(),checking=Promise.withResolvers();
  const access=iphoneAccess({registration:async()=>phone,proxy:async()=>{
    if(++handshakes===6) ready.resolve();return checking.promise;
  },whois:async()=>phone});
  const requests=Array.from({length:20},()=>access({headers,socket:loop()},origin));
  await ready.promise;assert.equal(handshakes,6);checking.resolve(true);
  assert.equal((await Promise.all(requests)).filter(Boolean).length,6);
});

test('新浏览器从原首页读状态无需领取 cookie，撤销登记或其它设备保留配对门禁',()=>
  withWorkspace(async workspace=>{
    let registered=phone;
    const presenter=await createPresenter(workspace,{refreshEvery:0,connect:async()=>{throw Error('unexpected model');}});
    const web=await openWeb(presenter,{workspace,port:0,origin,deviceTrust:iphoneAccess({
      proxy:async()=>true, registration:async()=>registered, whois:async ip=>ip===headers['x-forwarded-for']?phone:sameUser
    })});
    const get=(path,h=headers)=>new Promise((ok,no)=>{
      const r=request(web.url+path,{headers:h},res=>{let b='';res.on('data',d=>{b+=d;});res.on('end',()=>ok({s:res.statusCode,b,h:res.headers}));});
      r.on('error',no);r.end();
    });
    try {
      assert.equal((await get('/')).s,200);
      const state=await get('/api/state');assert.equal(state.s,200);assert.equal(JSON.parse(state.b).module,null);
      assert.equal(state.h['set-cookie'],undefined);
      assert.equal((await get('/api/state',{...headers,'x-forwarded-for':'100.64.0.24'})).s,401);
      registered=undefined;assert.equal((await get('/api/state')).s,401);
    } finally {await web.close();await presenter.shutdown();}
}));
