// Opt-in Windows integration. Opens and removes only a previously unused private
// Serve port, with fixture data and a presenter that cannot call a model.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { get as plain } from 'node:http';
import { get as secure } from 'node:https';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { iphoneAccess } from '../src/web/trusted-iphone.js';
import { openWeb } from '../src/web/http.js';
import { createPresenter } from '../src/tui/presenter.js';
import { withWorkspace } from './workspace-fixture.js';

const exec=promisify(execFile), exe=join(process.env.ProgramFiles,'Tailscale','tailscale.exe');
const ts=async (...args)=>(await exec(exe,args,{timeout:12_000,windowsHide:true,maxBuffer:4*1024*1024})).stdout;
const serve=async()=>JSON.parse(await ts('serve','status','--json'));
const state=JSON.parse(await ts('status','--json'));
assert.equal(state.BackendState,'Running');
const configured=await serve();
const port=Array.from({length:10},()=>randomInt(45000,60000)).find(n=>!configured.TCP?.[n] &&
  !Object.keys(configured.Web??{}).some(k=>k.endsWith(':'+n)));
assert.ok(port);
const host=state.Self.DNSName.replace(/\.$/u,'')+':'+port, origin='https://'+host;
const read=(url,headers={})=>new Promise((ok,no)=>{
  const get=url.startsWith('https:')?secure:plain;
  const req=get(url,{headers,timeout:15_000},res=>{res.resume();res.once('end',()=>ok(res.statusCode));});
  req.once('timeout',()=>req.destroy(Error('fixture timed out')));req.once('error',no);
});

await withWorkspace(async workspace=>{
  const p=await createPresenter(workspace,{refreshEvery:0,connect:async()=>{throw Error('model disabled');}});
  const fixture=iphoneAccess({registration:async()=>({nodeId:state.Self.ID,userId:String(state.Self.UserID)})});
  let authorize=fixture;
  const web=await openWeb(p,{workspace,port:0,origin,deviceTrust:(...args)=>authorize(...args)});
  let installed=false;
  try {
    await ts('serve','--bg','--https='+port,web.url);installed=true;
    const live=await serve();
    assert.equal(live.Web[host].Handlers['/'].Proxy,web.url);
    assert.ok(!live.AllowFunnel?.[host]);
    assert.equal(await read(origin+'/'),200);
    // Self is allowed only in this isolated fixture. Serve must supply the
    // actual source rather than trust the client's example forwarding headers.
    const shared={'x-forwarded-for':'192.0.2.7','tailscale-user-login':'fixture','x-forwarded-host':host,'x-forwarded-proto':'https'};
    assert.equal(await read(origin+'/api/state',shared),200,'private TLS → genuine Serve → OS peer → real WhoIs');
    assert.equal(await read(web.url+'/api/state',{...shared,host,'x-forwarded-for':state.Self.TailscaleIPs[0]}),401,
      'same user connecting directly to the backend is not Serve');
    authorize=iphoneAccess();
    assert.equal(await read(origin+'/api/state'),401,'this PC is not the registered iPhone');
    console.log('真实私网 HTTPS、反代来源重写、Windows 套接字所有者、设备区分均已验证。');
  } finally {
    try {
      if(installed){
        const current=await serve();
        if(current.Web?.[host]?.Handlers?.['/']?.Proxy===web.url){
          await ts('serve','--https='+port,'off');
          const after=await serve();assert.ok(!after.TCP?.[port] && !after.Web?.[host]);
        }
      }
    } finally {await web.close();await p.shutdown();}
  }
},'ordo-trusted-device-');
