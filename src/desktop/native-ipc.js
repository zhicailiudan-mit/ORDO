import {ipcMain,dialog} from 'electron';
import {validate} from '../web/request-guards.js';
import {callHost} from '../web/resident-control.js';
import {cookieName} from '../web/desktop-sessions.js';
export function nativeIPC({main,status,dir,shortcuts}) {
  const channels=[];
  const specs={
    'ordo:pick-resource':['PickResource','resource'], 'ordo:pick-export':['PickModule','export'],
    'ordo:pick-import':[null,'import'],'ordo:pick-profile':['PickModule','profile'],
    'ordo:shortcut-get':[null], 'ordo:shortcut-set':['ShortcutSet'], 'ordo:phone-pair':[null]
  };
  for(const [channel,[schema,purpose]] of Object.entries(specs)) {
    channels.push(channel);
    ipcMain.handle(channel,async(event,args)=>{
      try {
        const sender=event.sender,frame=event.senderFrame;
        if(sender!==main.webContents||frame!==sender.mainFrame||![status.url+'/',status.url+'/index.html'].includes(frame.url))throw Error('FORBIDDEN: 此窗口没有原生操作权限。');
        const cookies=await sender.session.cookies.get({url:status.url,name:cookieName('desktop',Number(new URL(status.url).port))});
        const owner=cookies[0]?.value;if(!owner)throw Error('FORBIDDEN: 本机授权已失效。');
        const access=await callHost(dir,'manage',{command:'desktop-check',owner});
        if(!access.authorized || purpose&&!access.canPick)throw Error('FORBIDDEN: 本机授权或当前材料权限已失效。');
        if(schema)validate(schema,args);else if(args!==undefined)throw Error('INVALID: 此方法不接受参数。');
        if(channel==='ordo:shortcut-get')return shortcuts.info();
        if(channel==='ordo:shortcut-set')return shortcuts.set(args);
        if(channel==='ordo:phone-pair')return callHost(dir,'manage',{command:'phone',owner});
        const kind=purpose==='resource'?args.kind:purpose==='profile'?'file':'directory';
        const picked=await dialog.showOpenDialog(main,{title:purpose==='profile'?'选择专属档案':'选择本机'+(kind==='file'?'文件':'目录'),properties:[kind==='directory'?'openDirectory':'openFile'],...(purpose==='profile'?{filters:[{name:'Markdown',extensions:['md']}]}:{})});
        if(picked.canceled||!picked.filePaths.length)return null;
        const result=await callHost(dir,'manage',{command:'pick',owner,purpose,moduleId:args?.moduleId??null,path:picked.filePaths[0]});
        if(!result.pickToken)throw Error('UNAVAILABLE: 资料选择未获授权。');return result;
      }catch(error){throw Error(/^(INVALID|FORBIDDEN|UNAVAILABLE):/u.test(error.message)?error.message:'UNAVAILABLE: 原生操作未完成。');}
    });
  }
  return ()=>channels.forEach(channel=>ipcMain.removeHandler(channel));
}
