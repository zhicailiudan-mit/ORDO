import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, openSync, closeSync, unlinkSync, appendFileSync } from 'node:fs';
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { createDialogue } from '../src/core/dialogue.js';
import { readModule, isPrivateModule } from '../src/core/modules.js';
import { loadModuleContext } from '../src/core/context.js';
import { readJournal } from '../src/core/session-log.js';
import { readEvolution } from '../src/core/evolution-store.js';
import { openCodexSession } from '../src/adapters/codex-session.js';
import { openCodexRpc } from '../src/adapters/codex-rpc.js';

const questions = {
  design: '结合我的模块目标，继续讲讲并发。',
  local: 'virtio 块设备协议里的状态字节为什么存在？它必须单独占一个描述符吗？请只解释这个局部问题。',
};
const optionalText = path => readFile(path,'utf8').catch(e=>e.code==='ENOENT'?'':Promise.reject(e));

// One explicitly selected step per run. Paid reservations survive failures and reruns.
// The authorized source is frozen once and is never modified by this test.
test('真实 OS 记忆验证：逐步真实 Steward 回放与同配置 Actor 对照', {
  skip:process.env.ORDO_CODEX_REAL_MEMORY!=='1', timeout:300000,
}, async t=>{
  const budget=process.env.ORDO_CODEX_MEMORY_BUDGET,source=process.env.ORDO_CODEX_OS_SOURCE;
  const step=process.env.ORDO_CODEX_MEMORY_STEP,base=process.env.ORDO_CODEX_MEMORY_BASE || null;
  assert.ok(budget && isAbsolute(budget) && source && isAbsolute(source),'必须显式指定预算账本和获准的 OS 来源绝对路径');
  assert.match(step,/^(?:extract-(?:object|design)(?:-repair(?:-\d+)?)?|probe-(?:before|after)-(?:design|local))$/u);
  const lock=budget+'.lock';closeSync(openSync(lock,'wx'));
  let workspace,session,data;
  const artifact=budget+'.case.json',snapshot=budget+'.source';
  const flush=()=>writeFileSync(artifact,JSON.stringify(data,null,2));
  try {
    try {writeFileSync(budget,'',{flag:'wx'});}catch(e){if(e.code!=='EEXIST')throw e;}
    try {data=JSON.parse(readFileSync(artifact,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
    if(!data) {
      const module=await readModule(source);assert.equal(isPrivateModule(module),false,'私域不能进入工程记忆验证');
      await mkdir(snapshot,{recursive:true});
      for(const key of ['memory.md','goal.md','state.md'])await writeFile(join(snapshot,key),await optionalText(join(source,key)));
      await writeFile(join(snapshot,'active.jsonl'),await readFile(join(source,'sessions/active.jsonl')));
      data={source:{moduleId:module.id,foreground:module.foreground || null},records:{}};flush();
    }
    const previous=data.records[step];
    assert.ok(!previous || previous.status==='error' && !previous.requests.length,'此步骤已有真实请求；不得无意重复付费');
    const record=data.records[step]={step,base,at:new Date().toISOString(),requests:[],events:[],
      ...(previous && {preflightErrors:[...(previous.preflightErrors ?? []),previous.error]})};flush();
    const reserve=(role,params)=>{
      const used=readFileSync(budget,'utf8').trim().split('\n').filter(Boolean).length;
      assert.ok(used<6,'本次授权累计六次已用尽，拒绝发送');
      appendFileSync(budget,JSON.stringify({number:used+1,step,role,model:params.model,effort:params.effort,at:new Date().toISOString()})+'\n',{flush:true});
      record.requests.push({role,model:params.model,effort:params.effort,input:params.input});flush();
      console.log(`真实调用 ${used+1}/6 · ${step} · ${role}`);
    };
    const connect=options=>openCodexSession(options,async(directory,notify,fail,tool)=>{
      let rpc;
      rpc=await openCodexRpc(directory,(method,event)=>{
        if(method==='model/rerouted')record.events.push({method,toModel:event.toModel});
        if(method==='error')record.events.push({method,message:event.message,willRetry:event.willRetry});
        if(method==='error' || method==='model/rerouted')flush();notify(method,event);
        if(method==='error' && event.willRetry) {
          fail(Error('真实验证遇到提供方重试，停止本次连接；不会自动重发。'));
          void rpc?.close();
        }
      },fail,tool);
      return {...rpc,async request(method,params){
        if(method==='turn/start')reserve(params.outputSchema?'Steward':'Actor',params);
        return rpc.request(method,params);
      }};
    });
    workspace=await mkdtemp(join(tmpdir(),'ordo-os-memory-live-'));
    const directory=join(workspace,'modules/os');
    await mkdir(join(directory,'sessions'),{recursive:true});await mkdir(join(workspace,'global'),{recursive:true});
    await writeFile(join(directory,'module.yaml'),'name: 操作系统学习\nrecipe: study\nengine: codex\n');
    await writeFile(join(workspace,'global/operator.md'),'用中文自然回答；当前仅讨论知识，不执行外部命令或改写资料。');
    await writeFile(join(workspace,'global/focus.md'),'');await writeFile(join(workspace,'global/hygiene.md'),'# 工程卫生\n无待核对样本。\n');
    await writeFile(join(workspace,'global/incidents.json'),'[]\n');
    const sourceLog=join(workspace,'source');await mkdir(join(sourceLog,'sessions'),{recursive:true});
    const bytes=await readFile(join(snapshot,'active.jsonl'));await writeFile(join(sourceLog,'sessions/active.jsonl'),bytes);
    const {turns}=await readJournal(sourceLog);record.corpusTurns=turns.length;
    const extraction=step.startsWith('extract-'),index=step.startsWith('extract-object')?57:72;
    const selected=turns[index];assert.ok(selected?.status==='complete' && selected.mode!=='EXAM');
    record.originTurnId=extraction?selected.id:null;
    const memory=base?data.records[base]?.memoryAfter:await readFile(join(snapshot,'memory.md'),'utf8');
    if(base)assert.equal(data.records[base]?.published,true,'后测只能使用真实发布成功的归并结果');
    if(step.startsWith('probe-before-'))assert.equal(base,null,'前测必须使用冻结的原始记忆');
    if(step.startsWith('probe-after-'))assert.ok(base,'后测必须指定已发布的提炼结果');
    assert.equal(typeof memory,'string','指定的前一步没有可用记忆');record.memoryBefore=memory;
    await writeFile(join(directory,'memory.md'),memory);
    for(const key of ['state.md','goal.md'])await writeFile(join(directory,key),await readFile(join(snapshot,key)));
    if(extraction)await writeFile(join(directory,'sessions/active.jsonl'),bytes.subarray(0,turns[index-1].seq));
    const module=await readModule(directory),context=await loadModuleContext(workspace,module,{managed:true});
    record.actorContext=context.context;record.stewardContext=context.stewardContext;flush();
    let rawSteward;
    const foreground=data.source.foreground || {};
    if(extraction) {
      const dialogue=createDialogue({workspace,directory,context:context.context,stewardContext:context.stewardContext,learning:true,
        connect:async options=>{
          session=await connect(options);
          return {close:()=>session.close(),refreshContext:next=>session.refreshContext(next),
            send:(_text,emit)=>{record.actorReplay={originTurnId:selected.id,text:selected.assistant};flush();emit(selected.assistant);return selected.assistant;},
            async steward(text,opts){
              record.stewardInput=text;flush();
              try {rawSteward=await session.steward(text,{...opts,model:foreground.model});record.rawSteward=rawSteward;flush();return rawSteward;}
              catch(error){record.stewardError=error.message;flush();throw error;}
            },
            steer:note=>{record.steer=note;flush();},
          };
        }});
      t.signal.addEventListener('abort',()=>void dialogue.close(),{once:true});
      try {const result=await dialogue.speak(selected.user,()=>{});record.notice=result.notice;record.answer=result.text;}
      finally {await dialogue.close();session=null;}
      record.memoryAfter=await optionalText(join(directory,'memory.md'));
      record.book=await readEvolution(directory);record.globalAfter=await optionalText(join(workspace,'global/memory.md'));
      record.published=record.book.history.some(h=>h.kind==='consolidation');
      record.status=record.stewardError?'error':'complete';flush();
      assert.ok(rawSteward,'必须取得真实 Steward 输出，而不是只留下完成的 Actor 回放');
      assert.equal(record.globalAfter,'','单模块不得写全局');
      if(step.startsWith('extract-object'))assert.equal(record.published,true,'对象形状反馈应归并旧经验，追加原话或无变化不算提炼通过');
    } else {
      const kind=step.endsWith('design')?'design':'local';record.question=questions[kind];flush();
      session=await connect({directory,context:context.context,policy:{restricted:true},evolvePaused:true});
      t.signal.addEventListener('abort',()=>void session?.close(),{once:true});
      record.answer=await session.send(record.question,()=>{},{model:foreground.model,effort:foreground.effort});
      record.status='complete';flush();assert.ok(record.answer.trim());
    }
    console.log(JSON.stringify({step,published:record.published,notice:record.notice,calls:record.requests.length,artifact}));
  } catch(error) {
    if(data?.records[step]){data.records[step].status='error';data.records[step].error=error.message;flush();}
    throw error;
  } finally {
    await session?.close();if(workspace)await rm(workspace,{recursive:true,force:true,maxRetries:5});unlinkSync(lock);
  }
});
