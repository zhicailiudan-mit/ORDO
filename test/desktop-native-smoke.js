import {app,dialog,globalShortcut} from 'electron';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {ensureResident} from '../src/web/resident-launcher.js';
import {callHost} from '../src/web/resident-control.js';
import {createWindow,connectWindow} from '../src/desktop/windows.js';
import {nativeIPC} from '../src/desktop/native-ipc.js';
import {desktopShortcuts} from '../src/desktop/shortcuts.js';
import {availableDesktopUpdate,checkDesktopUpdate} from '../src/desktop/update.js';
import {ORDO_VERSION} from '../src/core/version.js';
const root=process.argv[2],dir=join(root,'control'),workspace=join(root,'workspace');
app.setPath('userData',join(root,'shell'));
app.on('window-all-closed',()=>{});
function backgroundWindow(kind) {
  const win=createWindow(kind);
  win.show=()=>win.showInactive();
  win.focus=()=>{};
  return win;
}
app.whenReady().then(async()=>{
  let main,capture,off,shortcuts,phase='startup';
  try {
    const status=await ensureResident({dir,workspace,port:0});
    main=backgroundWindow('main');
    const colors=[];
    const setOverlay=main.setTitleBarOverlay.bind(main);
    main.setTitleBarOverlay=opts=>{setOverlay(opts);colors.push(opts);};
    shortcuts=await desktopShortcuts(globalShortcut,app.getPath('userData'),()=>{});
    off=nativeIPC({main,status,dir,shortcuts});
    await connectWindow(main,status,dir,'main');
    assert.equal(await main.webContents.executeJavaScript('window.ordoDesktop.apiVersion'),1);
    assert.equal(await main.webContents.executeJavaScript('window.ordoDesktop.windowKind'),'main');
    assert.equal(await main.webContents.executeJavaScript('typeof window.ordoDesktop.invoke'),'undefined');
    const head=await fetch(status.url+'/',{method:'HEAD'});
    assert.equal(head.status,200);
    const build=head.headers.get('x-ordo-shell');
    const docBuild='document.querySelector(\'meta[name="ordo-build"]\').content';
    assert.equal(await main.webContents.executeJavaScript(docBuild),build);
    assert.equal(await availableDesktopUpdate(main,status.url),null);
    await main.webContents.executeJavaScript(`document.querySelector('meta[name="ordo-build"]').content = 'ordo-shell-0.0.0-00000000'`);
    let offers=0, relaunches=0, accept=false;
    const wake=checkDesktopUpdate({
      check:()=>availableDesktopUpdate(main,status.url),
      confirm:next=>{assert.deepEqual(next,{version:ORDO_VERSION,build});offers++;return accept;},
      relaunch:()=>relaunches++,
    });
    await Promise.all([wake(),wake()]);
    assert.equal(offers,1);
    assert.equal(relaunches,0);
    assert.equal(await main.webContents.executeJavaScript(docBuild),'ordo-shell-0.0.0-00000000');
    accept=true;await wake();
    assert.equal(relaunches,1);
    assert.equal((await callHost(dir)).pid,status.pid,'桌面更新不停止宿主');
    const expectColors=async(color,symbolColor)=>{
      for(let i=0;i<40 && colors.at(-1)?.color!==color;i++)await delay(50);
      assert.deepEqual(colors.at(-1),{color,symbolColor});
    };
    await expectColors('#222425','#f3f5f5');
    await main.webContents.executeJavaScript('document.querySelector("#theme-btn").click()');
    await expectColors('#f1f2f2','#191c1d');
    colors.length=0;
    await main.loadURL(status.url+'/');
    await expectColors('#f1f2f2','#191c1d');
    await main.webContents.executeJavaScript('document.querySelector("#theme-btn").click()');
    await expectColors('#222425','#f3f5f5');
    assert.equal(await main.webContents.executeJavaScript('window.ordoDesktop.setTitleBarColors({color:"red",symbolColor:"#ffffff"}).then(()=>false,e=>e.message.startsWith("INVALID:"))'),true);
    const shortcut=await main.webContents.executeJavaScript('window.ordoDesktop.getShortcutInfo()');assert.equal(typeof shortcut.registered,'boolean');
    const created=await main.webContents.session.fetch(status.url+'/api/modules',{method:'POST',headers:{Origin:status.url,'Content-Type':'application/json'},body:JSON.stringify({id:'reading',name:'Native reading',recipe:'reading'})});assert.equal(created.status,201);
    capture=backgroundWindow('capture');await connectWindow(capture,status,dir,'capture');
    assert.equal(await capture.webContents.executeJavaScript('typeof window.ordoDesktop.setTitleBarColors'),'undefined');
    const forbidden=await capture.webContents.executeJavaScript('window.ordoDesktop.getShortcutInfo().then(()=>false,e=>e.message.startsWith("FORBIDDEN:"))');assert.equal(forbidden,true);
    const reader=await capture.webContents.session.fetch(status.url+'/api/state');assert.equal(reader.status,403);
    for(let i=0;i<30;i++){if(await capture.webContents.executeJavaScript('document.querySelector("#module").options.length===1'))break;await delay(50);}
    await capture.webContents.executeJavaScript('document.querySelector("#text").value="Native offline note";document.querySelector("#save").click()');
    for(let i=0;i<30&&!capture.isDestroyed()&&capture.isVisible();i++)await delay(50);
    assert.equal(capture.isDestroyed()||!capture.isVisible(),true);
    const notes=await main.webContents.session.fetch(status.url+'/api/modules/reading/notes');assert.equal((await notes.json()).items[0].judgment,'Native offline note');
    phase='project-setup';
    const project=join(root,'external-project');
    await mkdir(project);
    await writeFile(join(project,'README.md'),'External project, unchanged.\n');
    let picks=0;
    dialog.showOpenDialog=async()=>++picks===1?{canceled:true,filePaths:[]}:{canceled:false,filePaths:[project]};
    await main.webContents.executeJavaScript(`
      {
      document.querySelector('[data-nav-action="new-module"]').click();
      document.querySelector('[data-setup-mode="project"]').click();
      const name=document.querySelector('#setup-name'),id=document.querySelector('#setup-id');
      name.value='Existing project';name.dispatchEvent(new Event('input'));id.value='existing-project';id.dispatchEvent(new Event('input'));
      document.querySelector('[data-modal-action="create-module"]').click();
      }
    `);
    let retryReady=false;
    for(let i=0;i<80;i++){
      retryReady=await main.webContents.executeJavaScript('document.querySelector(".setup-footer .btn-brass")?.textContent==="选择项目目录…"&&!document.querySelector(".setup-footer .btn-brass").disabled');
      if(retryReady)break;await delay(50);
    }
    assert.equal(retryReady,true,'取消目录选择后保留已建模块并提供重试');
    await main.webContents.executeJavaScript('document.querySelector(".setup-footer .btn-brass").click()');
    let connected=false;
    for(let i=0;i<80;i++){
      connected=await main.webContents.executeJavaScript('document.querySelector(".reader-resource-select")?.selectedOptions[0]?.textContent.includes("external-project")||false');
      if(connected)break;await delay(50);
    }
    assert.equal(connected,true,'接入项目完成后直接进入阅读，不要求手改配置：' + await main.webContents.executeJavaScript('document.querySelector("#modal-body").innerText'));
    assert.equal(await readFile(join(project,'README.md'),'utf8'),'External project, unchanged.\n');
    phase='package-setup';
    const bundle=join(root,'module-package'), checkpoint='STATUS: Imported checkpoint\n';
    await mkdir(join(bundle,'module'),{recursive:true});
    await writeFile(join(bundle,'module','state.md'),checkpoint);
    await writeFile(join(bundle,'ordo-export.json'),JSON.stringify({
      format:'ordo-module',formatVersion:1,createdAt:new Date().toISOString(),
      module:{id:'origin',name:'Original',recipe:'study'},
      files:[{path:'module/state.md',bytes:Buffer.byteLength(checkpoint)}],resources:[],omitted:[],
    }));
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[bundle]});
    await main.webContents.executeJavaScript(`
      {
      document.querySelector('[data-nav-action="new-module"]').click();
      document.querySelector('[data-setup-mode="package"]').click();
      const name=document.querySelector('#setup-name'),id=document.querySelector('#setup-id');
      name.value='Imported module';name.dispatchEvent(new Event('input'));id.value='imported-module';id.dispatchEvent(new Event('input'));
      document.querySelector('[data-modal-action="pick-import"]').click();
      }
    `);
    let previewed=false;
    for(let i=0;i<80;i++){
      previewed=await main.webContents.executeJavaScript('document.querySelector(".setup-import-preview")?.textContent.includes("1 个文件")||false');
      if(previewed)break;await delay(50);
    }
    assert.equal(previewed,true,'模块包必须在统一入口预览后确认：' + await main.webContents.executeJavaScript('document.querySelector("#modal-body").innerText'));
    await main.webContents.executeJavaScript('document.querySelector(\'[data-modal-action="commit-import"]\').click()');
    let imported=false;
    for(let i=0;i<80;i++){
      imported=await main.webContents.executeJavaScript('document.querySelector(".module-overview h1")?.textContent==="Imported module"');
      if(imported)break;await delay(50);
    }
    assert.equal(imported,true);
    assert.match(await readFile(join(workspace,'modules/imported-module/module.yaml'),'utf8'),/evolvePaused: true/u);
    main.close();assert.equal(main.isVisible(),false);assert.equal((await ensureResident({dir,workspace,port:0})).pid,status.pid);
    console.log('NATIVE_SMOKE_OK');
  }catch(error){console.error(phase,error);process.exitCode=1;}
  finally {
    off?.();shortcuts?.close();if(main&&!main.isDestroyed()){main.allowQuit=true;main.destroy();}if(capture&&!capture.isDestroyed()){capture.allowQuit=true;capture.destroy();}
    try{await callHost(dir,'stop');await delay(400);}catch{}
    app.exit(process.exitCode??0);
  }
});
