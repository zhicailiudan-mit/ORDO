import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const settingsFile='agy-home/antigravity-cli/settings.json';
const flags = ['--settings',settingsFile,'acp','--stdio','--sandbox','--disable-telemetry','--include-default-customizations=false','--agent','ordo-dialogue'];
// agy.cmd is the installed Windows launcher, including the user's per-process network configuration.
// Only these constant flags enter cmd.exe; prompts, file paths and protocol payloads never do.
function launch(cwd) {
  return process.platform === 'win32'
    ? spawn('cmd.exe',['/d','/c','agy.cmd',...flags,'--gemini-dir="%CD%\\agy-home"'],
      {cwd,windowsHide:true,windowsVerbatimArguments:true,stdio:['pipe','pipe','ignore']})
    : spawn('agy',[...flags,'--gemini-dir',join(cwd,'agy-home')],{cwd,stdio:['pipe','pipe','ignore']});
}
const policy = [
  '---','name: ordo-dialogue','description: ORDO module conversation','mainAgent: true','subagent: false',
  'excludeDefaultComponents: true','commandExecutionPolicy: "off"','tools: []','---',
  'Use only the supplied module context and explicit ORDO tools. Never use native tools, private files or other agents.',
].join('\n');
const sessionPolicy = names => ({toolPermission:'strict', permissions:{
  allow:names.map(name=>'mcp(ordo/'+name+')'),
  deny:['command(*)','unsandboxed(*)','read_file(*)','write_file(*)','read_url(*)','execute_url(*)','download_url(*)'],
}});
function protocolError(method, error) {
  const message=String(error.message??'');
  const detail=/quota|capacity|exhaust|rate limit|429/iu.test(message)?'当前额度或容量不足':
    /authenticat|unauthoriz|log.?in|oauth/iu.test(message)?'请检查本机 agy 登录':'供应商未完成请求';
  // Provider errors can contain tool arguments, local paths or the user's own words.
  return Error(`agy ${method}：${detail}（${Number.isInteger(error.code)?error.code:'ACP'}），未重发。`);
}

export async function openAgyRpc(event, permission = () => ({outcome:'cancelled'}), toolNames = []) {
  const cwd = await mkdtemp(join(tmpdir(),'ordo-agy-'));
  const folder = join(cwd,'.agents','agents','ordo-dialogue');
  let child, ended = false, sequence = 0;
  const pending = new Map();
  const done = Promise.withResolvers();
  function fail(error) {
    ended = true;
    for (const p of pending.values()) p.reject(error);
    pending.clear();
  }
  function output(x) {
    if (ended) throw Error('agy 连接已关闭。');
    child.stdin.write(JSON.stringify({jsonrpc:'2.0', ...x})+'\n');
  }
  try {
    await mkdir(folder,{recursive:true}); await writeFile(join(folder,'agent.md'),policy,{mode:0o600});
    // Use the installed account mechanism but never discover personal MCP servers, hooks, plugins or skills.
    await mkdir(join(cwd,'agy-home','config'),{recursive:true,mode:0o700});
    await writeFile(join(cwd,'agy-home','config','mcp_config.json'),'{"mcpServers":{}}',{mode:0o600});
    await mkdir(join(cwd,'agy-home','antigravity-cli'),{recursive:true,mode:0o700});
    await writeFile(join(cwd,settingsFile),JSON.stringify(sessionPolicy(toolNames)),{mode:0o600});
    child = launch(cwd);
    child.once('error',()=>{ fail(Error('无法启动 agy，请检查本机安装。')); done.resolve(); });
    child.once('close',()=>{ fail(Error('agy 会话已断开，没有重发消息。')); done.resolve(); });
    child.stdin.on('error',()=>fail(Error('agy 输入通道已关闭，没有重发消息。')));
    const lines = createInterface({input:child.stdout});
    lines.on('line',line=>{
      let x;
      try {
        x = JSON.parse(line);
        if (x.method) {
          if (x.id !== undefined) {
            if (x.method === 'session/request_permission') output({id:x.id,result:{outcome:permission(x.params)}});
            else output({id:x.id,error:{code:-32601,message:'Not available to this module'}});
          } else if (x.method==='session/update') event(x.params);
        } else {
          const p = pending.get(x.id);
          if (!p) return;
          pending.delete(x.id);
          x.error ? p.reject(protocolError(p.method,x.error)) : p.resolve(x.result);
        }
      } catch (err) { fail(err); child.stdin.end(); }
    });
  } catch(error) {
    await rm(cwd,{recursive:true,force:true}); throw error;
  }
  return {
    cwd,
    request(method,params,timeout=25_000) {
      if (ended) return Promise.reject(Error('agy 会话已断开。'));
      const id = ++sequence, p=Promise.withResolvers();
      pending.set(id,{...p,method});
      const timer = timeout && setTimeout(()=>{pending.delete(id);p.reject(Error('agy '+method+' 超时，没有重试。'));},timeout);
      try { output({id,method,params}); } catch (error) { pending.delete(id);p.reject(error); }
      return p.promise.finally(()=>clearTimeout(timer));
    },
    notify(method,params) { output({method,params}); },
    async close() {
      if (!ended) child.stdin.end();
      const timer = setTimeout(()=>child.kill(),2000);
      try { await done.promise; } finally {
        clearTimeout(timer);
        await rm(cwd,{recursive:true,force:true,maxRetries:4});
      }
    },
  };
}
