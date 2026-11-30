import {BrowserWindow} from 'electron';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {callHost} from '../web/resident-control.js';
export function createWindow(kind,onHidden) {
  const win=new BrowserWindow({width:kind==='main'?1440:520,height:kind==='main'?960:360,minWidth:kind==='main'?840:360,
    show:false,backgroundColor:'#222425',title:kind==='main'?'ORDO':'快速记录',
    ...(kind==='main'&&process.platform==='win32'?{titleBarStyle:'hidden',titleBarOverlay:{height:40,color:'#222425',symbolColor:'#f3f5f5'}}:{}),
    webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,webviewTag:false,
      preload:fileURLToPath(new URL('./preload.cjs',import.meta.url)),partition:kind==='main'?'persist:ordo-desktop':'ordo-capture-'+randomUUID(),additionalArguments:['--ordo-window-kind='+kind]}});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.session.setPermissionRequestHandler((_web,_permission,callback)=>callback(false));
  win.webContents.on('will-attach-webview',e=>e.preventDefault());
  const allowNavigation=url=>[win.ordoOrigin+'/',win.ordoOrigin+'/index.html',win.ordoOrigin+'/capture'].includes(url);
  for(const event of ['will-navigate','will-redirect'])win.webContents.on(event,(e,url)=>{if(!allowNavigation(url))e.preventDefault();});
  win.on('close',event=>{if(!win.allowQuit){event.preventDefault();win.hide();onHidden?.();}});
  return win;
}
export function showWindow(win){if(win.isMinimized())win.restore();win.show();win.focus();}
export async function connectWindow(win,status,dir,kind) {
  const ses=win.webContents.session,origin=status.url;
  const grant=kind==='capture'?await callHost(dir,'manage',{command:'capture'}):await callHost(dir,'desktop');
  const ticket=new URL(grant.url).hash.slice(1);
  const result=await ses.fetch(origin+'/api/desktop-login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({ticket})});
  if(!result.ok)throw Error('UNAVAILABLE: 本机桌面授权未完成。');
  win.ordoOrigin=origin;
  await win.loadURL(origin+(kind==='capture'?'/capture':'/'));showWindow(win);
}
