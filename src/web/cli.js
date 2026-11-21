import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { createPresenter } from '../tui/presenter.js';
import { driveTerminal } from '../tui/terminal.js';
import { readWindowsClipboard, writeWindowsClipboard } from '../adapters/windows-clipboard.js';
import { openWeb } from './http.js';

async function tailOrigin(port) {
  try {
    const {stdout} = await promisify(execFile)('tailscale',['status','--json'],{timeout:2200,windowsHide:true,maxBuffer:4*1024*1024});
    const status = JSON.parse(stdout);
    const name = status.Self?.DNSName?.replace(/\.$/,'');
    if (status.BackendState === 'Running' && name && /^[a-z0-9.-]+\.ts\.net$/i.test(name)) return 'https://' + name + ':' + port;
  } catch { /* The local reader also works without Tailscale. */ }
}

export async function runWeb(args) {
  if (args.length > 1 || args[0]?.startsWith('-')) throw Error('用法：ordo --web [模块 ID]');
  const workspace = fileURLToPath(new URL('../../workspace/',import.meta.url));
  const port = 43171, origin = await tailOrigin(port);
  const presenter = await createPresenter(workspace,{initialModule:args[0]});
  let web, rl;
  try {
    web = await openWeb(presenter,{workspace,port,origin});
    console.log('ORDO 手机阅读\n本机：' + web.url + '\n本次配对码：' + web.code);
    console.log(origin ? '手机 Safari：' + origin : '本机未连接 Tailscale。两端登录同一私网后重开本命令。');
    console.log('私网首次连接：在另一个终端运行 tailscale serve --bg --https=43171 http://127.0.0.1:43171');
    if (process.stdin.isTTY && process.stdout.isTTY) {
      console.log('按 Enter 在此终端继续同一场对话。输入 /phone 可重看配对码；退出终端将关闭手机服务。');
      rl = createInterface({input:process.stdin,output:process.stdout});
      const enter = await Promise.race([rl.question('').then(()=>true,()=>false),once(rl,'close').then(()=>false),
        once(rl,'SIGINT').then(()=>false)]);
      rl.close(); rl = undefined;
      if (enter) {
        await driveTerminal(web.desktop,{clipboard:()=>readWindowsClipboard(workspace),copyText:process.platform==='win32'?writeWindowsClipboard:undefined});
      }
    } else {
      await new Promise(resolve=>{
        const stop=()=>{process.off('SIGINT',stop);process.off('SIGTERM',stop);resolve();};
        process.once('SIGINT',stop);process.once('SIGTERM',stop);
      });
    }
  } finally { rl?.close(); await presenter.shutdown(); await web?.close(); }
}
