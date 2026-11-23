import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

const file = fileURLToPath(import.meta.url);
const tools = [
  ['ordo_load_skill','获取本模块本轮实际要使用的一项 Skill 正文。',{id:{type:'string'}},['id']],
  ['ordo_note','method：方法信号。profile：拟记档案。profile_read：按 topic 提议查阅，text 必须是本轮用户原话；只给用户预览，确认后才收取资料。不直接读写文件。',
    {kind:{type:'string',enum:['method','profile','profile_read']},text:{type:'string',maxLength:360},
     topic:{type:'string',enum:['身体','心情','学业','生活']},corrects:{type:'string'}},['kind','text']],
];
export async function agyTools({loadSkill,recordNote}) {
  const handlers={ordo_load_skill:loadSkill,ordo_note:recordNote};
  const key=randomBytes(32).toString('hex');
  const enabled=tools.filter(([name])=>typeof handlers[name]==='function');
  if(!enabled.length) return {servers:[],close:()=>{}};
  const server=createServer(async(req,res)=>{
    try {
      if(req.method!=='POST'||req.url!=='/'||req.headers.authorization!=='Bearer '+key) {res.writeHead(403).end();return;}
      let size=0;const parts=[];
      for await(const part of req){if((size+=part.length)>4096) throw Error();parts.push(part);}
      const {name,arguments:args}=JSON.parse(Buffer.concat(parts).toString());
      const entry=enabled.find(([id])=>id===name);
      if(!entry||!args||typeof args!=='object') throw Error();
      delete args.toolSummary; // ACP may supply this one display-only field.
      if(!entry[3].every(k=>typeof args[k]==='string'&&args[k].trim())||
        Object.keys(args).some(k=>!Object.hasOwn(entry[2],k)||typeof args[k]!=='string'||args[k].length>360||
          entry[2][k].enum&&!entry[2][k].enum.includes(args[k]))) throw Error();
      const text=await handlers[name](name==='ordo_load_skill'?args.id:args);
      res.end(JSON.stringify({content:[{type:'text',text:String(text??'已记录候选。')}]}));
    }catch {res.writeHead(400).end(JSON.stringify({isError:true,content:[{type:'text',text:'此模块、工具参数或当前回合不允许该操作。'}]}));}
  });
  try {
    await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
    return {servers:[{name:'ordo',command:process.execPath,args:[file],env:[
      {name:'ORDO_ACP_TOOLS',value:enabled.map(([name])=>name).join(',')},{name:'ORDO_ACP_URL',value:'http://127.0.0.1:'+server.address().port},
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
