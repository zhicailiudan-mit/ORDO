import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { createPresenter } from '../tui/presenter.js';
import { driveTerminal } from '../tui/terminal.js';
import { readWindowsClipboard, writeWindowsClipboard } from '../adapters/windows-clipboard.js';
import { openDestination } from '../adapters/open-reference.js';
import { openWeb } from './http.js';
import { serveControl } from './resident-control.js';

export async function tailOrigin(port) {
  try {
    const {stdout} = await promisify(execFile)('tailscale',['status','--json'],{timeout:2200,windowsHide:true,maxBuffer:4*1024*1024});
    const status = JSON.parse(stdout);
    const name = status.Self?.DNSName?.replace(/\.$/,'');
    if (status.BackendState === 'Running' && name && /^[a-z0-9.-]+\.ts\.net$/i.test(name)) return 'https://' + name + ':' + port;
  } catch { /* The local reader also works without Tailscale. */ }
}

export function restartBlocker(view, editing, webWork) {
  if (view.busy || view.reviewRunning) return '正在回复或结算';
  if (view.approval) return '等待审批';
  if (view.exam || view.examRequest) return '考核尚未结束';
  if (view.unsettledSession) return '保留原会话，结束本次后更新';
  if (editing || view.modelMenu) return '桌面有草稿或未完成的选择';
  if (webWork) return '正在处理网页请求或有待发送照片';
  return '';
}

export async function runWeb(args, resident, {browser=false}={}) {
  if (args.length > 1 || args[0]?.startsWith('-')) throw Error('用法：ordo --web [模块 ID]');
  const workspace = resident?.workspace ?? fileURLToPath(new URL('../../workspace/',import.meta.url));
  const port = resident?.port ?? 43171, origin = resident ? resident.origin : await tailOrigin(port);
  const presenter = await createPresenter(workspace,{initialModule:args[0],initialPreference:resident?.preference});
  let web, rl, closeControl, check;
  try {
    web = await openWeb(presenter,{workspace,port,origin,desktopAuthDir:resident?.dir});
    const clipboard = () => readWindowsClipboard(workspace), copyText = process.platform === 'win32' ? writeWindowsClipboard : undefined;
    if (resident) {
      if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('常驻宿主需要持久终端。');
      const stop = new AbortController();
      const editor = {signal:stop.signal,leaveHint:'关闭查看窗口或按 Ctrl+\\ 分离；手机会继续连接。'};
      let queued = false;
      const status = () => {
        const v = presenter.snapshot();
        return {pid:process.pid,module:v.home ? null : v.module,queued,desktopLaunch:true,
          blocked:restartBlocker(v,editor.editing?.(),web.working()),url:origin || web.url};
      };
      const restart = command => {
        if (command === 'replace') {
          const v = status();
          if (v.blocked || queued) return v;
          const handoff = {module:v.module,preference:presenter.selectedModel()};
          web.drain(); stop.abort();
          return {...v,handoff};
        }
        queued ||= command;
        const attempt = () => {
          const v = status();
          if (v.blocked) return v;
          clearInterval(check);
          web.drain();
          if (queued === 'restart') resident.onRestart({module:v.module,preference:presenter.selectedModel()});
          stop.abort();
          return v;
        };
        const v = attempt();
        if (v.blocked && !check) check = setInterval(attempt,250);
        return v;
      };
      closeControl = await serveControl(resident.dir,status,restart,()=>({url:web.desktopURL()}));
      await driveTerminal(web.desktop,{clipboard,copyText,replayable:true,resident:editor});
      return;
    }
    if (browser) await openDestination({url:web.desktopURL()}).catch(()=>{console.error('未能打开默认浏览器。请打开下面的本机地址并输入配对码。');});
    console.log('ORDO 工作台\n本机：' + web.url + '\n本次配对码：' + web.code);
    console.log(origin ? '手机 Safari：' + origin : '本机未连接 Tailscale。两端登录同一私网后重开本命令。');
    console.log('私网首次连接：在另一个终端运行 tailscale serve --bg --https=43171 http://127.0.0.1:43171');
    if (process.stdin.isTTY && process.stdout.isTTY) {
      console.log('按 Enter 在此终端继续同一场对话。输入 /phone 可重看配对码；退出终端将关闭手机服务。');
      rl = createInterface({input:process.stdin,output:process.stdout});
      const enter = await Promise.race([rl.question('').then(()=>true,()=>false),once(rl,'close').then(()=>false),
        once(rl,'SIGINT').then(()=>false)]);
      rl.close(); rl = undefined;
      if (enter) {
        await driveTerminal(web.desktop,{clipboard,copyText});
      }
    } else {
      await new Promise(resolve=>{
        const stop=()=>{process.off('SIGINT',stop);process.off('SIGTERM',stop);resolve();};
        process.once('SIGINT',stop);process.once('SIGTERM',stop);
      });
    }
  } finally {
    clearInterval(check); closeControl?.(); rl?.close();
    try { await presenter.shutdown(); } finally { await web?.close(); }
  }
}
