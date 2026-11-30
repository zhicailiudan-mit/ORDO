const {contextBridge,ipcRenderer}=require('electron');
const kind=process.argv.includes('--ordo-window-kind=capture')?'capture':'main';
if(kind==='main'&&process.platform==='win32')window.addEventListener('DOMContentLoaded',()=>document.documentElement.setAttribute('data-native-overlay',''));
const call=(channel,args)=>ipcRenderer.invoke(channel,args).catch(error=>{
  const message=/\b(INVALID|FORBIDDEN|UNAVAILABLE): ([^\n]+)/u.exec(error.message);
  throw new Error(message?message[1]+': '+message[2]:'UNAVAILABLE: 原生操作未完成。');
});
contextBridge.exposeInMainWorld('ordoDesktop',Object.freeze({
  apiVersion:1,windowPlatform:process.platform,windowKind:kind,titleBarOverlay:kind==='main'&&process.platform==='win32',
  ...(kind==='main'&&process.platform==='win32'?{setTitleBarColors:colors=>call('ordo:titlebar-colors',colors)}:{}),
  pickResource:args=>call('ordo:pick-resource',args),
  pickExportDirectory:args=>call('ordo:pick-export',args),
  pickImportDirectory:()=>call('ordo:pick-import'),
  pickProfileFile:args=>call('ordo:pick-profile',args),
  getShortcutInfo:()=>call('ordo:shortcut-get'),
  setShortcut:args=>call('ordo:shortcut-set',args),
  getPhonePairing:()=>call('ordo:phone-pair')
}));
