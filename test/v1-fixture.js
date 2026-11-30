import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {initializeWorkspace} from '../src/web/resident-headless.js';
import {createPresenter} from '../src/tui/presenter.js';
import {openWeb} from '../src/web/http.js';
export async function fixture(run, { connect = async()=>{throw Error('离线验收不能启动模型。');} } = {}) {
  const root=await mkdtemp(join(tmpdir(),'ordo-v1-')),workspace=join(root,'workspace');
  await initializeWorkspace(workspace);
  const p=await createPresenter(workspace,{refreshEvery:0,connect}),web=await openWeb(p,{workspace,port:0});
  const ticket=new URL(web.desktopURL()).hash.slice(1);
  const login=await fetch(web.url+'/api/desktop-login',{method:'POST',headers:{origin:web.url,'Content-Type':'application/json'},body:JSON.stringify({ticket})});
  const desktop=login.headers.get('set-cookie').split(';')[0];
  const paired=await fetch(web.url+'/api/pair',{method:'POST',headers:{origin:web.url,'Content-Type':'application/json'},body:JSON.stringify({code:web.code})});
  const phone=paired.headers.get('set-cookie').split(';')[0];
  const request=async(path,method='GET',body,cookie=desktop,headers={})=>{
    const response=await fetch(web.url+path,{method,headers:{cookie,origin:web.url,'Content-Type':'application/json',...headers},...(body!==undefined?{body:JSON.stringify(body)}:{})});
    const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}
    return {status:response.status,data,headers:response.headers};
  };
  try {return await run({root,workspace,p,web,desktop,phone,request});}
  finally{await web.close();await p.shutdown();await rm(root,{recursive:true,force:true,maxRetries:5});}
}
