import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { withWorkspace } from './workspace-fixture.js';
import { createPresenter } from '../src/tui/presenter.js';
import { openWeb } from '../src/web/http.js';
import { cookieName, desktopAge, desktopCookie, desktopSessions, phoneCookie } from '../src/web/desktop-sessions.js';

test('Ctrl K 命令贯通大厅与模块；仅本机桌面能 /open，手机拒绝后仍能普通对话',()=>withWorkspace(async workspace=>{
  const opened=[],sent=[];
  const p=await createPresenter(workspace,{refreshEvery:0,open:async target=>opened.push(target),connect:async()=>({
    close(){},refreshContext(){},async send(text){sent.push(text);return '正常回复';},
  })});
  const w=await openWeb(p,{workspace,port:0,deviceTrust:async()=>undefined});
  const post=(path,input,cookie='')=>fetch(w.url+path,{method:'POST',headers:{origin:w.url,'content-type':'application/json',cookie},body:JSON.stringify(input)});
  let seq=0;
  const action=async(cookie,text)=>{
    const s=await (await fetch(w.url+'/api/state',{headers:{cookie}})).json();
    const response=await post('/api/action',{action:'send',text,module:s.module,closeRevision:s.closeRevision,id:'cmd-'+(++seq),localDesktop:true},cookie);
    for(let i=0;i<100 && p.snapshot().busy;i++)await delay(5);
    return response.status;
  };
  try {
    const desktop=(await post('/api/desktop-login',{ticket:new URL(w.desktopURL()).hash.slice(1)})).headers.get('set-cookie').split(';')[0];
    const phone=(await post('/api/pair',{code:w.code})).headers.get('set-cookie').split(';')[0];
    assert.equal(await action(desktop,'/open focus'),202);assert.equal(opened.length,1);
    assert.equal(await action(desktop,'/incident list'),202);
    assert.equal(await action(desktop,'/incident add 命令入口故障'),202);
    assert.match(await readFile(join(workspace,'global/incidents.json'),'utf8'),/命令入口故障/u);
    assert.equal(await action(desktop,'/quote add --global 大厅语录 | 出处'),202);
    assert.match(await readFile(join(workspace,'global/quotes.md'),'utf8'),/大厅语录/u);
    assert.equal(await action(phone,'/open hygiene'),403);assert.equal(opened.length,1);
    assert.equal(await action(phone,'/incident list'),202);
    await p.submit('/use os');
    assert.equal(await action(desktop,'/open state'),202);assert.equal(opened.length,2);
    assert.equal(await action(desktop,'/quote add 模块语录'),202);
    assert.equal(await action(phone,'/open state'),403);assert.equal(opened.length,2);
    assert.equal(await action(phone,'手机普通提问'),202);assert.deepEqual(sent,['手机普通提问']);
  } finally {await w.close();await p.shutdown();}
}));

test('限期桌面凭据：重载、轮换、到期拒绝，磁盘只留凭据摘要',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'resident');
  let time=1700000000000;
  const store=()=>desktopSessions(directory,{now:()=>time});
  const first=await store().issue();
  assert.equal(await store().has(first),true);
  const second=await store().issue(first);
  assert.notEqual(second,first);
  assert.equal(await store().has(first),false);
  assert.equal(await store().has(second),true);
  const disk=await readFile(join(directory,'desktop-sessions.json'),'utf8');
  assert.ok(!disk.includes(first) && !disk.includes(second));
  time+=desktopAge*1000-1;
  assert.equal(await store().has(second),true);
  time++;
  assert.equal(await store().has(second),false,'到期边界由宿主校验，而非依赖浏览器删除 Cookie');
  assert.equal(await store().has('unknown'),false);
  const [a,b]=await Promise.all([store().issue(),store().issue()]);
  assert.equal(await store().has(a),true); assert.equal(await store().has(b),true);
  assert.deepEqual(await readdir(directory),['desktop-sessions.json']);
}));

test('常驻宿主重开保留已授权桌面浏览器，不恢复一次性入口或备用配对',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'resident'), origin='https://fixture.test:43171';
  let web, presenter, port=0;
  async function start(options={desktopAuthDir:directory}) {
    presenter=await createPresenter(workspace,{refreshEvery:0,connect:async()=>{throw Error('不应调用模型');}});
    web=await openWeb(presenter,{workspace,port,origin,deviceTrust:async()=>undefined,...options});
    port=Number(new URL(web.url).port);
  }
  async function stop() { await web?.close(); await presenter?.shutdown(); }
  const state=(cookie='',headers={})=>new Promise((resolve,reject)=>{
    const req=request(web.url+'/api/state',{headers:{cookie,...headers}},res=>{
      res.resume(); res.on('end',()=>resolve({status:res.statusCode}));
    });
    req.on('error',reject); req.end();
  });
  const post=(path,data,headers={})=>fetch(web.url+path,{method:'POST',
    headers:{origin:web.url,'content-type':'application/json',...headers},body:JSON.stringify(data)});
  const login=(cookie='')=>post('/api/desktop-login',{ticket:new URL(web.desktopURL()).hash.slice(1)},{cookie});
  try {
    await start();
    assert.equal((await state()).status,401);
    const response=await login(), cookie=response.headers.get('set-cookie').split(';')[0];
    assert.equal(response.status,200); assert.ok(cookie.startsWith('ordo_desktop_'+port+'='));
    assert.match(response.headers.get('set-cookie'),/HttpOnly; SameSite=Strict; Max-Age=2592000/u);
    const otherCookie=(await login()).headers.get('set-cookie').split(';')[0];
    const paired=(await post('/api/pair',{code:web.code})).headers.get('set-cookie').split(';')[0];
    const unusedTicket=new URL(web.desktopURL()).hash.slice(1);
    assert.equal((await state(cookie)).status,200);
    await stop(); await start();
    assert.equal((await state(cookie)).status,200,'同一当前用户登记跨宿主重开');
    assert.equal((await state()).status,401,'未通过启动器授权的浏览器仍未授权');
    assert.equal((await state(paired)).status,401,'旧备用配对 Cookie 不升级为桌面凭据');
    assert.equal((await post('/api/desktop-login',{ticket:unusedTicket})).status,401,'入口票据没有持久化');
    assert.equal((await state(cookie,{host:new URL(origin).host,origin})).status,401);
    assert.equal((await state(cookie,{origin})).status,401);
    for (const key of ['forwarded','x-forwarded-for','x-forwarded-host','x-forwarded-proto'])
      assert.equal((await state(cookie,{[key]:'fixture'})).status,401);
    assert.equal((await state(cookie,{host:'unknown.example'})).status,403);
    assert.equal((await state(cookie,{origin:'https://unknown.example'})).status,403);
    const rotated=(await login(cookie)).headers.get('set-cookie').split(';')[0];
    assert.notEqual(rotated,cookie); assert.equal((await state(cookie)).status,401);
    assert.equal((await state(rotated)).status,200); assert.equal((await state(otherCookie)).status,200);
    await stop(); await start({desktopAuthDir:join(workspace,'another-resident')});
    assert.equal((await state(rotated)).status,401,'不同登记不分享桌面授权');
    await stop(); await start({});
    assert.equal((await state(rotated)).status,401,'独立临时宿主不读取当前用户登记');
    const temporary=(await login()).headers.get('set-cookie').split(';')[0];
    assert.equal((await state(temporary)).status,200);
    await stop(); await start({});
    assert.equal((await state(temporary)).status,401,'独立临时宿主的桌面授权只存在进程内');
  } finally { await stop(); }
}));

test('同主机默认与随机端口 Cookie 共存，只读取实际监听端口且不签发常驻 Cookie',()=>withWorkspace(async workspace=>{
  const presenter=await createPresenter(workspace,{refreshEvery:0});
  const web=await openWeb(presenter,{workspace,port:0,deviceTrust:async()=>undefined});
  try {
    const port=Number(new URL(web.url).port), a='a'.repeat(64),b='b'.repeat(64);
    for(const kind of ['desktop','phone']) {
      assert.equal(cookieName(kind,43171),'ordo_'+kind);
      assert.equal(cookieName(kind,port),'ordo_'+kind+'_'+port);
      const parse=kind==='desktop'?desktopCookie:phoneCookie;
      const req={headers:{cookie:`ordo_${kind}=${a}; ordo_${kind}_${port}=${b}`}};
      assert.equal(parse(req,43171),a);assert.equal(parse(req,port),b);
      assert.equal(parse({headers:{cookie:`ordo_${kind}=${a}`}},port),undefined);
      assert.equal(parse({headers:{cookie:`ordo_${kind}_${port}=${b}`}},43171),undefined);
    }
    const post=(path,data,cookie='')=>fetch(web.url+path,{method:'POST',headers:{origin:web.url,cookie,
      'content-type':'application/json'},body:JSON.stringify(data)});
    const login=await post('/api/desktop-login',{ticket:new URL(web.desktopURL()).hash.slice(1)},'ordo_desktop='+a);
    const desktop=login.headers.get('set-cookie').split(';')[0];
    assert.ok(desktop.startsWith('ordo_desktop_'+port+'='));assert.doesNotMatch(desktop,/^ordo_desktop=/u);
    const phone=(await post('/api/pair',{code:web.code})).headers.get('set-cookie').split(';')[0];
    assert.ok(phone.startsWith('ordo_phone_'+port+'='));assert.doesNotMatch(phone,/^ordo_phone=/u);
    for(const own of [desktop,phone]) {
      const mixed='ordo_desktop='+a+'; ordo_phone='+a+'; '+own;
      assert.equal((await fetch(web.url+'/api/state',{headers:{cookie:mixed}})).status,200);
      const legacy=own.replace('_'+port+'=','=');
      assert.equal((await fetch(web.url+'/api/state',{headers:{cookie:legacy}})).status,401,'有效 token 也不能借默认端口名认证');
    }
  } finally {await web.close();await presenter.shutdown();}
}));
