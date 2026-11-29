import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openCodexRpc } from '../src/adapters/codex-rpc.js';
import { openCodexSession } from '../src/adapters/codex-session.js';
import { reviewSchema } from '../src/core/evolution-evidence.js';
import { createDialogue } from '../src/core/dialogue.js';
import { createTurnInputs } from '../src/core/turn-inputs.js';
import { withWorkspace } from './workspace-fixture.js';

test('宿主 Skill 只在线程内去重禁用；清单为空或接口未实现仍可启动，不写全局配置',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os'), paths=['C:/host/skills/wild/SKILL.md','C:/host/plugins/pdf/SKILL.md'];
  for(const catalog of [
    {data:[{cwd:directory,skills:[{path:paths[0]},{path:paths[0]},{path:''},{path:null},{},{path:'  '},{path:42}]},
      {cwd:'C:/host',skills:[{path:paths[1]}]}]},
    {data:[]}, {data:[{cwd:directory,skills:[]}]}, {}, new Error('Method not found'),
  ]) {
    const calls=[];let closed=0;
    const session=await openCodexSession({directory,context:'隔离会话'},async()=>({
      async request(method,params) {
        calls.push({method,params});
        if(method==='skills/list') {if(catalog instanceof Error) throw catalog;return catalog;}
        assert.equal(method,'thread/start');
        return {thread:{id:'isolated',path:null}};
      },close(){closed++;},
    }));
    try {
      assert.deepEqual(calls.map(c=>c.method),['skills/list','thread/start']);
      assert.deepEqual(calls[0].params,{cwds:[directory]});
      const params=calls[1].params;
      assert.equal(params.developerInstructions,'隔离会话');assert.equal(params.ephemeral,true);
      if(catalog.data?.[0]?.skills.length) assert.deepEqual(params.config,{skills:{config:paths.map(path=>({path,enabled:false}))}});
      else assert.ok(!Object.hasOwn(params,'config'));
    } finally {await session.close();}
    assert.equal(closed,1);
  }
}));

test('当轮改进走原动态工具，成功原话后才发布；错线程、EXAM、收尾和迟到请求不得写入',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os'),quote='以后都先给对象地图。';
  let call,notify,opened,wire,turn=0;
  const d=createDialogue({workspace,directory,context:'隔离改进工具',connect:o=>openCodexSession(o,async(_dir,event,_fail,tool)=>{
    call=tool;notify=event;
    return {close(){},async request(method,p){
      if(method==='thread/start'){wire=p;return {thread:{id:'origin-thread',path:null}};}
      if(method==='turn/start'){turn++;opened.resolve();return {turn:{id:String(turn)}};}
      return {};
    }};
  })});
  const args={basis:'durable_feedback',memories:[{quote,conflictsWith:null}],proposal:null};
  const use=patch=>call({threadId:'origin-thread',turnId:String(turn),tool:'ordo_update',arguments:args,...patch});
  let answer;
  const start=async options=>{opened=Promise.withResolvers();answer=d.speak(quote,()=>{},[],options);await opened.promise;
    notify('turn/started',{threadId:'origin-thread',turn:{id:String(turn)}});};
  const finish=async()=>{
    notify('item/completed',{threadId:'origin-thread',turnId:String(turn),item:{id:'msg'+turn,type:'agentMessage',text:'先给对象地图。'}});
    notify('turn/completed',{threadId:'origin-thread',turn:{id:String(turn),status:'completed'}});await answer;
  };
  try{
    await start();assert.ok(wire.dynamicTools.some(t=>t.name==='ordo_update'));
    for(const patch of [{threadId:'other'},{turnId:'stale'},{namespace:'foreign'},
      {arguments:{...args,memories:[{quote:'伪造的本人原话',conflictsWith:null}],extra:true}}])await assert.rejects(use(patch));
    await use();assert.ok(!(await readFile(join(directory,'memory.md'),'utf8')).includes(quote));
    await finish();assert.ok((await readFile(join(directory,'memory.md'),'utf8')).includes(quote));
    await assert.rejects(use());
    await start({mode:'EXAM'});await assert.rejects(use(),/本轮/);await finish();
    opened=Promise.withResolvers();answer=d.liveSession.send('原会话收尾',undefined,{settling:true});await opened.promise;
    notify('turn/started',{threadId:'origin-thread',turn:{id:String(turn)}});await assert.rejects(use());await finish();
    assert.equal((await readFile(join(directory,'memory.md'),'utf8')).split(quote).length,2);
  }finally{await d.close();}
}));

test('能力目标走原会话真实动态工具，校验当轮与结构，成功答复后发布；考核/收尾/迟到调用不得改目标',()=>withWorkspace(async workspace=>{
  const target={ability:'能预测对象生命周期',criterion:'在新情境中独立指出创建与释放条件',boundary:'不考无关辅助分支'};
  let tool, notify, turn=0, wire, answer, starts;
  const d=createDialogue({workspace,directory:join(workspace,'modules/os'),context:'测试带读上下文',learning:true,
    connect:o=>openCodexSession(o,async(_dir,event,_fail,call)=>{
      tool=call;notify=event;
      return {close(){},async request(method,p){
        if(method==='thread/start'){wire=p;return {thread:{id:'thread',path:null}};}
        if(method==='turn/start'){++turn;starts.resolve();return {turn:{id:String(turn)}};}
        return {};
      }};
    }),
  });
  const call=()=>({threadId:'thread',turnId:String(turn),tool:'ordo_learning_target',arguments:{target}});
  const started=async (text,options)=>{starts=Promise.withResolvers();answer=d.speak(text,()=>{},[],options);await starts.promise;notify('turn/started',{threadId:'thread',turn:{id:String(turn)}});};
  const finish=async()=>{notify('item/completed',{threadId:'thread',turnId:String(turn),item:{id:'msg'+turn,type:'agentMessage',text:'按实际资料带读。'}});notify('turn/completed',{threadId:'thread',turn:{id:String(turn),status:'completed'}});await answer;};
  try{
    await started('深读');
    assert.ok(wire.dynamicTools.some(t=>t.name==='ordo_learning_target'));
    assert.equal((await tool(call())).success,true);assert.equal(d.learningTarget,null);
    for(const patch of [{threadId:'foreign'}, {turnId:'stale'}, {namespace:'other'}, {arguments:{target:{...target,criterion:'only English'}}}, {arguments:{target,extra:true}}])
      await assert.rejects(tool({...call(),...patch}));
    await finish();assert.deepEqual(d.learningTarget,target);await assert.rejects(tool(call()));
    await started('自然追问');await finish();assert.deepEqual(d.learningTarget,target);
    await started('进入 EXAM',{mode:'EXAM'});
    await assert.rejects(tool(call()),/不开放/);await finish();assert.equal(d.learningTarget,null);
    const session=await d.getSession();starts=Promise.withResolvers();answer=session.send('收尾',undefined,{settling:true});await starts.promise;
    notify('turn/started',{threadId:'thread',turn:{id:String(turn)}});
    await assert.rejects(tool(call()));await finish();
  }finally{await d.close();}
}));

test('输入来自实际 Codex 报文：原始约定、注入更新、沿用、随问文件与工具返回分开；不存入 WAL',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os'), initial='本次初始会话原文', update='文件已热更新的原文';
  const wire=[];let turn=0;
  const connect=o=>openCodexSession(o,async(dir,notify,fail,tool)=>({
    close(){},async request(method,p){
      wire.push([method,p]);
      if(method==='thread/start')return {thread:{id:'t',path:null}};
      if(method==='turn/start'){
        const first=++turn===1;
        const evt={threadId:'t',turn:{id:'a'}};
        queueMicrotask(async()=>{
          notify('turn/started',evt);
          if(first) assert.equal((await tool({threadId:'t',turnId:'a',tool:'ordo_load_skill',arguments:{id:'verified'}})).success,true);
          notify('item/completed',{threadId:'t',turnId:'a',item:{id:'msg',type:'agentMessage',text:'模型回复，不是输入'}});
          notify('turn/completed',{threadId:'t',turn:{id:'a',status:'completed'}});
        });
        return {turn:{id:'a'}};
      }
      return {};
    },
  }));
  await writeFile(join(directory,'skills/verified.md'),'由工具送入的具体正文。');
  const dialogue=createDialogue({workspace,directory,context:initial,connect});
  const speak=async (text,files=[],opts)=>{await dialogue.speak(text,()=>{},files,opts);return dialogue.lastJournalTurn.id;};
  const image={type:'image',ref:'图片 #1',path:'DO_NOT_ECHO_IMAGE_PATH.png'};
  try{
    const first=await speak('请读附页',[image,{type:'doc',ref:'pdf #1',path:'人工提供的资料.pdf'}]);
    const r=dialogue.readTurnInput(first);
    assert.equal(r.context.text,wire.find(([m])=>m==='thread/start')[1].developerInstructions);
    assert.equal(r.context.state,'initial');
    assert.deepEqual(r.events.map(e=>e.kind),['message','image','tool']);
    assert.equal(r.events[0].text,wire.find(([m])=>m==='turn/start')[1].input[0].text);
    assert.match(r.events[0].text,/人工提供的资料\.pdf/);
    assert.match(r.events[2].text,/^\[skills\/verified\.md · [a-f0-9]{20}\]\n\[作用域：仅服务本轮相关具体任务；后续回合若切换为简短问答、高维概念思辨或其它任务，自动忽略本规程的步骤与排版要求\]\n由工具送入的具体正文。$/u);
    assert.equal(dialogue.lastJournalTurn.skills.length,1);
    assert.doesNotMatch(JSON.stringify(r),/DO_NOT_ECHO_IMAGE_PATH|模型回复，不是输入/);
    dialogue.updateContext(update);
    const next=dialogue.readTurnInput(await speak('问题二'));
    assert.equal(next.context.state,'updated');
    assert.equal(next.context.text,wire.find(([m])=>m==='thread/inject_items')[1].items[0].content[0].text);
    const third=dialogue.readTurnInput(await speak('问题三'));
    assert.equal(third.context.state,'inherited');assert.equal(third.context.text,next.context.text);
    assert.deepEqual(dialogue.lastJournalTurn.skills,[]);
    assert.equal(wire.filter(([m])=>m==='thread/start').length,1);
    assert.equal(dialogue.readTurnInput(first).context.text,initial);
    assert.equal(dialogue.readTurnInput(await speak('考核',[],{mode:'EXAM'})),null);
    assert.doesNotMatch(await readFile(join(directory,'sessions/active.jsonl'),'utf8'),/本次初始会话原文|文件已热更新的原文|由工具送入的具体正文/);
    await dialogue.close();assert.equal(dialogue.readTurnInput(first),null);
  }finally{await dialogue.close();}
}));

test('内存原文容量有界，超限与无实录可区分',()=>{
  const shelf=createTurnInputs();
  for(let i=0;i<31;i++){
    const observe=shelf.start(String(i));
    observe({kind:'context',provider:'codex',state:'inherited',text:'x'.repeat(132000),tools:[]});
    observe({kind:'message',label:'用户输入',text:'y'.repeat(132000)});
    observe({kind:'tool',label:'ordo_note',text:'超限'});
  }
  assert.equal(shelf.read('0'),null);const r=shelf.read('1');
  assert.ok(r.context.truncated && r.events[0].truncated && r.events[0].totalChars===132000);
  assert.equal(r.omitted,1);assert.ok(r.events[0].text.length<132000);
  shelf.clear();assert.equal(shelf.read('30'),null);
});

test('发送失败没有已送达的假回执',()=>withWorkspace(async workspace=>{
  const dialogue=createDialogue({workspace,directory:join(workspace,'modules/os'),context:'上下文',connect:async()=>({
    async send(text,delta,{onInput}) {
      onInput({kind:'context',provider:'codex',state:'initial',text:'上下文'});
      onInput({kind:'message',label:'用户输入',text});
      throw Error('连接中断，供应方没有确认');
    },close(){},
  })});
  try{
    await assert.rejects(dialogue.speak('这次没有收到',()=>{}),/没有确认/);
    assert.equal(dialogue.readTurnInput(dialogue.lastJournalTurn.id),null);
  }finally{await dialogue.close();}
}));

test('动态工具只服务于实际普通会话中的当轮、无命名空间的 Skill 调用', async () => {
  let callback, notify;
  const runs=[];
  const session = await openCodexSession({ directory: '.', context: '', loadSkill: async (id) => '正文:' + id, onModelRun:r=>runs.push(r) },
    async (_dir, onEvent, _fail, tool) => {
      callback = tool; notify = onEvent;
      return { async request(method) {
        if (method === 'thread/start') return { thread: { id: 'thread', path: null }, model:'server-default', reasoningEffort:'low' };
        return { turn: { id: 'turn' } };
      }, close() {} };
    });
  const call = { threadId: 'thread', turnId: 'turn', namespace: null, tool: 'ordo_load_skill', arguments: { id: 'one' } };
  await assert.rejects(callback(call));
  const answer = session.send('使用合适的方法');
  notify('turn/started', { threadId: 'thread', turn: { id: 'turn' } });
  assert.equal((await callback(call)).contentItems[0].text, '正文:one');
  for (const other of [{ tool: 'exec' }, { namespace: 'external' }, { threadId: 'other' },
    { turnId: 'other' }, { arguments: { id: 'one', file: '../file' } }]) {
    await assert.rejects(callback({ ...call, ...other }));
  }
  notify('turn/completed', { threadId: 'thread', turn: { id: 'turn', status: 'completed' } });
  await answer;
  assert.deepEqual(runs,[]); // The thread default isn't a report of actual per-turn inference.
  const changed=session.send('新的可比问题',undefined,{model:'lecturer',effort:'high'});
  notify('turn/started', { threadId: 'thread', turn: { id: 'turn' } });
  notify('model/rerouted',{threadId:'thread',turnId:'turn',toModel:'alternate'});
  notify('turn/completed', { threadId:'thread',turn:{ id:'turn',status:'completed'} });
  await changed; assert.deepEqual(runs,[{requestedModel:'lecturer',requestedEffort:'high',reroutedTo:'alternate'}]);
  await session.close(); await assert.rejects(callback(call));
});

// Opt in with an exact native binary. The isolated CODEX_HOME has no credentials;
// the only provider is a loopback fixture which never forwards requests.
test('本机 App Server 同一线程：实际投放 Skill 后用受限的结构化回合收尾', { skip: !process.env.ORDO_CODEX_ACCEPT_BIN }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ordo-rpc-')), home = join(root, 'home'), dir = join(root, 'module');
  await Promise.all([mkdir(home), mkdir(dir)]);
  const requests = [];
  const server = createServer(async (req, res) => {
    if (!req.url.endsWith('/responses')) { res.writeHead(404); res.end(); return; }
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    requests.push(body);
    const n = requests.length, answer = n === 1 ? {
      type: 'function_call', id: 'fc_1', name: 'ordo_load_skill', arguments: '{"id":"trace"}', call_id: 'c1',
    } : n === 2 ? {type:'function_call',id:'fc_2',name:'ordo_update',call_id:'c2',
      arguments:JSON.stringify({basis:'execution_lapse',memories:[],proposal:null})}
      : { type: 'message', id: 'msg' + n, role: 'assistant', content: [{ type: 'output_text', text: '本机回执' }] };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (type, fields) => res.write('data: ' + JSON.stringify({ type, ...fields }) + '\n\n');
    emit('response.created', { response: { id: 'r' + n } });
    emit('response.output_item.added', { output_index: 0, item: answer });
    emit('response.output_item.done', { output_index: 0, item: answer });
    emit('response.completed', { response: { id: 'r' + n, status: 'completed', output: [answer] } });
    res.end();
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/v1';
  const opts = { CODEX_HOME: home, CODEX_BIN: process.env.ORDO_CODEX_ACCEPT_BIN, OPENAI_BASE_URL: url,
    HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '127.0.0.1,localhost' };
  const prior = Object.fromEntries(Object.keys(opts).map((k) => [k, process.env[k]]));
  Object.assign(process.env, opts);
  const sessions = [];
  try {
    const config = 'model="fixture-model"\nmodel_provider="fixture"\n[model_providers.fixture]\n' +
      `name="fixture"\nbase_url=${JSON.stringify(url)}\nwire_api="responses"\nstream_max_retries=0\nrequest_max_retries=0\n`;
    await writeFile(join(home, 'config.toml'), config);
    const external=join(home,'skills/fixture-host-skill/SKILL.md'), marker='HOST_SKILL_SHOULD_NOT_BE_INJECTED';
    await mkdir(join(home,'skills/fixture-host-skill'),{recursive:true});
    await writeFile(external,'---\nname: fixture-host-skill\ndescription: '+marker+'\n---\n仅隔离宿主技能。\n');
    const samePath=path=>path.replaceAll('\\','/')===external.replaceAll('\\','/');
    // Refuse to send even a fixture question unless this real thread resolved our local provider.
    const threadIds=[];
    const connect = async (...args) => {
      const rpc = await openCodexRpc(...args);
      return { ...rpc, request: async (method, params) => {
        if(method==='turn/start') threadIds.push(params.threadId);
        const result = await rpc.request(method, params);
        if(method==='skills/list') assert.ok(result.data.some(d=>d.skills.some(s=>samePath(s.path))));
        if (method === 'thread/start') {
          assert.equal(result.modelProvider, 'fixture');
          assert.ok(params.config.skills.config.some(s=>samePath(s.path) && s.enabled===false));
        }
        return result;
      } };
    };
    let run, update;
    const inputs=createTurnInputs(), initial='仅送本机协议夹具的 ORDO 约定';
    const normal = await openCodexSession({ directory: dir, context:initial, loadSkill: async () => '方法正文版本-A', recordNote:()=> '候选',
      proposeUpdate:args=>{update=args;return '当前普通回合的暂存回执';},
      onModelRun(r) { run = r; } }, connect);
    sessions.push(normal);
    assert.equal(await normal.send('用合适的方法', undefined, {model:'fixture-model',effort:'high',onInput:inputs.start('verified')}), '本机回执');
    const capture=inputs.read('verified');
    assert.equal(capture.context.text,initial);
    assert.ok(!JSON.stringify(requests[0]).includes(marker));
    assert.equal(await readFile(join(home,'config.toml'),'utf8'),config);
    assert.ok(JSON.stringify(requests[0]).includes(capture.context.text));
    assert.ok(JSON.stringify(requests[0].input).includes(capture.events[0].text));
    assert.equal(capture.events[1].label,'ordo_load_skill');
    assert.ok(JSON.stringify(requests[1].input).includes(capture.events[1].text));
    assert.equal(run.requestedModel, requests[0].model); assert.equal(run.requestedEffort, 'high');
    assert.ok(JSON.stringify(requests[1].input).includes('方法正文版本-A'));
    assert.ok(requests[0].tools.some(t=>t.name==='ordo_note'));
    assert.ok(requests[0].tools.some(t=>t.name==='ordo_update'));
    assert.deepEqual(update,{basis:'execution_lapse',memories:[],proposal:null});
    assert.equal(capture.events[2].label,'ordo_update');
    assert.ok(JSON.stringify(requests[2].input).includes(capture.events[2].text));
    assert.doesNotMatch(JSON.stringify(requests[0].tools),/ordo_read_profile|profile_read/);
    assert.equal(await normal.send('回顾本次对话',undefined,{settling:true,outputSchema:reviewSchema}),'本机回执');
    assert.equal(threadIds.length,2);assert.equal(new Set(threadIds).size,1);
    assert.deepEqual(requests.at(-1).text.format.schema,reviewSchema);
  } finally {
    await Promise.all(sessions.map((s) => s.close()));
    server.closeAllConnections(); await new Promise((ok) => server.close(ok));
    for (const [k, v] of Object.entries(prior)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
