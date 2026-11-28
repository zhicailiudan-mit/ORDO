import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFile,mkdir,readFile,writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withWorkspace } from './workspace-fixture.js';
import { openAgySession } from '../src/adapters/agy-session.js';
import { createJournal } from '../src/core/session-log.js';
import { createPresenter } from '../src/tui/presenter.js';
import { bridge } from '../src/web/bridge.js';
import { createTurnInputs } from '../src/core/turn-inputs.js';
import { createDialogue } from '../src/core/dialogue.js';
import { readEvolution } from '../src/core/evolution-store.js';

const fixed={provider:'agy',model:'gemini-4-hydrogen-high',effort:'high'};
const nil=JSON.stringify({state:null,memories:[],proposal:null,observations:[]});
const schema={type:'object',properties:{ok:{type:'string'}},required:['ok'],additionalProperties:false};
async function mcp(server,method,params) {
  const env={...process.env,...Object.fromEntries(server.env.map(x=>[x.name,x.value]))};
  const child=spawn(server.command,server.args,{env,windowsHide:true,stdio:['pipe','pipe','ignore']});let data='';
  child.stdout.setEncoding('utf8').on('data',d=>data+=d);
  const done=new Promise((ok,fail)=>{child.once('error',fail);child.once('close',ok);});
  child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method,params})+'\n');
  assert.equal(await done,0);return JSON.parse(data).result;
}
function endpoint(serve,{unlisted=false,image=false}={}) {
  const requests=[];let server,closed=false,model='old',effort='low',sid='original';
  const opts=()=>[{id:'model',currentValue:model,options:[{value:'gemini-4-hydrogen'}]},
    {id:'thought_level',currentValue:effort,options:[{value:'high'}]}];
  return {requests,get closed(){return closed;},make:async(event,permission)=>({
    cwd:'isolated',async request(method,p){
      requests.push([method,p]);
      if(method==='initialize')return {protocolVersion:1,agentInfo:{name:'Antigravity ACP Server'},agentCapabilities:{sessionCapabilities:{close:{}},promptCapabilities:{image}}};
      if(method==='session/new'){assert.equal(p.cwd,'isolated');server=p.mcpServers[0];return {sessionId:sid,configOptions:opts(),models:{availableModels:unlisted?[]:[{modelId:fixed.model}]}};}
      assert.equal(p.sessionId,sid);
      if(method==='session/set_config_option'){if(p.configId==='model')model=p.value;else effort=p.value;return {configOptions:opts()};}
      if(method==='session/close')return {};
      if(method!=='session/prompt')throw Error('unexpected '+method);
      assert.equal(model,'gemini-4-hydrogen');assert.equal(effort,'high');
      const send=(text,kind='agent_message_chunk',sessionId=sid)=>event({sessionId,update:{sessionUpdate:kind,content:{type:'text',text}}});
      const allow=(name,title=name)=>permission({sessionId:sid,toolCall:{name,title},options:[{kind:'allow_once',optionId:'once'}]});
      return serve({p,server,send,allow});
    },
    notify(method){requests.push([method]);},close(){closed=true;},
  })};
}
test('私域原 ACP 普通回合同样可修订本模块已加载方法，不自动存本人记忆或向公共视图泄露回执',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os'),quote='以后谈话先只问一个问题。',file=join(directory,'skills/trace.md');
  const original=await readFile(file,'utf8'),memory=await readFile(join(directory,'memory.md'),'utf8');
  let phase='normal';
  const args={basis:'method_defect',memories:[],proposal:{file:'skills/trace.md',remove:original,insert:'每次先只问一个问题。',
    reason:'原方法没有收敛提问范围。',expected:'下一轮一次只问一个问题。',evidence:[{role:'user',quote}]}};
  const fake=endpoint(async({server,send,allow})=>{
    const use=arguments_=>mcp(server,'tools/call',{name:'ordo_update',arguments:arguments_});
    assert.ok((await mcp(server,'tools/list',{})).tools.some(t=>t.name==='ordo_update'));
    if(phase==='normal'){
      assert.equal(allow('mcp_ordo_ordo_update').outcome,'selected');
      assert.ok((await use({...args,basis:'durable_feedback',memories:[{quote,conflictsWith:null}]})).isError);
      await mcp(server,'tools/call',{name:'ordo_load_skill',arguments:{id:'trace'}});
      assert.match((await use(args)).content[0].text,/暂存/);assert.equal(await readFile(file,'utf8'),original);
      send('我们先谈一个问题。');
    }else{
      assert.equal(allow('mcp_ordo_ordo_update').outcome,'cancelled');assert.ok((await use(args)).isError);send(nil);
    }
    return {stopReason:'end_turn'};
  });
  const d=createDialogue({workspace,directory,context:'仅当前私域方法',foreground:()=>fixed,
    connect:options=>openAgySession(options,fake.make)});
  try{
    await d.speak(quote,()=>{});assert.equal(fake.requests.filter(([m])=>m==='session/prompt').length,1);
    assert.equal(await readFile(file,'utf8'),args.proposal.insert);assert.equal(await readFile(join(directory,'memory.md'),'utf8'),memory);
    assert.equal((await readEvolution(directory)).history.length,1);assert.equal(d.turnChange,null);
    phase='close';await d.liveSession.send('收尾',undefined,{outputSchema:{type:'object',properties:{state:{type:'null'},memories:{type:'array',items:{type:'string'}},proposal:{type:'null'},observations:{type:'array',items:{type:'string'}}},required:['state','memories','proposal','observations'],additionalProperties:false},settling:true});
  }finally{await d.close();}
}));

test('本人私域输入仅回给本轮查看：实际 ACP 文本和档案工具回传，无图片数据、MCP 口令或思考',()=>withWorkspace(async workspace=>{
  const photo=join(workspace,'private-file.png'), word='本地本人话题摘录，仅限这一轮', shelf=createTurnInputs();
  const bytes=Buffer.from('synthetic image private bytes');await writeFile(photo,bytes);
  const fake=endpoint(async({server,send})=>{
    const result=await mcp(server,'tools/call',{name:'ordo_read_profile',arguments:{topic:'身体'}});
    assert.equal(result.content[0].text,word);send('思考不算输入','agent_thought_chunk');send('回复不算输入');
    return {stopReason:'end_turn'};
  },{image:true});
  const session=await openAgySession({foreground:fixed,context:'只谈当前话题。',readProfile:async()=>word},fake.make);
  try{
    await session.send('我这次的问题',undefined,{images:[photo],onInput:shelf.start('one')});
    const row=shelf.read('one'), sent=fake.requests.find(([m])=>m==='session/prompt')[1].prompt;
    assert.equal(row.provider,'agy');assert.equal(row.context.state,'initial');assert.equal(row.context.text,sent[0].text);
    assert.deepEqual(row.events.map(e=>e.kind),['message','image','tool']);
    assert.equal(row.events[0].text,sent[1].text);assert.equal(row.events[2].text,word);
    assert.ok(row.events[1].text.includes('image/png'));
    const setup=fake.requests.find(([m])=>m==='session/new')[1], secret=setup.mcpServers[0].env.find(e=>e.name==='ORDO_ACP_AUTH').value;
    for(const hidden of [bytes.toString('base64'),photo,secret,'思考不算输入','回复不算输入'])assert.ok(!JSON.stringify(row).includes(hidden));
    await session.send('继续',undefined,{onInput:shelf.start('two')});assert.equal(shelf.read('two').context.state,'inherited');
    assert.equal(fake.requests.filter(([m])=>m==='session/prompt')[1][1].prompt.length,1);
    session.refreshContext('更新后的约定。');await session.send('再说一句',undefined,{onInput:shelf.start('three')});
    assert.equal(shelf.read('three').context.state,'updated');
    assert.equal(shelf.read('three').context.text,fake.requests.filter(([m])=>m==='session/prompt')[2][1].prompt[0].text);
  }finally{await session.close();}
}));
test('agy 使用真实模块 thread 结构和 stdio 工具，不串思考/其他 session；收尾结构不公开且失败不重试',async()=>{
  let n=0;const notes=[],runs=[];
  const fake=endpoint(async({p,server,send,allow})=>{
    n++;const text=p.prompt.map(x=>x.text).join('\n');
    if(n===1){
      assert.ok(text.includes('我的模块摘要'));assert.deepEqual(allow('run_command','mcp_ordo_ordo_load_skill'),{outcome:'cancelled'});
      assert.deepEqual(allow('mcp_ordo_ordo_read_profile'),{outcome:'cancelled'});
      assert.deepEqual(allow('mcp_ordo_ordo_load_skill'),{outcome:'selected',optionId:'once'});
      assert.deepEqual((await mcp(server,'tools/list',{})).tools.map(t=>t.name),['ordo_load_skill','ordo_note']);
      assert.ok((await mcp(server,'tools/call',{name:'ordo_load_skill',arguments:{id:'talk'}})).content[0].text.includes('批准的方法'));
      assert.equal((await mcp(server,'tools/call',{name:'read_file',arguments:{path:'x'}})).isError,true);
      await mcp(server,'tools/call',{name:'ordo_note',arguments:{kind:'profile',topic:'心情',text:'本人原句'}});
      send('非本会话','agent_message_chunk','other');send('不可见','agent_thought_chunk');send('先说');send('眼前。');
    }else if(n===2){assert.ok(text.includes('更新后的模块约定'));assert.ok(!text.includes('我的模块摘要'));send('{"ok":"已整理"}');}
    else send('{"wrong":true}');
    return {stopReason:'end_turn'};
  });
  const s=await openAgySession({foreground:fixed,context:'我的模块摘要',loadSkill:async id=>{assert.equal(id,'talk');return '批准的方法';},
    recordNote:x=>notes.push(x),onModelRun:r=>runs.push(r)},fake.make);
  try{
    let live='';assert.equal(await s.send('问题',c=>live+=c),'先说眼前。');assert.equal(live,'先说眼前。');
    assert.deepEqual(notes,[{kind:'profile',topic:'心情',text:'本人原句'}]);assert.deepEqual(runs[0],{requestedModel:fixed.model,requestedEffort:'high'});
    s.refreshContext('更新后的模块约定');assert.equal(await s.send('收尾',()=>assert.fail(),{outputSchema:schema}),'{"ok":"已整理"}');
    await assert.rejects(s.send('验证',undefined,{outputSchema:schema}),/有效的结构化/);assert.equal(n,3);
  }finally{await s.close();}
  assert.equal(fake.requests.filter(x=>x[0]==='session/new').length,1);assert.ok(fake.closed);
});
test('有登记才提供档案 MCP，当前普通回合可读；不能传路径、在收尾或已中止后读取',async()=>{
  const args={topic:'身体',query:'作息'},name='ordo_read_profile';
  const entered=Promise.withResolvers(),resume=Promise.withResolvers();
  let turn=0,called=0;
  const fake=endpoint(async({p,server,send,allow})=>{
    const use=arguments_=>mcp(server,'tools/call',{name,arguments:arguments_});
    const permission=()=>allow('mcp_ordo_ordo_read_profile').outcome;
    if(++turn===1){
      assert.ok((await mcp(server,'tools/list',{})).tools.some(x=>x.name===name));
      assert.equal(permission(),'selected');
      assert.ok((await use({...args,path:'私档以外'})).isError);
      assert.ok((await use({topic:'其他'})).isError);
      assert.ok((await use({...args,id:'无效记录'})).isError);
      assert.match((await use(args)).content[0].text,/作息记载/);
      send('已结合本条谈话。');
    }else if(turn===2){
      assert.equal(permission(),'cancelled');assert.ok((await use(args)).isError);send('{"ok":"已整理"}');
    }else{
      entered.resolve();await resume.promise;
      assert.equal(permission(),'cancelled');assert.ok((await use(args)).isError);return {stopReason:'cancelled'};
    }
    return {stopReason:'end_turn'};
  });
  const s=await openAgySession({foreground:fixed,context:'自己的模块',readProfile:async a=>{
    called++;assert.deepEqual(a,args);return '仅这一条作息记载。';}},fake.make);
  try{
    assert.match(await s.send('想聊作息'),/本条/);
    await s.send('收尾',undefined,{outputSchema:schema,settling:true});
    const last=s.send('中止');await entered.promise;s.interrupt();resume.resolve();
    await assert.rejects(last,e=>e.code==='ORDO_TURN_INTERRUPTED');assert.equal(called,1);
  }finally{await s.close();}
});
test('agy 缺模型时停止；中止不创建替补会话或重发',async()=>{
  const bad=endpoint(()=>assert.fail(),{unlisted:true});
  await assert.rejects(openAgySession({foreground:fixed,context:''},bad.make),/未提供/);assert.ok(bad.closed);
  const ready=Promise.withResolvers(),answer=Promise.withResolvers(),fake=endpoint(()=>{ready.resolve();return answer.promise;});
  const s=await openAgySession({foreground:fixed,context:''},fake.make);
  try{const p=s.send('一轮');await ready.promise;s.interrupt();answer.resolve({stopReason:'cancelled'});
    await assert.rejects(p,e=>e.code==='ORDO_TURN_INTERRUPTED');assert.equal(fake.requests.filter(([k])=>k==='session/prompt').length,1);
  }finally{await s.close();}
});
test('手机/TUI 实际送到私域 ACP 的只有模块资料，Codex 选择、旧聊天与全局库存均不外发',()=>withWorkspace(async w=>{
  const dir=join(w,'modules/os'),token='不准发送的旧课表', ledger='只保存在电脑的档案标记',profile=join(w,'private.md');
  await writeFile(profile,ledger);
  await appendFile(join(dir,'module.yaml'),'foreground: {provider: agy, model: gemini-4-hydrogen-high, effort: high}\nprofile: '+JSON.stringify(profile)+'\n');
  const journal=createJournal(dir);await journal.finish(await journal.begin({text:token}),{text:'不应回放旧话。'});
  await writeFile(join(dir,'goal.md'),'# 情绪交流\n<!-- ORDO:GOAL_DIGEST_START -->\n做一个可靠的同伴。\n<!-- ORDO:GOAL_DIGEST_END -->');
  await mkdir(join(w,'global/skills'));await writeFile(join(w,'global/skills/engineering.md'), '绝不分享的全局 skill');
  const fake=endpoint(async({p,send,server})=>{
    const raw=p.prompt.map(x=>x.text??'').join('\n');for(const no of [ledger,token,'global/operator',profile,'Kernel Labs','测试焦点','绝不分享的全局 skill','测试规则','全局工程卫生'])assert.ok(!raw.includes(no),'发出了无关范围 '+no);
    if(raw.includes('"outputSchema"')||p.prompt.some(x=>x.text?.includes('本轮仅返回一个符合此 schema 的 JSON'))){send(nil);}
    else {assert.ok(raw.includes('做一个可靠的同伴'));assert.ok((await mcp(server,'tools/call',{name:'ordo_load_skill',arguments:{id:'engineering'}})).isError);
      send('先听你说。');}return {stopReason:'end_turn'};
  });
  const manual={model:'codex-handpicked',effort:'low'};
  const presenter=await createPresenter(w,{initialModule:'os',initialPreference:manual,refreshEvery:0,
    connect:async o=>{assert.equal(o.foreground.provider,'agy');return openAgySession(o,fake.make);},discover:()=>assert.fail('偷用了 Codex 目录')});
  const phone=bridge(presenter);
  try{
    assert.equal(phone.snapshot().provider,'agy');assert.ok(!phone.snapshot().modules.some(m=>m.status.includes('ORDO_M1')));
    const c=await phone.models();assert.equal(c.models.length,1);assert.equal(c.current.model,fixed.model);
    await phone.act({action:'setModel',model:fixed.model,effort:'high',revision:c.revision});
    await presenter.submit('我想聊聊');assert.ok(presenter.snapshot().entries.some(e=>e.type==='agent'&&e.text==='先听你说。'));
    await presenter.submit('/close');assert.ok(presenter.snapshot().notice.includes('1 轮'));assert.equal(fake.requests.filter(x=>x[0]==='session/new').length,1);
    await presenter.submit('/use ops');assert.deepEqual(presenter.snapshot().modelSettings,manual);
  }finally{phone.dispose();await presenter.shutdown();}
}));
