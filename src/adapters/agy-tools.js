import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { turnUpdateTool } from '../core/turn-update.js';
import { readMemoryTool } from '../core/memory-topics.js';

const file = fileURLToPath(import.meta.url);
const tools = [
  [turnUpdateTool.name,turnUpdateTool.description,turnUpdateTool.inputSchema.properties,turnUpdateTool.inputSchema.required],
  [readMemoryTool.name,readMemoryTool.description,readMemoryTool.inputSchema.properties,readMemoryTool.inputSchema.required],
  ['ordo_load_skill','获取本模块本轮实际要使用的一项 Skill 正文。',{id:{type:'string'}},['id']],
  ['ordo_note','method：方法信号。profile：拟记档案，text 必须是本轮用户原话，写入前由本人确认。',
    {kind:{type:'string',enum:['method','profile']},text:{type:'string',maxLength:360},
     topic:{type:'string',enum:['身体','心情','学业','生活']},corrects:{type:'string'}},['kind','text']],
  ['ordo_read_profile','查本模块档案中与交谈相关的少量有效记录；按主题，可加关键词或本主题记录 ID。只读，无须用户另行确认。',
    {topic:{type:'string',enum:['身体','心情','学业','生活']},query:{type:'string',maxLength:120},id:{type:'string',pattern:'^p-[a-f0-9]{8,12}$'}},['topic']],
];
export async function agyTools({loadSkill,recordNote,readProfile,readMemory,proposeUpdate,observe}) {
  const handlers={ordo_load_skill:loadSkill,ordo_note:recordNote,ordo_read_profile:readProfile,ordo_read_memory:readMemory,ordo_update:proposeUpdate};
  const key=randomBytes(32).toString('hex');
  const enabled=tools.filter(([name])=>typeof handlers[name]==='function');
  const names=enabled.map(([name])=>name);
  if(!enabled.length) return {names,servers:[],close:()=>{}};
  const server=createServer(async(req,res)=>{
    let report, label;
    try {
      if(req.method!=='POST'||req.url!=='/'||req.headers.authorization!=='Bearer '+key) {res.writeHead(403).end();return;}
      let size=0;const parts=[];
      for await(const part of req){if((size+=part.length)>64*1024) throw Error();parts.push(part);}
      const {name,arguments:args}=JSON.parse(Buffer.concat(parts).toString());
      const entry=enabled.find(([id])=>id===name);
      if(!entry||!args||typeof args!=='object') throw Error();
      label=name;report=observe?.();
      delete args.toolSummary; // ACP may supply this one display-only field.
      if(name!=='ordo_update' && (!entry[3].every(k=>typeof args[k]==='string'&&args[k].trim())||
        Object.keys(args).some(k=>{
          if(!Object.hasOwn(entry[2],k)||typeof args[k]!=='string')return true;
          const field=entry[2][k];
          return args[k].length>(field.maxLength??360)||field.enum&&!field.enum.includes(args[k])||field.pattern&&!new RegExp(field.pattern,'u').test(args[k]);
        }))) throw Error();
      const text=String(await handlers[name](name==='ordo_load_skill'?args.id:args)??'已记录候选。');
      res.end(JSON.stringify({content:[{type:'text',text}]}));
      report?.({kind:'tool',label,text});
    }catch {
      const text='此模块、工具参数或当前回合不允许该操作。';
      res.writeHead(400).end(JSON.stringify({isError:true,content:[{type:'text',text}]}));
      report?.({kind:'tool',label,text});
    }
  });
  try {
    await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
    return {names,servers:[{name:'ordo',command:process.execPath,args:[file],env:[
      {name:'ORDO_ACP_TOOLS',value:names.join(',')},{name:'ORDO_ACP_URL',value:'http://127.0.0.1:'+server.address().port},
      {name:'ORDO_ACP_AUTH',value:key}]}],close(){server.closeAllConnections();return new Promise(ok=>server.close(ok));}};
  }catch (err){server.close();throw err;}
}
// Stdio MCP companion for ACP v1 implementations that don't advertise HTTP MCP.
// It knows no workspace path, has no generic file/command tools and returns through the active Core.
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const list=tools.filter(([name])=>(process.env.ORDO_ACP_TOOLS??'').split(',').includes(name));
  for await(const line of createInterface({input:process.stdin})){
    let id;try{
      const req=JSON.parse(line);id=req.id;if(id===undefined) continue;
      let result;
      if(req.method==='initialize')result={protocolVersion:req.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'ordo',version:'1'}};
      else if(req.method==='ping')result={};
      else if(req.method==='tools/list')result={tools:list.map(([name,description,properties,required])=>({name,description,
        _meta:{'antigravity/alwaysLoad':true},inputSchema:{type:'object',properties,required,additionalProperties:false}}))};
      else if(req.method==='tools/call'){
        const r=await fetch(process.env.ORDO_ACP_URL,{method:'POST',headers:{authorization:'Bearer '+process.env.ORDO_ACP_AUTH},body:JSON.stringify(req.params)});
        result=await r.json();
      } else throw Error();
      process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n');
    }catch {if(id!==undefined) process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,error:{code:-32601,message:'Operation unavailable'}})+'\n');}
  }
}
