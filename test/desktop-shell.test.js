import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,mkdir,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {ensureResident,nodeExecutable} from '../src/web/resident-launcher.js';
import {callHost} from '../src/web/resident-control.js';
import {desktopShortcuts} from '../src/desktop/shortcuts.js';
import {residentPresenter} from '../src/web/resident-attach.js';
const exec=promisify(execFile);
async function stopResident(dir) {
  for(let attempt=0;attempt<30;attempt++) {
    try { await callHost(dir,'stop'); }
    catch(error) { if(['ENOENT','ECONNREFUSED','EPIPE'].includes(error.code))return; throw error; }
    await new Promise(resolve=>setTimeout(resolve,150));
  }
  throw Error('隔离 resident 尚未停止；保留其临时目录以便定位。');
}
test('快捷键冲突保留旧键、禁用及持久化，不伪报注册成功',async()=>{
  const root=await mkdtemp(join(tmpdir(),'ordo-shortcut-')),keys=new Set(),occupied='Ctrl+X';
  const native={register:key=>{if(key===occupied)return false;keys.add(key);return true;},unregister:key=>keys.delete(key)};
  try {
    const shortcut=await desktopShortcuts(native,root,()=>{});assert.equal(shortcut.info().registered,true);
    const conflict=await shortcut.set({enabled:true,accelerator:occupied});assert.equal(conflict.error,'CONFLICT');assert.equal(conflict.accelerator,'Ctrl+Shift+Space');
    assert.equal((await shortcut.set({enabled:false,accelerator:'Ctrl+Shift+Space'})).registered,false);assert.equal(keys.size,0);
    assert.equal(JSON.parse(await readFile(join(root,'desktop-settings.json'),'utf8')).enabled,false);shortcut.close();
  }finally{await rm(root,{recursive:true,force:true});}
});
test('无终端 resident 同工作区单实例、登录、正常 stop，不依赖 Herdr 或私网',{skip:process.platform!=='win32',timeout:30000},async()=>{
  const root=await mkdtemp(join(tmpdir(),'ordo-resident-test-')),dir=join(root,'control'),workspace=join(root,'workspace');
  try {
    const status=await ensureResident({dir,workspace,port:0});assert.equal(status.headless,true);assert.equal((await ensureResident({dir,workspace,port:0})).pid,status.pid);
    const grant=await callHost(dir,'desktop'),ticket=new URL(grant.url).hash.slice(1);
    const response=await fetch(status.url+'/api/desktop-login',{method:'POST',headers:{Origin:status.url,'Content-Type':'application/json'},body:JSON.stringify({ticket})});assert.equal(response.status,200);
    const cookie=response.headers.get('set-cookie').split(';')[0];
    const created=await fetch(status.url+'/api/modules',{method:'POST',headers:{cookie,Origin:status.url,'Content-Type':'application/json'},body:JSON.stringify({id:'reading',name:'阅读',recipe:'reading'})});
    assert.equal(created.status,201);
    const terminal=await residentPresenter(dir);
    try {
      await terminal.submit('/use reading');
      let view;
      for(let attempt=0;attempt<30;attempt++) {
        view=await callHost(dir,'manage',{command:'terminal-state'});
        if(view.module==='reading')break;
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      assert.equal(view.module,'reading');
      const state=await fetch(status.url+'/api/state',{headers:{cookie}});
      assert.equal((await state.json()).module,'reading');
    } finally {terminal.shutdown();}
    assert.equal((await callHost(dir)).pid,status.pid);
    assert.ok((await nodeExecutable()).endsWith('node.exe'));
  }finally{await stopResident(dir);await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});
test('Electron 原生 sandbox/preload、缩权速记、窗口关闭后 resident 保持',{skip:process.platform!=='win32'||!process.env.ORDO_TEST_DESKTOP,timeout:45000},async()=>{
  const root=await mkdtemp(join(tmpdir(),'ordo-native-test-'));await mkdir(join(root,'shell'));
  try {
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    const {stdout,stderr}=await exec(createRequire(import.meta.url)('electron'),['test/desktop-native-smoke.js',root],{env,windowsHide:true,timeout:40000});assert.match(stdout,/NATIVE_SMOKE_OK/u,stderr);
  }finally{await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:150});}
});
