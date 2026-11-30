import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture} from './v1-fixture.js';
import {isPrivateModule,readModule} from '../src/core/modules.js';
import {createPresenter} from '../src/tui/presenter.js';
import {withWorkspace} from './workspace-fixture.js';
import {openCodexSession} from '../src/adapters/codex-session.js';
test('全部私域语义统一，桌面导航锁定，手机 state/SSE/操作零泄露',()=>fixture(async({workspace,p,web,phone,request})=>{
  const variants=[{id:'evolution',name:'PRIVATE_NAME'},{id:'flag',name:'PRIVATE_NAME',private:true,engine:null},
    {id:'recipe',name:'PRIVATE_NAME',recipe:'private-life',engine:null},{id:'profile',name:'PRIVATE_NAME',profile:'C:/private.md'},
    {id:'legacy',name:'PRIVATE_NAME',foreground:{provider:'agy',model:'demo'}}];
  const {stringify}=await import('yaml');
  for(const m of variants) {
    assert.equal(isPrivateModule(m),true);const dir=join(workspace,'modules',m.id);await mkdir(dir);
    await writeFile(join(dir,'module.yaml'),stringify(m));await writeFile(join(dir,'state.md'),'STATUS: PRIVATE_BODY\n');
  }
  await p.refreshWorkspace();await p.submit('/use flag');
  const local=(await request('/api/state')).data;assert.equal(local.modules.length,5);assert.ok(local.modules.every(m=>m.locked&&m.status===''));
  const remote=await request('/api/state','GET',undefined,phone);assert.equal(remote.status,200);assert.equal(remote.data.module,null);
  assert.doesNotMatch(JSON.stringify(remote.data),/PRIVATE_NAME|PRIVATE_BODY|private\.md/u);
  assert.equal(remote.data.modules.length,0);
  const stream=await fetch(web.url+'/api/events?compact=1',{headers:{cookie:phone}}),reader=stream.body.getReader();
  const first=new TextDecoder().decode((await reader.read()).value);assert.doesNotMatch(first,/PRIVATE_NAME|PRIVATE_BODY/u);await reader.cancel();
  assert.equal((await request('/api/action','POST',{id:'use',action:'use',module:'flag'},phone)).status,403);
  assert.equal((await request('/api/modules/flag','GET',undefined,phone)).status,403);
}));
test('evolvePaused 禁止自动 Steward 请求与写入；普通答复、原话及本机结场保留',()=>withWorkspace(async workspace=>{
  const path=join(workspace,'modules/os/module.yaml');await writeFile(path,'name: 学科\nevolvePaused: true\n');
  let calls=0,reviews=0;
  const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async options=>{
    assert.equal(options.evolvePaused,true);return {close(){},refreshContext(){},send(_q,delta){calls++;delta('保留的答复');return '保留的答复';},steward(){reviews++;throw Error('不能请求');}};
  }});
  try {await p.submit('普通问题');await p.submit('/close');assert.equal(calls,1);assert.equal(reviews,0);assert.equal(p.snapshot().home,true);}
  finally{await p.shutdown();}
}));

test('私域交流结场后手机不保留回执；大厅旧热接续遇磁盘私域化立即消失', () => fixture(async ({ workspace, p, phone, request }) => {
  const directory = join(workspace, 'modules/private');
  await mkdir(directory);
  await writeFile(join(directory, 'module.yaml'), 'name: SECRET_NAME\nprivate: true\nengine: agy\nforeground:\n  provider: agy\n  model: demo\n');
  await writeFile(join(directory, 'state.md'), 'STATUS: SECRET_STATE\n');
  await p.refreshWorkspace(); await p.submit('/use private');
  await p.submit('SECRET_USER'); await p.submit('/close');
  const phoneState = (await request('/api/state', 'GET', undefined, phone)).data;
  assert.equal(phoneState.receipt, null);
  assert.doesNotMatch(JSON.stringify(phoneState), /SECRET_|已结束本次交流/u);

  await request('/api/modules', 'POST', { id: 'reading', name: '阅读', recipe: 'reading' });
  await p.refreshWorkspace();
  assert.equal((await request('/api/state')).data.resumeCard.moduleId, 'reading');
  await writeFile(join(workspace, 'modules/reading/module.yaml'), 'name: SECRET_NEW_PRIVATE\nprivate: true\nengine: null\n');
  const reclassified = (await request('/api/state', 'GET', undefined, phone)).data;
  assert.equal(reclassified.resumeCard, null);
  assert.equal(reclassified.modules.length, 0);
}, { connect: async () => ({ close() {}, refreshContext() {}, send(_text, delta) { delta('SECRET_ANSWER'); return 'SECRET_ANSWER'; } }) }));

test('新普通 Codex 只读线程禁 shell、联网及继承 MCP，无法核验时不降级启动', async () => {
  const calls = [];
  const session = await openCodexSession({ directory: '.', context: '显式材料', policy: { restricted: true }, evolvePaused: true }, async () => ({
    close() {}, async request(method, params) {
      calls.push({ method, params });
      if (method === 'config/read') return { config: { mcp_servers: { external: { command: 'SECRET_COMMAND', env: { key: 'SECRET_KEY' } } } } };
      if (method === 'skills/list') return { data: [] };
      assert.equal(method, 'thread/start'); return { thread: { id: 'actor', path: null } };
    },
  }));
  try {
    const threads = calls.filter(call => call.method === 'thread/start'); assert.equal(threads.length, 1);
    const policy = threads[0].params;
    assert.equal(policy.sandbox, 'read-only'); assert.equal(policy.config.features.shell_tool, false);
    assert.equal(policy.config.web_search, 'disabled');
    assert.deepEqual(policy.config.mcp_servers, { external: { enabled: false } });
    assert.doesNotMatch(JSON.stringify(policy), /SECRET_/u);
  } finally { await session.close(); }
  let closed = false;
  await assert.rejects(openCodexSession({ directory: '.', context: '', policy: { restricted: true } }, async () => ({
    close() { closed = true; }, request() { throw Error('配置不可核验'); },
  })), /配置不可核验/u);
  assert.equal(closed, true);
});
