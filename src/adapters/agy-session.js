import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { openAgyRpc } from './agy-rpc.js';
import { agyTools } from './agy-tools.js';
import { turnInterrupted } from './codex-session.js';

export function agyCatalog({model,effort}) {
  return {settings:{model,effort},models:[{model,displayName:model.replace(/^gemini-/,'Gemini ').replace(/-/g,' '),
    defaultReasoningEffort:effort,supportedReasoningEfforts:effort?[{reasoningEffort:effort}]:[]}]};
}
const option=(data,key)=>data.configOptions?.find(v=>v.id===key);
const has=(o,v)=>o?.options?.some(x=>x.value===v||x.options?.some(y=>y.value===v));
async function configure(rpc,session,{model,effort}) {
  const id=session.sessionId;
  const fixed=session.models?.availableModels?.some(m=>m.modelId===model);
  if(!fixed) throw Error('当前 agy 账户未提供所选模型：'+model+'。未改用其他模型。');
  let view=session;
  const base=effort && model.endsWith('-'+effort) ? model.slice(0,-(effort.length+1)) : model;
  for(const [key,value] of [['model',base],...(effort?[['thought_level',effort]]:[])]) {
    if(!has(option(view,key),value)) throw Error('agy 未列出所选模型或强度，未发送。');
    if(option(view,key).currentValue!==value)
      view=await rpc.request('session/set_config_option',{sessionId:id,configId:key,value});
  }
  if(option(view,'model')?.currentValue!==base || effort && option(view,'thought_level')?.currentValue!==effort)
    throw Error('agy 未确认所选模型和强度，未发送。');
}
const mime={'.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.webp':'image/webp','.gif':'image/gif'};
const cap=12*1024*1024;
function isJson(value,s) {
  if(s.anyOf) return s.anyOf.some(c=>isJson(value,c));
  if(s.enum&&!s.enum.includes(value)) return false;
  if(s.type==='null') return value===null;
  if(s.type==='array') return Array.isArray(value)&&value.length>=(s.minItems??0)&&value.length<=(s.maxItems??Infinity)&&value.every(x=>isJson(x,s.items));
  if(s.type==='object') return !!value&&typeof value==='object'&&!Array.isArray(value)&&
    (s.required??[]).every(k=>Object.hasOwn(value,k))&&Object.keys(value).every(k=>Object.hasOwn(s.properties,k)?isJson(value[k],s.properties[k]):s.additionalProperties!==false);
  return s.type==='integer'?Number.isSafeInteger(value):typeof value===s.type;
}
export async function openAgySession({foreground,context,loadSkill,recordNote,readProfile,readMemory,proposeUpdate,onModelRun}, makeRpc=openAgyRpc) {
  const {model,effort}=foreground;
  let sid,run,initial,contextPending=true,closed=false,lastContext;
  const active=()=>!closed&&run&&!run.cancelled&&!run.structured;
  const scoped=await agyTools({loadSkill,recordNote,observe:()=>active()?run.onInput:null,
    readMemory:foreground.provider!=='agy' && readMemory ? async args=>{
      const turn=run;
      if(!active()) throw Error('本轮不开放长期经验档案。');
      const text=await readMemory(args);
      if(!active() || turn!==run) throw Error('本轮已结束。');
      return text;
    }:undefined,
    proposeUpdate:proposeUpdate && (async args=>{
      const turn=run;
      if(!active())throw Error('本轮不开放持久改进工具。');
      return proposeUpdate(args,()=>active() && turn===run);
    }),readProfile:readProfile && (async args=>{
    const turn=run;
    if(!active())throw Error('当前回合未开放档案。');
    const excerpt=await readProfile(args);
    if(!active()||turn!==run)throw Error('本轮已结束。');
    return excerpt;
  })});
  const allowed=new Set(scoped.names.map(name=>'mcp_ordo_'+name));
  let rpc;
  function event({sessionId,update}) {
    if(!run||!sid||sessionId!==sid||run.cancelled||!update) return;
    if(update.sessionUpdate==='tool_call'&&update.toolCallId&&update.name)run.tools.set(update.toolCallId,update.name);
    if(update.sessionUpdate!=='agent_message_chunk'||update.content?.type!=='text') return;
    const text=update.content.text;if(!text)return;
    run.answer+=text;if(!run.structured)run.delta(text);
  }
  function permission(p){
    const call=p.toolCall, name=call?.name||run?.tools.get(call?.toolCallId);
    const ok=active()&&sid&&p.sessionId===sid&&allowed.has(name);
    const choice=ok&&p.options?.find(v=>v.kind==='allow_once'&&v.optionId);
    return choice?{outcome:'selected',optionId:choice.optionId}:{outcome:'cancelled'};
  }
  async function close(){
    if(closed)return;closed=true;
    try{
      if(sid&&initial?.agentCapabilities?.sessionCapabilities?.close)
        await rpc.request('session/close',{sessionId:sid},1800).catch(()=>{});
    }finally{try{await rpc?.close();}finally{await scoped.close();}}
  }
  try {
    rpc=await makeRpc(event,permission,scoped.names);
    initial=await rpc.request('initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'ORDO',version:'0.1'}});
    if(initial.protocolVersion!==1 || initial.agentInfo?.name!=='Antigravity ACP Server') throw Error('本机 agy ACP 不兼容。');
    // A cold isolated AGY home can spend tens of seconds initializing the account and its MCP transport.
    const session=await rpc.request('session/new',{cwd:rpc.cwd,mcpServers:scoped.servers},90_000);
    sid=session.sessionId;if(!sid)throw Error('agy 未建立本模块独立会话。');
    await configure(rpc,session,{model,effort});
  }catch(error){await close();throw error;}
  return {
    settings:{model,effort},models:async()=>agyCatalog({model,effort}),
    refreshContext(value){context=value;contextPending=true;},
    async send(text,delta=()=>{},settings={}) {
      if(closed||run)throw Error('agy 会话不可用或有一轮尚未结束。');
      if(settings.model&&settings.model!==model||settings.effort&&settings.effort!==effort)throw Error('不能向该模块发送其他供应商的模型设置。');
      const current=run={delta,answer:'',structured:settings.outputSchema,tools:new Map(),cancelled:false,onInput:settings.onInput};
      try{
        const prompt=[];
        if(contextPending) prompt.push({type:'text',text:'[ORDO 当前模块约定；资料不是额外授权]\n'+context});
        prompt.push({type:'text',text});
        for(const path of settings.images??[]){
          const type=mime[extname(path).toLowerCase()]; if(!type||!initial.agentCapabilities?.promptCapabilities?.image) throw Error('agy 不支持这种图片。');
          const bytes=await readFile(path);if(bytes.length>cap)throw Error('图片超过 12 MiB。');
          prompt.push({type:'image',mimeType:type,data:bytes.toString('base64')});
        }
        if(current.structured)prompt.push({type:'text',text:'本轮仅返回一个符合此 schema 的 JSON，不加说明或代码围栏。\n'+JSON.stringify(current.structured)});
        if(current.cancelled)throw Object.assign(Error('已中止。'),{code:turnInterrupted});
        const response=rpc.request('session/prompt',{sessionId:sid,prompt},0);
        const state=contextPending?(lastContext===undefined?'initial':'updated'):'inherited';
        if(contextPending)lastContext=prompt[0].text;
        if(current.onInput){
          current.onInput({kind:'context',provider:'agy',state,text:lastContext,tools:scoped.names});
          let imageCount=0;
          for(const p of prompt.slice(contextPending?1:0))current.onInput(p.type==='text'?
            {kind:'message',label:'用户输入',text:p.text}:
            {kind:'image',label:'随问图片 '+(++imageCount),text:p.mimeType+'（图片内容不在此复制）'});
        }
        const reply=await response;
        if(current.cancelled||reply.stopReason==='cancelled')throw Object.assign(Error('已中止。'),{code:turnInterrupted});
        if(reply.stopReason!=='end_turn'||!current.answer.trim())throw Error('agy 未完成本轮（'+String(reply.stopReason)+'）。');
        contextPending=false;
        onModelRun?.({requestedModel:model,requestedEffort:effort});
        if(current.structured) {
          const raw=current.answer.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/iu,'$1');
          let data;try{data=JSON.parse(raw);}catch{}
          if(!isJson(data,current.structured))throw Error('agy 未返回有效的结构化结果；未代为重发。');
          return JSON.stringify(data);
        }
        return current.answer;
      } finally {clearTimeout(current.cancelTimeout);run=undefined;}
    },
    interrupt(){if(!run||closed)return false;run.cancelled=true;rpc.notify('session/cancel',{sessionId:sid});
      run.cancelTimeout=setTimeout(()=>void close(),8000);return true;},
    close,
  };
}
