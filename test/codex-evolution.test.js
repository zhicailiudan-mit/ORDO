import { stewardReply } from './steward-fixture.js';
import { stewardTurnSchema } from '../src/core/steward.js';
import { loadModuleContext } from '../src/core/context.js';
import { scanModules } from '../src/core/modules.js';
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

test('普通 Steward 原生结构输出的所有对象字段必填，空阶段毕业用数组表达',()=>{
  function check(schema) {
    if(!schema || typeof schema!=='object')return;
    if(schema.type==='object') {
      assert.deepEqual([...schema.required].sort(),Object.keys(schema.properties).sort());
      assert.equal(schema.additionalProperties,false);
    }
    for(const child of Object.values(schema)) {
      if(Array.isArray(child))child.forEach(check);
      else if(child && typeof child==='object')check(child);
    }
  }
  check(stewardTurnSchema);
});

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

test('同 RPC 双线程惰性启动、独立事件、低强度结构输出与透明耳语',async()=>{
  let notify,fail,tool,turn=0;const calls=[],deltas=[],runs=[],inputs=[];
  const session=await openCodexSession({directory:'.',context:'Actor 领域资料',stewardContext:'初始右脑',
    loadSkill:async()=> '方法正文',readMemory:async()=> '经验正文',onModelRun:r=>runs.push(r)},async(_d,event,onFailure,onTool)=>{
    notify=event;fail=onFailure;tool=onTool;
    return {close(){},async request(method,p){calls.push([method,p]);
      if(method==='skills/list')return {data:[{skills:[{path:'wild'},{path:'wild'}]}]};
      if(method==='thread/start')return {thread:{id:p.dynamicTools?'actor':'steward',path:null},model:'selected',reasoningEffort:'high'};
      if(method==='turn/start'){
        const id='turn'+(++turn);queueMicrotask(()=>{
          notify('item/completed',{threadId:p.threadId,turnId:id,item:{type:'agentMessage',id:'msg',text:p.threadId==='actor'?'自然回答':stewardReply()}});
          notify('model/rerouted',{threadId:'steward',turnId:id,toModel:'must-not-leak'});
          notify('turn/completed',{threadId:p.threadId,turn:{id,status:'completed'}});
        });return {turn:{id}};
      }return {};
    }};
  });
  try{
    assert.equal(calls.filter(([m])=>m==='thread/start').length,1);
    const left=calls.find(([m])=>m==='thread/start')[1];assert.deepEqual(left.dynamicTools.map(t=>t.name),['ordo_load_skill','ordo_read_memory']);
    assert.doesNotMatch(JSON.stringify(left),/ordo_note|ordo_update|ordo_learning_target|\[\[STATE|HYGIENE_FLAG/);
    await session.refreshSteward('待启动的最新右脑');
    assert.equal(await session.send('问题',c=>deltas.push(c),{model:'selected',effort:'high'}),'自然回答');
    assert.equal(calls.filter(([m])=>m==='thread/start').length,1);
    const raw=await session.steward('当轮原话',{outputSchema:stewardTurnSchema});assert.deepEqual(JSON.parse(raw).hygiene,{flags:[],reopens:[]});
    const right=calls.filter(([m])=>m==='thread/start')[1][1];assert.equal(right.developerInstructions,'待启动的最新右脑');
    assert.equal(right.sandbox,'read-only');assert.equal(right.ephemeral,true);assert.equal(right.approvalPolicy,'never');assert.ok(!Object.hasOwn(right,'dynamicTools'));
    assert.deepEqual(right.config.features,{shell_tool:false,unified_exec:false,goals:false,view_image:false,multi_agent:false});
    assert.equal(right.config.web_search,'disabled');assert.equal(right.config.tools.experimental_request_user_input.enabled,false);assert.deepEqual(right.config.skills,left.config.skills);
    const run=calls.filter(([m])=>m==='turn/start')[1][1];assert.equal(run.threadId,'steward');assert.equal(run.model,'selected');assert.equal(run.effort,'low');
    assert.deepEqual(run.outputSchema,stewardTurnSchema);assert.deepEqual(run.sandboxPolicy,{type:'readOnly',networkAccess:false});
    assert.deepEqual(deltas,['自然回答']);assert.deepEqual(runs,[{requestedModel:'selected',requestedEffort:'high'}]);
    await session.refreshSteward('右脑已更新');await session.refreshSteward('右脑已更新');
    await session.steer('先用通用模型解释，不沿用旧源码 SOP。');
    await session.send('下一问',undefined,{onInput:p=>inputs.push(p)});
    assert.deepEqual(inputs.filter(p=>p.kind==='steer'),[{kind:'steer',label:'带外校准提示',text:'先用通用模型解释，不沿用旧源码 SOP。'}]);
    const injects=calls.filter(([m])=>m==='thread/inject_items');assert.deepEqual(injects.map(([,p])=>p.threadId),['steward','actor']);
    assert.match(injects[1][1].items[0].content[0].text,/^\[ORDO 带外校准提示\]\n/);
    for(const name of ['ordo_update','ordo_note','ordo_learning_target'])await assert.rejects(tool({threadId:'actor',turnId:'late',tool:name,arguments:{}}));
    assert.equal(calls.filter(([m])=>m==='thread/start').length,2);
  }finally{await session.close();}
  await assert.rejects(session.steward('关闭后'),/关闭/);
});

test('输入来自实际 Codex 报文：原始约定、注入更新、沿用、随问文件与工具返回分开；不存入 WAL',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os'), initial='本次初始会话原文', update='文件已热更新的原文';
  const wire=[];let turn=0;
  const connect=async o=>{const session=await openCodexSession(o,async(dir,notify,fail,tool)=>({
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
  }));return {...session,steward:undefined};};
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
    assert.match(r.events[2].text,/^\[skills\/verified\.md · [a-f0-9]{20}\]\n由工具送入的具体正文。$/u);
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

// Isolated CODEX_HOME has no credentials. The provider is a loopback SSE fixture only.
test('本机 App Server 双脑回环：只读 Actor 工具、独立 JSON Steward、资产与耳语注入', {skip:!process.env.ORDO_CODEX_ACCEPT_BIN}, ()=>withWorkspace(async workspace=>{
  const root=await mkdtemp(join(tmpdir(),'ordo-rpc-')),home=join(root,'home');await mkdir(home);
  const directory=join(workspace,'modules/os'),requests=[],wire=[],quote='以后先讲对象地图。';
  let actorResponses=0;
  const server=createServer(async(req,res)=>{
    if(!req.url.endsWith('/responses')){res.writeHead(404).end();return;}
    const chunks=[];for await(const c of req)chunks.push(c);
    const body=JSON.parse(Buffer.concat(chunks));requests.push(body);
    const right=Boolean(body.text?.format?.schema),n=requests.length;
    let answer;
    if(!right && ++actorResponses===1)answer={type:'function_call',id:'fc1',call_id:'c1',name:'ordo_load_skill',arguments:'{"id":"trace"}'};
    else {
      const text=right?stewardReply({posture:{layer:'overview',assumed:'已知当前对象'},steer:'下一轮先给对象地图。',
        evolution:requests.filter(r=>r.text?.format?.schema).length===1?{basis:'durable_feedback',memories:[{quote,conflictsWith:null}],proposal:null}:null}):'本机自然回答';
      answer={type:'message',id:'msg'+n,role:'assistant',content:[{type:'output_text',text}]};
    }
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const emit=(type,fields)=>res.write('data: '+JSON.stringify({type,...fields})+'\n\n');
    emit('response.created',{response:{id:'r'+n}});emit('response.output_item.added',{output_index:0,item:answer});
    emit('response.output_item.done',{output_index:0,item:answer});emit('response.completed',{response:{id:'r'+n,status:'completed',output:[answer]}});res.end();
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');const url='http://127.0.0.1:'+server.address().port+'/v1';
  const opts={CODEX_HOME:home,CODEX_BIN:process.env.ORDO_CODEX_ACCEPT_BIN,OPENAI_BASE_URL:url,HTTP_PROXY:'',HTTPS_PROXY:'',ALL_PROXY:'',NO_PROXY:'127.0.0.1,localhost'};
  const prior=Object.fromEntries(Object.keys(opts).map(k=>[k,process.env[k]]));Object.assign(process.env,opts);
  let d;
  try{
    const config='model="fixture-model"\nmodel_provider="fixture"\n[model_providers.fixture]\nname="fixture"\nbase_url='+JSON.stringify(url)+'\nwire_api="responses"\nstream_max_retries=0\nrequest_max_retries=0\n';
    await writeFile(join(home,'config.toml'),config);
    const external=join(home,'skills/fixture-host-skill/SKILL.md'),marker='HOST_SKILL_MUST_NOT_LEAK';
    await mkdir(join(home,'skills/fixture-host-skill'),{recursive:true});await writeFile(external,'---\nname: fixture-host-skill\ndescription: '+marker+'\n---\n隔离野生技能。\n');
    const module=(await scanModules(workspace)).find(m=>m.id==='os'),context=await loadModuleContext(workspace,module,{managed:true});
    let connections=0;
    const connect=async(...args)=>{
      connections++;const rpc=await openCodexRpc(...args);
      return {...rpc,async request(method,p){wire.push([method,p]);const result=await rpc.request(method,p);
        if(method==='thread/start'){assert.equal(result.modelProvider,'fixture');assert.ok(p.config.skills.config.some(s=>s.enabled===false));}return result;}};
    };
    d=createDialogue({workspace,directory,...context,foreground:()=>({model:'fixture-model',effort:'high'}),connect:o=>openCodexSession(o,connect)});
    const delta=[];await d.speak(quote,s=>delta.push(s));
    assert.equal(d.completedTurns[0].assistant,'本机自然回答');assert.ok(delta.every(s=>!s.includes('posture')));
    assert.ok((await readFile(join(directory,'memory.md'),'utf8')).includes(quote));assert.equal(d.turnChange.assets[0].triggers[0].quote,quote);
    const next=await loadModuleContext(workspace,module,{managed:true});d.updateContext(next.context);await d.updateStewardContext(next.stewardContext);
    await d.speak('继续',()=>{});assert.equal(connections,1);
    const starts=wire.filter(([m])=>m==='thread/start').map(([,p])=>p),turns=wire.filter(([m])=>m==='turn/start').map(([,p])=>p);
    assert.equal(starts.length,2);assert.equal(new Set(turns.map(t=>t.threadId)).size,2);
    assert.deepEqual(starts[0].dynamicTools.map(t=>t.name),['ordo_load_skill','ordo_read_memory']);
    assert.doesNotMatch(JSON.stringify(starts[0]),/\[\[STATE|\[\[EPISODE|HYGIENE_FLAG|INCIDENT_REOPEN|incidents.json|hygiene.md|ordo_update|ordo_learning_target|ordo_note/);
    assert.ok(!Object.hasOwn(starts[1],'dynamicTools'));assert.equal(starts[1].config.web_search,'disabled');assert.equal(starts[1].config.features.shell_tool,false);
    for(const t of turns.filter(t=>t.outputSchema)){assert.equal(t.effort,'low');assert.deepEqual(t.outputSchema,stewardTurnSchema);assert.deepEqual(t.sandboxPolicy,{type:'readOnly',networkAccess:false});}
    const rightRequests=requests.filter(r=>r.text?.format?.schema);assert.equal(rightRequests.length,2);assert.ok(rightRequests.every(r=>r.reasoning.effort==='low'));
    assert.ok(rightRequests.every(r=>(r.tools??[]).length===0),JSON.stringify(rightRequests.map(r=>r.tools)));assert.ok(requests.every(r=>!JSON.stringify(r).includes(marker)));
    assert.ok(wire.some(([m,p])=>m==='thread/inject_items' && p.threadId===turns[0].threadId && p.items[0].content[0].text.includes(quote)));
    const input=d.readTurnInput(d.lastJournalTurn.id);assert.ok(input.events.some(e=>e.kind==='steer' && e.text==='下一轮先给对象地图。'));
    assert.ok(requests.some(r=>JSON.stringify(r.input).includes('ORDO 带外校准提示')));assert.equal(await readFile(join(home,'config.toml'),'utf8'),config);
  }finally{
    await d?.close();server.closeAllConnections();await new Promise(ok=>server.close(ok));
    for(const [k,v]of Object.entries(prior)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
    await rm(root,{recursive:true,force:true,maxRetries:4});
  }
}));
