import { execFile, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { callHost, residentDir } from './resident-control.js';
import { openDestination } from '../adapters/open-reference.js';

const exec = promisify(execFile), self = fileURLToPath(import.meta.url);
export const repo = resolve(dirname(self),'../..');
const sameRepo = path => typeof path === 'string' && (process.platform === 'win32'
  ? resolve(path).toLowerCase() === repo.toLowerCase() : resolve(path) === repo);
export async function configuration(dir) {
  const c = JSON.parse(await readFile(join(dir,'config.json'),'utf8'));
  if (!sameRepo(c.repo)) throw Error('常驻宿主登记在另一份 ORDO，请在该仓库维护。');
  return c;
}
async function live(c) {
  const {stdout} = await exec(c.hc,['ls','--json','--label','ordo.resident='+c.name],{windowsHide:true});
  const list = JSON.parse(stdout).terminals;
  return list.find(t => t.name === c.name && t.state === 'live' && !t.address.includes('/') && sameRepo(t.cwd));
}
async function ready(dir, oldPid, timeout = 14000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    try { const s = await callHost(dir); if (s.pid !== oldPid) return s; } catch {}
    await sleep(200);
  }
  throw Error('宿主未就绪。用 status 检查；如旧版仍占端口，请先安全退出旧宿主。');
}
export async function startResident(dir = residentDir, module, preference) {
  const c = await configuration(dir);
  if(c.headless)return (await import('./resident-launcher.js')).ensureResident({dir,workspace:c.workspace,port:c.port});
  let terminal = await live(c);
  if (!terminal) {
    try {
      await exec(c.hc,['run','--bg','--rm','--no-parent','--no-notify','--name',c.name,'--label','ordo.resident='+c.name,
        '--cwd',repo,'--',process.execPath,self,'supervise',dir,JSON.stringify({module,preference})],{windowsHide:true});
    } catch (error) { if (!await live(c)) throw error; } // another client may have just started it
  }
  const status = await ready(dir);
  terminal = await live(c);
  if (!terminal) throw Error('宿主没有对应的持久终端。');
  return { ...status,address:terminal.address };
}
export async function attachIfEnabled(module, dir = residentDir) {
  let c;
  try { c = await configuration(dir); } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
  const s = await startResident(dir,module);
  console.log('ORDO 已常驻：' + s.url + '\n关闭查看窗口或按 Ctrl+\\ 分离，手机保持连接。');
  if (!process.stdin.isTTY || !process.stdout.isTTY) return true;
  if(c.headless) {await (await import('./resident-attach.js')).attachResidentTerminal(dir,c.workspace);return true;}
  if (module && s.module !== module) console.log('保留现有会话；可在大厅手动选择模块。');
  const viewer = spawn(c.hc,['attach',s.address],{stdio:'inherit'});
  const code = await new Promise((ok,fail) => viewer.once('error',fail).once('exit',ok));
  if (code) throw Error('无法附连宿主；手机服务不受影响。');
  return true;
}
export async function openResidentDesktop(module, dir = residentDir, open = url => openDestination({url})) {
  try { await configuration(dir); } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
  const s = await startResident(dir,module);
  if (!s.desktopLaunch) {
    await open(s.url);
    console.log('保留正在运行的旧会话。此浏览器若尚未配对，可运行 ordo --attach，在终端输入 /phone 查看配对码。');
  } else {
    const grant = await callHost(dir,'desktop');
    if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/desktop#[a-f0-9]{64}$/u.test(grant.url)) throw Error('宿主未签发本机入口。');
    await open(grant.url);
    console.log('已打开 ORDO 工作台；关闭浏览器不会结束会话。');
  }
  return true;
}
async function supervise(dir, resume) {
  // Herdr owns one PTY. A planned update only replaces its child and reloads all application modules.
  let failures = 0;
  while (true) {
    let next;
    const child = spawn(process.execPath,[self,'host',dir],{stdio:['inherit','inherit','inherit','ipc']});
    child.on('message',msg => { if (msg?.restart) next = msg.restart; });
    child.send({start:resume});
    const code = await new Promise((ok,fail) => child.once('error',fail).once('exit',ok));
    if (code === 75 && next) { resume = next; failures = 0; continue; }
    if (code === 0 || ++failures > 2) { process.exitCode = code ?? 1; return; }
    // No unsent/failed model work is ever replayed by the supervisor.
    resume = {}; await sleep(1500 * failures);
  }
}
async function host(dir) {
  const {start} = await new Promise(resolve => process.once('message',resolve));
  const c = await configuration(dir);
  const {runWeb} = await import('./cli.js');
  await runWeb(start.module ? [start.module] : [],{...c,dir,preference:start.preference,
    onRestart:restart => { process.send({restart}); process.exitCode = 75; }});
  process.disconnect();
}
export async function restartResident(dir = residentDir) {
  const first = await callHost(dir,'restart');
  if (first.blocked) {
    const config=await configuration(dir);
    return config.headless?{queued:false,blocked:first.blocked}:{queued:true,reason:first.blocked};
  }
  return ready(dir,first.pid);
}
// One-shot migration for an already-running host that cannot itself guard an
// unfinished original conversation. Never replace a different or newer host.
export async function waitForLobbyRestart(pid, dir=residentDir) {
  if (!Number.isSafeInteger(pid) || pid < 1) throw Error('需要原宿主的进程编号。');
  const idle=s=>s.pid===pid && s.module===null && !s.queued && !s.blocked;
  for (;;) {
    const status=await callHost(dir);
    if (status.pid!==pid || status.queued) return;
    if (idle(status)) {
      await sleep(200);
      if (idle(await callHost(dir))) {
        const next=await restartResident(dir);
        if (next.queued) return;
        const cfg=await configuration(dir);
        const local=next.url.startsWith('http://127.0.0.1:') ? next.url : 'http://127.0.0.1:'+(cfg.port ?? 43171);
        for (const origin of new Set([next.url,local])) {
          const page=await fetch(origin,{signal:AbortSignal.timeout(8000)});
          if (!next.desktopLaunch || !page.ok || !(await page.text()).includes('id="app"')) throw Error('新工作台未就绪。');
        }
        return next;
      }
    }
    await sleep(900);
  }
}
export async function replaceResident(dir = residentDir) {
  const c = await configuration(dir);
  if(c.headless)return restartResident(dir);
  for (;;) {
    const s = await callHost(dir,'replace');
    if (s.queued) throw Error('宿主已有维护请求，请先等它结束。');
    if (!s.handoff) { await sleep(900); continue; }
    for (let i = 0; await live(c); i++) {
      if (i > 80) throw Error('旧宿主尚未退出，未启动第二个宿主。');
      await sleep(150);
    }
    return startResident(dir,s.handoff.module,s.handoff.preference);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [cmd,dir = residentDir,module] = process.argv.slice(2);
    if (cmd === 'supervise') await supervise(dir,JSON.parse(module));
    else if (cmd === 'host' && process.send) await host(dir);
    else if (cmd === 'start') console.log(JSON.stringify(await startResident(dir,module)));
    else if (cmd === 'status') console.log(JSON.stringify(await callHost(dir)));
    else if (cmd === 'restart') console.log(JSON.stringify(await restartResident(dir)));
    else if (cmd === 'restart-at-lobby') await waitForLobbyRestart(Number(process.argv[3]),process.argv[4] || residentDir);
    else if (cmd === 'replace') console.log(JSON.stringify(await replaceResident(dir)));
    else if (cmd === 'login') {
      for (let n = 0;; n++) {
        try { await startResident(dir); break; }
        catch (error) { if (n >= 3) throw error; await sleep(5000 * (n + 1)); }
      }
    }
    else if (cmd === 'stop') console.log(JSON.stringify(await callHost(dir,'stop')));
    else throw Error('用法：node src/web/resident.js start|status|restart|restart-at-lobby 原PID|replace|stop');
  } catch (e) { console.error('ORDO：' + e.message); process.exitCode = 1; if (process.connected) process.disconnect(); }
}
