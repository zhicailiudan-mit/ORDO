import {app,globalShortcut} from 'electron';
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
  let main,capture,off,shortcuts;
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
    main.close();assert.equal(main.isVisible(),false);assert.equal((await ensureResident({dir,workspace,port:0})).pid,status.pid);
    console.log('NATIVE_SMOKE_OK');
  }catch(error){console.error(error);process.exitCode=1;}
  finally {
    off?.();shortcuts?.close();if(main&&!main.isDestroyed()){main.allowQuit=true;main.destroy();}if(capture&&!capture.isDestroyed()){capture.allowQuit=true;capture.destroy();}
    try{await callHost(dir,'stop');await delay(400);}catch{}
    app.exit(process.exitCode??0);
  }
});
