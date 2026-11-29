import { lstat, readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { parse } from 'yaml';
import { randomUUID } from 'node:crypto';
import { readArchiveFile, topicFile } from './archive-files.js';
import { isPrivateModule } from './modules.js';

const string = maxLength => ({type:'string',minLength:1,maxLength});
const object = properties => ({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const array = (items,minItems,maxItems) => ({type:'array',items,minItems,maxItems});
const ref = object({turn:string(100),role:{type:'string',enum:['user','assistant']},quote:string(640)});
export const topicArchivesSchema = array(object({topic:string(48),title:string(80),
  entries:array(object({summary:string(360),evidence:array(ref,1,3)}),1,4)}),0,3);
export const readMemoryTool = {type:'function',name:'ordo_read_memory',deferLoading:false,
  description:'按目录主题读取本模块长期经验档案；仅普通工程对话可用，EXAM 禁用。',
  inputSchema:object({topic:{...string(48),pattern:'^[a-z0-9][a-z0-9-]{0,47}$'}})};

const single = (value,max) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max ||
    /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(value)) throw Error('主题档案需要有界单行文字。');
  return value.trim();
};
const quotation = (value,max) => {
  if(typeof value!=='string' || !value.trim() || value.length>max ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(value)) throw Error('主题档案引文无效。');
  return value;
};
export async function privateDirectory(directory) {
  return isPrivateModule({...parse(await readFile(join(directory,'module.yaml'),'utf8')),id:basename(directory)});
}
export async function memoryTopics(directory) {
  if (await privateDirectory(directory)) return [];
  const root=join(directory,'memory');
  const stat=await lstat(root).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
  if (!stat) return [];
  if (!stat.isDirectory()) throw Error('memory 必须是模块内的普通目录。');
  const topics=[];
  for (const name of (await readdir(root)).sort()) {
    if (!name.endsWith('.md')) continue;
    const topic=name.slice(0,-3);
    try {topicFile(topic);} catch {continue;}
    const text=await readArchiveFile(directory,topicFile(topic));
    const title=/^# ([^\r\n]+)(?:\r?\n|$)/u.exec(text ?? '')?.[1]?.trim();
    topics.push({topic,title:title ? single(title.slice(0,80),80) : topic});
    if (topics.length===30) break;
  }
  return topics;
}
export async function readMemoryTopic(directory, args, {mode='EXPLORE',privateModule=false} = {}) {
  if (mode==='EXAM' || privateModule || await privateDirectory(directory)) throw Error('本轮不开放长期经验档案。');
  if (!args || Object.keys(args).length!==1) throw Error('只接受 topic。');
  const file=topicFile(args.topic), text=await readArchiveFile(directory,file);
  if (text===null) throw Error('本模块没有此长期主题。');
  return '['+file+']\n'+text;
}
export async function archiveTopics(directory, drafts, turns) {
  if (!Array.isArray(drafts) || drafts.length>3) throw Error('最多归档三个长期主题。');
  if (await privateDirectory(directory)) {
    if(drafts.length) throw Error('私人模块不启用工程主题档案。');
    return [];
  }
  const changes=[], seen=new Set();
  for (const draft of drafts) {
    const file=topicFile(draft.topic), title=single(draft.title,80);
    if(seen.has(file)) throw Error('同一主题只能归档一次。');
    seen.add(file);
    if(!Array.isArray(draft.entries) || !draft.entries.length || draft.entries.length>4) throw Error('主题条目数量无效。');
    const before=await readArchiveFile(directory,file), additions=[], evidence=[];
    const summaries=new Set((before ?? '').split(/\r?\n/u).map(l=>l.replace(/^- \[\d{4}-\d{2}-\d{2}\] /u,'')));
    for (const entry of draft.entries) {
      const summary=single(entry.summary,360);
      if (!Array.isArray(entry.evidence) || !entry.evidence.length || entry.evidence.length>3) throw Error('主题档案缺少真实引文。');
      for (const r of entry.evidence) {
        const quote=quotation(r?.quote,640);
        if(!['user','assistant'].includes(r.role) || !turns.some(t=>t.id===r.turn && t[r.role]?.includes(quote)))
          throw Error('主题档案引文必须来自本场真实逐字原话。');
        evidence.push({turn:r.turn,role:r.role,quote});
      }
      if(!summaries.has(summary)) {summaries.add(summary);additions.push('- ['+new Date().toISOString().slice(0,10)+'] '+summary);}
    }
    if(!additions.length) continue;
    const eol=before?.includes('\r\n')?'\r\n':'\n';
    const after=(before ?? '# '+title+eol)+(before && !before.endsWith('\n')?eol:'')+additions.join(eol)+eol;
    const history={id:randomUUID(),file,kind:'topic_archive',decision:'accepted',auto:true,before,after,
      remove:'',insert:additions.join(eol),reason:'本场长期踩坑与架构决定归档。',evidence,acceptedAt:new Date().toISOString()};
    changes.push({file,before,after,evidence,history});
  }
  return changes;
}
