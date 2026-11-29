import { randomBytes, randomInt } from 'node:crypto';
import { createServer } from 'node:http';
import { bridge, invalid } from './bridge.js';
import { openPhotos, photoLimit } from './photos.js';
import { iphoneAccess } from './trusted-iphone.js';
import { desktopPage, desktopRequest, desktopTickets } from './desktop-access.js';
import { cookieName, desktopAge, desktopCookie, desktopSessions, phoneCookie } from './desktop-sessions.js';
import { readShell } from './shell.js';

const types = { html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',js:'text/javascript; charset=utf-8',
  webmanifest:'application/manifest+json',svg:'image/svg+xml',png:'image/png' };
function json(res,status,data) { res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify(data)); }
async function body(req,limit) {
  if (Number(req.headers['content-length']) > limit) throw invalid(413,'内容太大。');
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > limit) throw invalid(413,'内容太大。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function payload(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw invalid(415,'请使用 JSON。');
  try {
    const obj = JSON.parse(await body(req,256*1024));
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
  } catch (err) { if (err.status) throw err; }
  throw invalid(400,'请求格式错误。');
}

export async function openWeb(presenter,{workspace,port=43171,origin,deviceTrust=iphoneAccess(),desktopAuthDir}) {
  // A private HTTPS reverse proxy is optional. Its public origin must be pinned, never taken from forwarded headers.
  if (origin && !/^https:\/\/[a-z0-9.-]+(?::\d+)?$/iu.test(origin)) throw Error('外部地址应为没有路径的 HTTPS 地址。');
  const asset = await readShell(), photos = await openPhotos(workspace), view = bridge(presenter);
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
  function frames() {
    const {draftReply,pendingUser,busy,canCancel,cancelKey,notice,waitingQuote,...stable} = view.snapshot();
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
  function emit() {
    frame = undefined;
    if (!peers.size) return;
    const f = frames();
    for (const client of peers) publish(client,f);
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
      if (!res.headersSent && !res.destroyed) json(res,err.status || 500,{error:err.status ? err.message : '未能完成操作，请在电脑上检查服务。'});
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
    if (req.method === 'GET' && !url.startsWith('/api/')) {
      const name = url === '/' ? 'index.html' : url.slice(1);
      const bytes = asset(name);
      if (!bytes) throw invalid(404,'找不到资源。');
      res.writeHead(200,{'Content-Type':types[name.split('.').at(-1)]}); res.end(bytes); return;
    }
    if (req.method === 'POST' && !origins.includes(req.headers.origin)) throw invalid(403,'需要同源请求。');
    if (url === '/api/desktop-login' && req.method === 'POST') {
      if (req.headers.origin !== local || !desktopRequest(req,local)) throw invalid(403,'需要从本机启动。');
      const {ticket} = await payload(req);
      if (!desktop.redeem(ticket)) throw invalid(401,'桌面入口已过期，请再次运行 ordo。');
      const token = await desktopAuth.issue(desktopCookie(req,port));
      res.setHeader('Set-Cookie',cookieName('desktop',port)+'='+token+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+desktopAge);
      return json(res,200,{ok:true});
    }
    if (url === '/api/pair' && req.method === 'POST') {
      if (Date.now() >= reset) { attempts = 0; reset = Date.now() + 60000; }
      if (attempts >= 8) throw invalid(429,'尝试过多，请一分钟后再试。');
      const input = await payload(req);
      if (input.code !== code) { attempts++; throw invalid(401,'配对码不正确。'); }
      return grant(res,req.headers.origin === origin);
    }
    const paired = phoneCookie(req,port);
    const localCookie = desktopRequest(req,local) && desktopCookie(req,port);
    const desktopToken = localCookie && await desktopAuth.has(localCookie) ? localCookie : undefined;
    const device = desktopToken || sessions.has(paired) ? undefined : await deviceTrust(req,origin);
    const token = desktopToken || device || (sessions.has(paired) && paired);
    if (!token) throw invalid(401,'请先在本机终端查看配对码。');
    if (req.method === 'GET' && ['/api/ledger','/api/goal-map','/api/turn-input'].includes(url)) {
      const params = new URL(req.url,local).searchParams;
      const id=params.get('module'), rev=params.get('revision');
      const data=url==='/api/turn-input' ? view.turnInput(id,rev,params.get('turn'))
        : url==='/api/goal-map' ? await view.goalMap(id,rev) : await view.ledger(id,rev);
      return json(res,200,data);
    }
    if (req.method === 'GET' && url === '/api/models') return json(res,200,await view.models());
    if (req.method === 'GET' && ['/api/state','/api/events'].includes(url)) {
      await view.ready();
      if (url === '/api/state') return json(res,200,view.snapshot());
      if (peers.size >= 16) throw invalid(429,'已打开太多连接。');
      res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','X-Accel-Buffering':'no'});
      res.compact = req.url === '/api/events?compact=1'; res.write('retry: 1500\n'); publish(res,frames());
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
      if (activeUploads >= 2) throw invalid(429,'上传中，请稍后。');
      ++activeUploads;
      try { return json(res,201,{imageId:await photos.add(await body(req,photoLimit),req.headers['content-type']?.split(';')[0],token)}); }
      finally { --activeUploads; }
    }
    if (req.method === 'POST' && url === '/api/action') {
      const input = await payload(req);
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
    return {url:local,code,desktop:view.desktop(pairing),desktopURL:()=>desktop.issue(local),close,
      working: () => Boolean(working || photos.pending),drain: () => { draining = true; }};
  } catch (error) { await close(); throw error; }
}
