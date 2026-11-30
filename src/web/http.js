import { readFile } from 'node:fs/promises';
import { productRoutes } from './product-routes.js';
import { roleProjection } from './role-projection.js';
import { json,readBody as body,jsonBody as payload,validate,queryParams } from './request-guards.js';
import { randomBytes, randomInt } from 'node:crypto';
import { createServer } from 'node:http';
import { bridge, invalid } from './bridge.js';
import { openPhotos, photoLimit } from './photos.js';
import { iphoneAccess } from './trusted-iphone.js';
import { desktopPage, desktopRequest, desktopTickets } from './desktop-access.js';
import { cookieName, desktopAge, desktopCookie, desktopSessions, phoneCookie } from './desktop-sessions.js';
import { readShell } from './shell.js';

const types = { html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',js:'text/javascript; charset=utf-8',
  webmanifest:'application/manifest+json',svg:'image/svg+xml',png:'image/png',
  ttf:'font/ttf',woff:'font/woff',woff2:'font/woff2',txt:'text/plain; charset=utf-8',pfb:'application/octet-stream',bcmap:'application/octet-stream' };
export async function openWeb(presenter,{workspace,port=43171,origin,deviceTrust=iphoneAccess(),desktopAuthDir}) {
  // A private HTTPS reverse proxy is optional. Its public origin must be pinned, never taken from forwarded headers.
  if (origin && !/^https:\/\/[a-z0-9.-]+(?::\d+)?$/iu.test(origin)) throw Error('外部地址应为没有路径的 HTTPS 地址。');
  const asset = await readShell(), photos = await openPhotos(workspace), view = bridge(presenter);
  const project=roleProjection(presenter,view.snapshot,workspace),product=productRoutes(workspace,presenter,view);
  const captureTickets=new Set(),captureSessions=new Set();
  const sessions = new Set(), recent = new Map(), peers = new Set();
  const code = String(randomInt(10000000,100000000));
  const desktop = desktopTickets(), desktopAuth = desktopSessions(desktopAuthDir);
  function grant(res,secure) {
    if (sessions.size >= 32) sessions.delete(sessions.values().next().value);
    const token = randomBytes(32).toString('hex');
    sessions.add(token);
    res.setHeader('Set-Cookie',cookieName('phone',server.address().port)+'='+token+'; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000'+(secure ? '; Secure' : ''));
    return json(res,200,{ok:true});
  }
  let attempts = 0, reset = 0, frame, local, activeUploads = 0;
  function frames(role) {
    const {draftReply,pendingUser,busy,canCancel,cancelKey,notice,waitingQuote,...stable} = project(role);
    const live = {draftReply,pendingUser,busy,canCancel,cancelKey,notice,waitingQuote};
    return {base:JSON.stringify(stable),live:JSON.stringify(live),full:JSON.stringify({...stable,...live})};
  }
  function publish(client,f) {
    if (client.base === f.base && client.live === f.live) return;
    const delta = client.compact && client.base === f.base;
    client.base = f.base; client.live = f.live;
    const msg = delta ? 'event: live\ndata: ' + f.live : 'event: state\ndata: ' + f.full;
    if (!client.write(msg+'\n\n') && client.writableLength > 2*1024*1024) client.destroy();
  }
  async function emit() {
    frame = undefined;
    if (!peers.size) return;
    try {await project.refresh();for (const client of peers) publish(client,frames(client.role));}catch {for(const client of peers)client.end();}
  }
  const off = view.listen(()=>{ if (peers.size && !frame) frame = setTimeout(emit,65); });
  const pulse = setInterval(()=>{for (const client of peers) {
    if (client.recheckDevice) void client.recheckDevice();
    else client.write(': keepalive\n\n');
  }},20000).unref();
  let working = 0, draining = false;
  const server = createServer((req,res) => {
    if (draining) return json(res,503,{error:'ORDO 正在安全重启，请稍后重连。'});
    working++;
    handle(req,res).catch(err => {
      if (!res.headersSent && !res.destroyed) json(res,err.status || 500,{error:err.status ? err.message : '未能完成操作，请在电脑上检查服务。',code:err.code??({400:'INVALID',401:'UNAUTHORIZED',403:'FORBIDDEN',404:'NOT_FOUND',409:'BUSY',413:'TOO_LARGE',415:'UNSUPPORTED',416:'RANGE',429:'RATE_LIMIT',503:'UNAVAILABLE'}[err.status]??'INTERNAL'),...(Object.hasOwn(err,'currentVersion')?{currentVersion:err.currentVersion}:{})});
      else res.destroy();
    }).finally(() => { working--; });
  });
  async function handle(req,res) {
    for (const [key,value] of Object.entries({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
      'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"})) res.setHeader(key,value);
    const host = req.headers.host;
    const port = server.address().port;
    const origins = [local,'http://localhost:' + port,...(origin ? [origin] : [])];
    if (!origins.some(o=>new URL(o).host === host)) throw invalid(403,'地址未获准。');
    if (req.headers.origin && !origins.includes(req.headers.origin)) throw invalid(403,'来源未获准。');
    const url = (req.url || '/').split('?')[0];
    if (url === '/desktop' && req.method === 'GET') {
      if (!desktopRequest(req,local)) throw invalid(403,'需要从本机启动。');
      res.writeHead(200,{'Content-Type':types.html}); res.end(desktopPage); return;
    }
    if (url === '/' || url === '/index.html') {
      if (req.method === 'HEAD' || req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': types.html, 'X-ORDO-Shell': asset.build });
        return res.end(req.method === 'GET' ? asset('index.html') : undefined);
      }
    }
    if (req.method === 'GET' && !url.startsWith('/api/') && !['/capture','/capture.js'].includes(url)) {
      const name = url === '/' ? 'index.html' : url.slice(1);
      const bytes = asset(name);
      if (!bytes) throw invalid(404,'找不到资源。');
      res.writeHead(200,{'Content-Type':types[name.split('.').at(-1)] ?? 'application/octet-stream'}); res.end(bytes); return;
    }
    if (['POST','PUT','PATCH','DELETE'].includes(req.method) && !origins.includes(req.headers.origin)) throw invalid(403,'需要同源请求。');
    if (url === '/api/desktop-login' && req.method === 'POST') {
      if (req.headers.origin !== local || !desktopRequest(req,local)) throw invalid(403,'需要从本机启动。');
      queryParams(req,'Empty');
      const input = await payload(req);
      try { validate('Ticket',input); } catch { throw invalid(401,'桌面入口无效或已过期，请从本机重新打开。'); }
      const {ticket} = input;
      if (!desktop.redeem(ticket)) throw invalid(401,'桌面入口已过期，请再次运行 ordo。');
      const token = await desktopAuth.issue(desktopCookie(req,port));
      if(captureTickets.delete(ticket))captureSessions.add(token);
      res.setHeader('Set-Cookie',cookieName('desktop',port)+'='+token+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+desktopAge);
      return json(res,200,{ok:true});
    }
    if (url === '/api/pair' && req.method === 'POST') {
      if (Date.now() >= reset) { attempts = 0; reset = Date.now() + 60000; }
      if (attempts >= 8) throw invalid(429,'尝试过多，请一分钟后再试。');
      queryParams(req,'Empty');
      const input = validate('Pair',await payload(req));
      if (input.code !== code) { attempts++; throw invalid(401,'配对码不正确。'); }
      return grant(res,req.headers.origin === origin);
    }
    const paired = phoneCookie(req,port);
    const localCookie = desktopRequest(req,local) && desktopCookie(req,port);
    const desktopToken = localCookie && await desktopAuth.has(localCookie) ? localCookie : undefined;
    const device = desktopToken || sessions.has(paired) ? undefined : await deviceTrust(req,origin);
    const token = desktopToken || device || (sessions.has(paired) && paired);
    if (!token) throw invalid(401,'请先在本机终端查看配对码。');
    const role=desktopToken?'desktop':'phone',capture=captureSessions.has(desktopToken);
    if(await product.handle(req,res,{owner:token,desktop:Boolean(desktopToken),capture}))return;
    if(capture && !['/capture','/capture.js'].includes(url))throw invalid(403,'速记窗口权限不足。');
    if(['/capture','/capture.js'].includes(url)&&req.method==='GET'&&desktopToken){const data=await readFile(new URL('../desktop/'+(url==='/capture'?'capture.html':'capture.js'),import.meta.url));res.writeHead(200,{'Content-Type':url==='/capture'?types.html:types.js});res.end(data);return;}
    await project.refresh();const visible=project(role);
    if(!desktopToken && view.snapshot().module && !visible.module && !['/api/state','/api/events'].includes(url))throw invalid(403,'当前没有可接续的普通会话。');
    if (req.method === 'GET' && ['/api/ledger','/api/goal-map','/api/turn-input'].includes(url)) {
      const params = queryParams(req,url==='/api/turn-input'?'InputQ':'ScopeQ');
      const id=params.module, rev=params.revision;
      const data=url==='/api/turn-input' ? view.turnInput(id,rev,params.turn)
        : url==='/api/goal-map' ? await view.goalMap(id,rev) : await view.ledger(id,rev);
      return json(res,200,data);
    }
    if (req.method === 'GET' && url === '/api/models') {
      queryParams(req,'Empty');
      return json(res,200,await view.models());
    }
    if (req.method === 'GET' && ['/api/state','/api/events'].includes(url)) {
      await view.ready();
      if (url === '/api/state') { queryParams(req,'Empty'); return json(res,200,project(role)); }
      if (peers.size >= 16) throw invalid(429,'已打开太多连接。');
      const streamQuery=queryParams(req,'StreamQ');
      res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','X-Accel-Buffering':'no'});
      res.role=role;res.compact = streamQuery.compact===1; res.write('retry: 1500\n'); publish(res,frames(role));
      if (device) res.recheckDevice = async () => {
        if (await deviceTrust(req,origin) !== device) res.end();
        else if (!res.destroyed && !res.writableEnded) res.write(': keepalive\n\n');
      };
      if (desktopToken) res.recheckDevice = () => desktopAuth.has(desktopToken).then(valid => {
        if (!valid) res.end();
        else if (!res.destroyed && !res.writableEnded) res.write(': keepalive\n\n');
      }).catch(()=>res.end());
      peers.add(res); res.once('close',()=>peers.delete(res)); return;
    }
    if (req.method === 'POST' && url === '/api/image') {
      queryParams(req,'Empty');
      if (activeUploads >= 2) throw invalid(429,'上传中，请稍后。');
      ++activeUploads;
      try { return json(res,201,{imageId:await photos.add(await body(req,photoLimit),req.headers['content-type']?.split(';')[0],token)}); }
      finally { --activeUploads; }
    }
    if (req.method === 'POST' && url === '/api/action') {
      queryParams(req,'Empty');
      const input = validate('Action',await payload(req));
      if(input.action==='use' && !visible.modules.some(m=>m.id===input.module))throw invalid(404,'模块不存在。');
      if(input.excerptToken)input.text=await product.excerpt(token,input);
      if (typeof input.id !== 'string' || !/^[a-z0-9_-]{1,100}$/iu.test(input.id)) throw invalid(400,'需要有效操作编号。');
      const key = token + ':' + input.id;
      if (!recent.has(key)) {
        if (input.imageId && input.action !== 'send') throw invalid(400,'照片只能随消息发送。');
        const path = input.imageId ? photos.get(input.imageId,token) : undefined;
        const done = view.act(input,path,{localDesktop:Boolean(desktopToken)});
        recent.set(key,true);
        if (recent.size > 4096) recent.delete(recent.keys().next().value);
        if (path) photos.consume(input.imageId,done);
        void Promise.resolve(done).catch(()=>{}); // domain errors are reported in presenter state
      }
      return json(res,202,{ok:true});
    }
    throw invalid(404,'不存在的操作。');
  }
  async function close() {
    off(); view.dispose(); clearInterval(pulse); clearTimeout(frame);
    for (const peer of peers) peer.end();
    if (server.listening) await new Promise(resolve=>{ server.close(resolve); server.closeAllConnections(); });
    await photos.close();
  }
  try {
    await new Promise((ok,fail)=>server.once('error',fail).listen(port,'127.0.0.1',ok));
    local = 'http://127.0.0.1:' + server.address().port;
    const pairing = '本次配对码：' + code + '\n' + (origin ? '手机 Safari：' + origin : '仅在本机开放：' + local + '（尚未连接 Tailscale）');
    return {url:local,code,desktop:view.desktop(pairing),scope:view.snapshot,desktopURL:()=>desktop.issue(local),captureURL:()=>{const url=desktop.issue(local);captureTickets.add(url.split('#')[1]);return url;},
      issuePick:async(owner,purpose,moduleId,path)=>{if(!await desktopAuth.has(owner)||captureSessions.has(owner))throw invalid(403,'本机授权失效。');return product.issuePick(owner,purpose,moduleId,path);},
      phonePairing:()=>({available:Boolean(origin),origin:origin??null,code:origin?code:null}),close,
      isDesktop:async owner=>Boolean(await desktopAuth.has(owner)&&!captureSessions.has(owner)),
      working: () => Boolean(working || photos.pending),drain: () => { draining = true; }};
  } catch (error) { await close(); throw error; }
}
