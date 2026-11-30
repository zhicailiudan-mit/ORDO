import { lstat, readdir } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readArchiveFile, readGlobalArchiveFile } from './archive-files.js';
import { privateDirectory } from './memory-topics.js';
import { splitMemory, verifiedHistory } from './dream-consolidation.js';
import { readModule } from './modules.js';

const string = maxLength => ({type:'string',minLength:1,maxLength});
const object = properties => ({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
export const globalPromotionSchema = object({kind:{type:'string',enum:['cognition','behavior']},
  when:string(160),structure:string(220),whenNot:string(160),reason:string(480),peerModule:string(64),peerQuote:string(360),
  evidence:{type:'array',minItems:1,maxItems:4,items:object({turn:string(100),role:{type:'string',enum:['user','assistant']},quote:string(640)})}});
const single = (value,max) => {
  if(typeof value!=='string' || !value.trim() || value.length>max ||
    /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(value)) throw Error('全局晋升需要有界单行文字。');
  return value.trim();
};
const quotation = (value,max) => {
  if(typeof value!=='string' || !value.trim() || value.length>max ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(value)) throw Error('全局晋升引文无效。');
  return value;
};
const lines = text => text.replace(/<!--[\s\S]*?-->/gu,'').split(/\r?\n/u).filter(l=>l.trim());
const normalize = text => text.replace(/[\s\p{P}]/gu,'');
async function peerMemory(workspace,id,current) {
  if(typeof id!=='string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(id) || id===current || id==='evolution')
    throw Error('全局晋升必须引用另一非私域工程模块。');
  const directory=join(workspace,'modules',id);
  if(!(await lstat(directory)).isDirectory() || await privateDirectory(directory)) throw Error('全局晋升不能引用私域模块。');
  if(!await readModule(directory)) throw Error('全局晋升同侪不是已登记工程模块。');
  return splitMemory(await readArchiveFile(directory,'memory.md')).ordinary;
}
export async function globalReferences(workspace,directory,{after}={}) {
  if(await privateDirectory(directory)) return {peerModules:[],globalMemory:null};
  const peerModules=[];
  const sorted=(await readdir(join(workspace,'modules'),{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name));
  const position=after ? sorted.findIndex(e=>e.name===after)+1 : 0;
  const ordered=position>0 ? [...sorted.slice(position),...sorted.slice(0,position)] : sorted;
  let nextPeer=after ?? null;
  for(const entry of ordered) {
    if(!entry.isDirectory() || entry.name===basename(directory) || entry.name==='evolution') continue;
    try {
      const ordinary=await peerMemory(workspace,entry.name,basename(directory));
      const memory=lines(ordinary).slice(0,24).join('\n');
      if(memory) {peerModules.push({id:entry.name,memory});nextPeer=entry.name;}
      if(peerModules.length===8) break;
    } catch { continue; } // An unreadable peer is excluded, never a reason to fail the current module.
  }
  return {peerModules,globalMemory:await readGlobalArchiveFile(workspace,'memory.md'),nextPeer};
}
export async function verifyGlobalSource(workspace,directory,proposal) {
  if(await privateDirectory(directory))throw Error('原模块已转为私域，全局提案不可再发布。');
  const source=await peerMemory(workspace,proposal.peerModule,basename(directory));
  if(!source.includes(proposal.peerQuote))throw Error('同侪来源已变化，请重新核对全局提案。');
}
export function appendGlobal(before,block) {
  const ordinary=before ?? '';
  const structures=block.split(/\r?\n/u).filter(l=>/Structure[：:]/u.test(l));
  if(normalize(ordinary).includes(normalize(block)) || structures.some(l=>normalize(ordinary).includes(normalize(l))))
    throw Error('全局记忆已有相同规则，不重复晋升。');
  const eol=ordinary.includes('\r\n')?'\r\n':'\n';
  const after=ordinary+(ordinary && !ordinary.endsWith('\n')?eol:'')+block.replace(/\r?\n/gu,eol)+eol;
  if(lines(after).length>35) throw Error('全局核心记忆有效非空行最多35行。');
  return after;
}
export async function buildGlobalPromotion({workspace,directory,draft,turns,book,globalBefore}) {
  if(await privateDirectory(directory)) throw Error('私人模块 globalPromotion 必须为 null。');
  if(!['cognition','behavior'].includes(draft.kind)) throw Error('未知全局晋升类型。');
  const when=single(draft.when,160),structure=single(draft.structure,220),whenNot=single(draft.whenNot,160);
  const reason=single(draft.reason,480),peerModule=single(draft.peerModule,64),peerQuote=quotation(draft.peerQuote,360);
  const ordinary=await peerMemory(workspace,peerModule,basename(directory));
  if(!ordinary.includes(peerQuote)) throw Error('同侪引文不是该工程模块普通记忆中的逐字原句。');
  if(!/不|勿|禁止|免|仅|除外|停止|不得|避免|不能|无需|别/u.test(whenNot)) throw Error('全局晋升缺少明确否定边界。');
  const concrete=structure.replace(/第一性原理思维|系统性思维|第一性原理|系统思维|全面思考|深入思考|灵活运用|提高效率|解决问题|保持严谨|坚持|采用|运用|思维|方法|进行|做到|通过|来|的|和|与|以|要|应|[\s\p{P}]/gu,'');
  if(concrete.length<4 || !/对象|状态|输入|输出|证据|边界|条件|步骤|因果|比较|核对|识别|验证|拆分|记录|区分|追踪|检查/u.test(concrete))
    throw Error('全局晋升不能是空泛口号，须给具体认知结构或行为校准动作。');
  if(!Array.isArray(draft.evidence) || !draft.evidence.length || draft.evidence.length>4) throw Error('全局晋升需要1～4条本模块真实引文。');
  const history=verifiedHistory(book);let fresh=false;
  const evidence=draft.evidence.map(r=>{
    const turn=single(r?.turn,100),quote=quotation(r?.quote,640),role=r.role;
    if(!['user','assistant'].includes(role)) throw Error('全局晋升引文角色无效。');
    const current=turns.find(t=>t.id===turn && t[role]?.includes(quote));
    if(!current && !history.some(e=>e.turn===turn && e.role===role && e.quote.includes(quote))) throw Error('全局晋升找不到本模块逐字原话。');
    fresh ||= Boolean(current);
    return {turn,role,quote,...(current?.modelRun && {modelRun:current.modelRun})};
  });
  if(!fresh) throw Error('全局晋升至少需要一条本场 freshTurns 引文。');
  const insert=`- ${draft.kind==='cognition'?'认知':'行为'} When：${when}\n  Structure：${structure}\n  When NOT：${whenNot}`;
  return {id:randomUUID(),scope:'global',file:'global/memory.md',kind:'global_promotion',promotionKind:draft.kind,
    peerModule,peerQuote,before:globalBefore,after:appendGlobal(globalBefore,insert),remove:'',insert,reason,
    expected:'跨领域遇到相同情境时按此结构行动，否定边界外不套用。',evidence};
}
