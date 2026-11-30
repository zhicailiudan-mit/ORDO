import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { withWorkspace } from './workspace-fixture.js';
import { restartBlocker } from '../src/web/cli.js';
import { callHost } from '../src/web/resident-control.js';
import { readShell } from '../src/web/shell.js';
import { repo, startResident, replaceResident, restartResident, openResidentDesktop, waitForLobbyRestart } from '../src/web/resident.js';

test('维护等候回复、复盘、审批、考核、草稿和手机图片，但空闲的已挂载模块可更新',() => {
  for (const key of ['busy','reviewRunning','approval','exam','examRequest','modelMenu','unsettledSession'])
    assert.ok(restartBlocker({[key]:true},false,false));
  assert.ok(restartBlocker({},true,false)); assert.ok(restartBlocker({},false,true));
  assert.equal(restartBlocker({module:'os'},false,false),'');
});

const exec = promisify(execFile);
test('当前宿主固定自己启动时的页面与脚本，新宿主才切换，不读取私有文件',()=>withWorkspace(async workspace=>{
  const dir=join(workspace,'shell'), root=pathToFileURL(dir+sep);
  await mkdir(join(dir,'ui'),{recursive:true});
  await writeFile(join(dir,'index.html'),'页面一');
  await writeFile(join(dir,'ui','app.js'),'脚本一');
  await writeFile(join(dir,'private.md'),'不应出现在静态资源中');
  const first=await readShell(root);
  await writeFile(join(dir,'index.html'),'页面二');
  await writeFile(join(dir,'ui','app.js'),'脚本二');
  assert.equal(String(first('index.html')),'页面一'); assert.equal(String(first('ui/app.js')),'脚本一');
  assert.equal(first('private.md'),undefined); assert.equal(first('../private.md'),undefined);
  assert.equal(String((await readShell(root))('index.html')),'页面二');
}));

test('静态缓存自动递归清单与 SemVer 内容哈希：子目录、模板、顶层内容变化均换缓存',()=>withWorkspace(async workspace=>{
  const dir=join(workspace,'shell');await mkdir(join(dir,'styles'),{recursive:true});
  const template=await readFile(new URL('../src/web/public/sw.js',import.meta.url),'utf8');
  for(const [path,text] of Object.entries({'index.html':'入口','styles/test.css':'body {}','extra.css':'p {}','sw.js':template,'desktop-login.js':'登录'}))
    await writeFile(join(dir,path),text);
  const sw=async()=>String((await readShell(dir))('sw.js'));
  const cache=text=>/const SHELL_CACHE = "([^"]+)";/u.exec(text)[1];
  const first=await sw();assert.match(cache(first),/^ordo-shell-\d+\.\d+\.\d+-[a-f0-9]{8}$/u);
  const assets=JSON.parse(/const SHELL_ASSETS = new Set\((\[[^;]+\])\);/u.exec(first)[1]);
  assert.deepEqual(assets,['/','/extra.css','/index.html','/styles/test.css']);
  assert.equal(cache(await sw()),cache(first),'相同输入稳定');
  let previous=cache(first);
  for(const file of ['styles/test.css','extra.css','sw.js','desktop-login.js']) {
    await writeFile(join(dir,file),(await readFile(join(dir,file),'utf8'))+'\n/* changed */');
    const next=cache(await sw());assert.notEqual(next,previous,file+' 参与摘要');previous=next;
  }
}));
async function until(test) {
  for (let i=0;i<80;i++) { try { const result = await test(); if (result) return result; } catch {} await delay(140); }
  throw Error('未等到预期的宿主状态。');
}
// Opt-in: this uses the installed Herdr Core, in a private test terminal and temporary workspace.
test('Windows Herdr：分离后保留桌面草稿，排队重启、完整替换与重新附连', {
  skip: process.platform !== 'win32' || !process.env.ORDO_TEST_HERDR,timeout:60000,
}, () => withWorkspace(async workspace => {
  const dir = join(workspace,'runtime'), hc = 'hc.exe', name = 'ordo-check-'+process.pid;
  await mkdir(dir);
  await writeFile(join(dir,'config.json'),JSON.stringify({repo,hc,name,workspace,port:0}));
  let address,viewer;
  try {
    const first = await startResident(dir,'os');
    address = first.address;
    assert.equal(first.module,'os');
    assert.equal((await fetch(first.url+'/api/state')).status,401);
    assert.equal((await startResident(dir)).pid,first.pid);
    let entry;
    assert.equal(await openResidentDesktop('ops',dir,url=>{entry=new URL(url);}),true);
    assert.equal(entry.origin,first.url); assert.equal(entry.pathname,'/desktop');
    const localAuth=await fetch(first.url+'/api/desktop-login',{method:'POST',headers:{origin:first.url,'content-type':'application/json'},
      body:JSON.stringify({ticket:entry.hash.slice(1)})});
    assert.equal(localAuth.status,200);
    const desktopCookie=localAuth.headers.get('set-cookie').split(';')[0];
    assert.equal((await callHost(dir)).module,'os','opening another viewer must not replace the current module');
    const keys = (...keys) => exec(hc,['keys',address,...keys]);
    viewer = name+'-view';
    await exec(hc,['run','--bg','--rm','--no-parent','--name',viewer,'--',hc,'attach',address]);
    await until(async()=>(await exec(hc,['read',viewer])).stdout.includes('ORDO'));
    await exec(hc,['send','--force',address,'/phone']);
    const code = await until(async()=>/配对码：\s*(\d{8})/u.exec((await exec(hc,['read',address])).stdout)?.[1]);
    const post=(path,body,cookie='')=>fetch(first.url+path,{method:'POST',headers:{origin:first.url,cookie,'content-type':'application/json'},body:JSON.stringify(body)});
    const paired=await post('/api/pair',{code});
    assert.equal(paired.status,200);
    const cookie=paired.headers.get('set-cookie').split(';')[0];
    const viewed=await (await fetch(first.url+'/api/state',{headers:{cookie}})).json();
    assert.equal(viewed.module,'os');
    assert.equal((await post('/api/action',{id:'close',action:'close',module:'os',closeRevision:viewed.closeRevision},cookie)).status,202);
    await until(async()=>(await callHost(dir)).module===null);
    assert.equal((await post('/api/action',{id:'use',action:'use',module:'os'},cookie)).status,202);
    await until(async()=>(await callHost(dir)).module==='os');
    await exec(hc,['kill',viewer]).catch(e=>{if (!e.stderr.includes('"kind":"not_found"')) throw e;}); viewer = undefined;
    assert.equal((await callHost(dir)).pid,first.pid);
    await keys('x');
    await until(async()=>(await callHost(dir)).blocked.includes('草稿'));
    const {address:pipe} = JSON.parse(await readFile(join(dir,'endpoint'),'utf8'));
    const leak = await new Promise((ok,fail) => {
      const s = createConnection(pipe,()=>s.write('0'.repeat(64)+' stop\n'));
      let data=''; s.on('data',p=>data+=p); s.on('error',fail); s.on('close',()=>ok(data));
    });
    assert.equal(leak,''); assert.equal((await callHost(dir)).queued,false);
    assert.equal((await restartResident(dir)).queued,true);
    assert.equal((await callHost(dir)).pid,first.pid);
    await keys('backspace');
    const next = await until(async()=>{ const s=await callHost(dir);return s.pid!==first.pid && s; });
    assert.equal(next.module,'os'); assert.equal((await startResident(dir)).address,address);
    assert.equal((await fetch(next.url+'/api/state',{headers:{cookie:desktopCookie}})).status,200);
    assert.equal((await fetch(next.url+'/api/state')).status,401);
    await keys('ctrl+c');
    assert.equal((await callHost(dir)).pid,next.pid);
    const replaced = await replaceResident(dir);
    assert.equal(replaced.module,'os'); assert.notEqual(replaced.pid,next.pid); assert.notEqual(replaced.address,address);
    address = replaced.address;
    assert.equal((await fetch(replaced.url)).status,200);
    assert.equal((await fetch(replaced.url+'/api/state',{headers:{cookie:desktopCookie}})).status,200);
    assert.equal(await waitForLobbyRestart(first.pid,dir),undefined,'保留其他或更新的宿主');
    const planned=waitForLobbyRestart(replaced.pid,dir);
    await delay(300);
    assert.equal((await callHost(dir)).queued,false,'有活跃模块时不发重启命令');
    await exec(hc,['send','--force',address,'/list']);
    const upgraded=await planned;
    assert.notEqual(upgraded.pid,replaced.pid); assert.equal(upgraded.module,null);
  } finally {
    if (viewer) await exec(hc,['kill',viewer]).catch(()=>{});
    try { await callHost(dir,'stop'); } catch {}
    await until(async()=>!JSON.parse((await exec(hc,['ls','--json','--label','ordo.resident='+name])).stdout).terminals.length);
  }
},'ordo-resident-'));
