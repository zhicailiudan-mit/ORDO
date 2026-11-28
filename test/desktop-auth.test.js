import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { withWorkspace } from './workspace-fixture.js';
import { createPresenter } from '../src/tui/presenter.js';
import { openWeb } from '../src/web/http.js';
import { desktopAge, desktopSessions } from '../src/web/desktop-sessions.js';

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
  let web, presenter;
  async function start(options={desktopAuthDir:directory}) {
    presenter=await createPresenter(workspace,{refreshEvery:0,connect:async()=>{throw Error('不应调用模型');}});
    web=await openWeb(presenter,{workspace,port:0,origin,deviceTrust:async()=>undefined,...options});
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
    assert.equal(response.status,200); assert.match(cookie,/^ordo_desktop=/u);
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
