import { lstat, open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readArchiveFile } from './archive-files.js';
import { readEvolution } from './evolution-store.js';
import { methodView } from './change-view.js';

const clip = (value, limit = 360) => typeof value !== 'string' ? '' : value.length > limit ? value.slice(0,limit) + '…' : value;

// Receipt, not a reconstruction from today's manifest or the assistant's prose.
export function turnBasis(turn) {
  const delivered = new Set((turn.skills ?? []).map(s=>s.path));
  return {
    posture:turn.turnState ? {layer:clip(turn.turnState.layer,24),assumed:clip(turn.turnState.assumed,80),
      ...(turn.episode && {episode:{kind:clip(turn.episode.kind,24),reason:clip(turn.episode.reason,120)}})} : null,
    skills:(turn.skills ?? []).map(s=>({id:clip(s.id,100),version:clip(s.version,80)})),
    attachments:(turn.attachments ?? []).map(a=>clip(a.ref,100)).filter(Boolean),
    context:Array.isArray(turn.index?.context) ? turn.index.context.map(s=>clip(s,150)) : null,
    indexed:turn.index && Array.isArray(turn.index.skills) && Array.isArray(turn.index.resources)
      ? [...turn.index.skills.filter(path=>!delivered.has(path)).map(path=>'Skill · '+clip(path,180)),
        ...turn.index.resources.map(label=>'资料 · '+clip(label,180))] : null,
  };
}

function gaps(memory) {
  const rows=[];
  const block=/^<!-- ORDO:EXAM_GAP (\d{4}-\d\d-\d\d) (\S+)(?: requested=(\S+))? -->\n((?:- [^\n]+\n){1,3})<!-- \/ORDO:EXAM_GAP -->$/gmu;
  for (const m of (memory ?? '').replaceAll('\r\n','\n').matchAll(block)) {
    let topic,requestedTopic; try {topic=decodeURIComponent(m[2]);requestedTopic=m[3]&&decodeURIComponent(m[3]);} catch {continue;}
    rows.push({kind:'GAP',at:m[1],topic:clip(topic),...(requestedTopic && {requestedTopic:clip(requestedTopic,480)}),detail:clip(m[4].trim(),600),source:'memory.md'});
  }
  return rows.reverse();
}

export async function examPasses(directory,moduleId,{limit=20}={}) {
  const dir=join(directory,'evidence');
  const st=await lstat(dir).catch(err=>{if(err.code!=='ENOENT')throw err;});
  if(!st?.isDirectory())return [];
  const files=(await readdir(dir,{withFileTypes:true})).filter(f=>f.isFile() && /^\d{4}-\d\d-\d\d-.+\.md$/u.test(f.name))
    .map(f=>f.name).sort().reverse();
  const receipts=[];
  for(const name of files) {
    if(receipts.length===limit)break;
    const file=join(dir,name), entry=await lstat(file);
    if(!entry.isFile()||entry.nlink!==1||entry.size>64000)continue;
    const fd=await open(file,'r');
    try {
      const actual=await fd.stat();
      if(actual.dev!==entry.dev||actual.ino!==entry.ino||actual.size>64000)continue;
      const body=(await fd.readFile('utf8')).replaceAll('\r\n','\n');
      const m=/^# EXAM PASS · ([^\n]+)\n\n- Date: (\d{4}-\d\d-\d\d)\n- Module: ([^\n]+?) · [^\n]+\n- Elapsed: [^\n]+\n- Verdict: PASS\n(?:- Requested topic: ([^\n]+)\n)?\n## Summary\n([^\n]+)\n\n## Verified Points\n(- [^\n]+(?:\n- [^\n]+)*)\n?$/u.exec(body);
      if(m && m[3]===moduleId && name.startsWith(m[2]+'-'))receipts.push({kind:'PASS',at:m[2],topic:clip(m[1]),...(m[4] && {requestedTopic:clip(m[4],480)}),detail:clip(m[5]+'\n'+m[6],900),source:'evidence/'+name});
    }finally{await fd.close();}
  }
  return receipts;
}

export async function moduleLedger({id,directory}) {
  const [book,passes,memory]=await Promise.all([readEvolution(directory),examPasses(directory,id),readArchiveFile(directory,'memory.md')]);
  const changes=[...book.history,...(book.pending?[book.pending]:[])].filter(h=>h.file?.startsWith('skills/') || ['consolidation','global_promotion'].includes(h.kind)).slice(-12).reverse();
  return {methods:changes.map(methodView), evidence:[...passes,...gaps(memory)].sort((a,b)=>b.at.localeCompare(a.at)).slice(0,20)};
}
