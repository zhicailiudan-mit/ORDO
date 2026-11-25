import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';

// Hierarchy is containment, not a dependency graph. Every displayed requirement keeps its source line.
const phase = /^(Phase\s*\d+|Stage\s*\d+|第[一二三四五六七八九十百零〇\d]+阶段|阶段\s*[一二三四五六七八九十百零〇\d]+)(?=$|[\s:：.、–—-])[\s:：.、–—-]*(.*)$/iu;
const ref = n => 'goal.md:' + n;
const normal = s => String(s ?? '').trim().replace(/[。．.]$/u,'').trim().toLowerCase();
const item = row => ({text:row.text, ref:ref(row.n)});
const id = row => 'L' + row.n;
function sectionType(text) {
  if (/禁考|不要求|可略读|可跳过|选学|暂缓|anti[- ]?goals?|out of scope/iu.test(text)) return 'limits';
  if (/验收|考核标准|通过标准|完成标准|acceptance|success criteria/iu.test(text)) return 'criteria';
  if (/参考资料|参考书|学习资料|resources|references/iu.test(text)) return 'resources';
  if (/学习任务|工程任务|研究重点|学习内容|任务清单|任务$|topics|tasks/iu.test(text)) return 'tasks';
  if (/目标$|objectives?$|goals?$/iu.test(text)) return 'aim';
  return '';
}
function scan(source) {
  let fence, comment=false, digest=false;
  const rows=[];
  for (const [i,value] of source.split(/\r\n?|\n/u).entries()) {
    const raw=value.trim();
    if (fence) {if(raw[0]===fence[0] && raw.length>=fence.length && /^(`+|~+)$/u.test(raw))fence=null;continue;}
    if (comment) {comment=!raw.includes('-->');continue;}
    if (raw.startsWith('<!--')) {
      if(raw==='<!-- ORDO:GOAL_DIGEST_START -->')digest=true;
      if(raw==='<!-- ORDO:GOAL_DIGEST_END -->')digest=false;
      comment=!raw.includes('-->');continue;
    }
    if(digest || !raw || /^(?:-{3,}|\*{3,}|_{3,})$/u.test(raw))continue;
    const boundary=/^ {0,3}(`{3,}|~{3,})/u.exec(value);
    if(boundary){fence=boundary[1];continue;}
    if (/^ {4}|^\t/u.test(value) && !/^\s*[-*+]\s/u.test(value))continue;
    const heading=/^ {0,3}(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/u.exec(value);
    const bold=/^\*\*([^*]+?)[:：]?\*\*[:：]?$/u.exec(raw);
    const bullet=/^(?:[-*+]\s+|\d+[.)、]\s*)(.+)$/u.exec(raw);
    const text=(heading?.[2] ?? bold?.[1] ?? bullet?.[1] ?? raw).trim();
    rows.push({n:i+1,text,depth:heading?.[1].length ?? 0,label:Boolean(bold),bullet:Boolean(bullet)});
  }
  return rows;
}
const crossStage = /(?:阶段|次序|顺序|路线).{0,10}(?:交叉|并行|不必线性|不要求严格线性|不分先后)/u;
const boundNote = /^(?:不要求|不必|不考|禁考|可以跳过|可暂缓|按需|无需|未要求)/u;
const priority = /^P[0-2]\s*[:：]/iu;
function group(rows, i, isPhase, bound) {
  const h=rows[i], tag=isPhase && phase.exec(h.text), body=[];
  for(let j=i+1;j<rows.length && (!rows[j].depth || rows[j].depth>h.depth);j++)body.push(rows[j]);
  const sub=tag && body[0]?.n===h.n+1 && body[0]?.depth===h.depth+1 && !sectionType(body[0].text) &&
    /[a-z]/iu.test(tag[2]) && !/\p{Script=Han}/u.test(tag[2]) && /\p{Script=Han}/u.test(body[0].text) &&
    body[1] && sectionType(body[1].text)==='aim' ? body.shift():null;
  const title=bound.text(sub?.text || tag?.[2] || h.text,240), label=tag?.[1] || '';
  const stage={id:h.synthetic?'root':id(h),title,label,ref:ref(h.n),aim:'',aimRef:null,examTopic:title,topics:[],criteria:[],limits:[]};
  const taskSection=body.some(r=>(r.label || r.depth) && sectionType(r.text)==='tasks');
  let scope=h.synthetic?'':sectionType(h.text);
  for (const r of body) {
    if (r.depth || r.label) {
      scope=sectionType(r.text) || (r.label?'notes':'');
      if(scope || !r.depth)continue;
    }
    const val=bound.text(r.text,400), line={text:val,ref:ref(r.n)};
    if (scope==='limits' || boundNote.test(r.text))bound.push(stage.limits,line,12);
    else if(scope==='criteria')bound.push(stage.criteria,line,20);
    else if((scope==='tasks' || (!scope || scope==='aim') && !taskSection) && (r.bullet || r.depth)) {
      const name=bound.text(r.text,180);
      bound.push(stage.topics,{id:id(r),title:name,ref:ref(r.n),examTopic:title+' / '+name},36);
    } else if(!stage.aim && (scope==='aim' || !scope)){stage.aim=val;stage.aimRef=line.ref;}
  }
  return stage;
}

// A question can cite a goal, but it is not an exam receipt. Resolve only explicitly paired
// title + source references on today's map. Keep no question text in the projection.
function citedNodes(nodes,turns) {
  const titles=new Map(),refs=new Map(),found=new Map();
  for(const n of nodes) {
    const t=normal(n.title);
    titles.set(t,(titles.get(t)??0)+1);
    refs.set(n.ref,n);
  }
  for(const {turnId,text} of turns.slice(-30)) {
    if(!turnId || typeof text!=='string')continue;
    const question=text.split(/(?:先略过|先跳过|暂(?:时)?(?:放下|放一放|略过|跳过)|暂放|暂缓)/u,1)[0];
    for(const m of question.matchAll(/[（(]\s*`?(goal\.md:[1-9]\d{0,6})`?\s*[)）]/gu)) {
      const n=refs.get(m[1]);if(!n || titles.get(normal(n.title))!==1)continue;
      const before=question.slice(Math.max(0,m.index-256),m.index).trimEnd().toLowerCase();
      const paired=[n.title.toLowerCase(),normal(n.title)].some(t=>before.endsWith('「'+t+'」') ||
        before.endsWith('['+t+']') || before.endsWith('`'+t+'`') ||
        (before.endsWith(t) && (!before.slice(0,-t.length) || /[\s，,：:；;]$/u.test(before.slice(0,-t.length)))));
      if(paired)found.set(n.id,turnId);
    }
  }
  return [...found].map(([nodeId,turnId])=>({nodeId,turnId}));
}

export function buildGoalMap(source,{checkpoint='',status='',evidence=[],discussions=[]}={}) {
  const rows=scan(source); if(!rows.length)return null;
  let truncated=false;
  const bound={text:(s,n)=>{if(s.length<=n)return s;truncated=true;return s.slice(0,n-1)+'…';},
    push:(arr,v,n)=>{if(arr.length<n)arr.push(v);else truncated=true;}};
  const headings=rows.filter(r=>r.depth), first=headings[0], phases=headings.filter(r=>phase.test(r.text));
  let anchors=phases;
  if(!anchors.length) {
    if(!first) {rows.unshift({n:rows[0].n,text:'学习目标',depth:1,synthetic:true});anchors=[rows[0]];}
    else {
      const shallow=headings.reduce((n,r)=>Math.min(n,r.depth),6), roots=headings.filter(r=>r.depth===shallow);
      const children=headings.filter(r=>r.depth>shallow);
      const childDepth=children.reduce((n,r)=>Math.min(n,r.depth),6);
      anchors=roots.length===1 && children.length ? children.filter(r=>r.depth===childDepth) : roots;
    }
  }
  const stages=[];
  for(const h of anchors) {
    if(stages.length===24){truncated=true;break;}
    const s=group(rows,rows.indexOf(h),Boolean(phases.length),bound);
    if(s.aim || s.topics.length || s.criteria.length || s.limits.length || phases.length)stages.push(s);
  }
  const guidance=[];
  let antiDepth=null, priorityDepth=null;
  for(const r of rows) {
    if(r.depth && antiDepth!==null && r.depth<=antiDepth)antiDepth=null;
    if(r.depth && priorityDepth!==null && r.depth<=priorityDepth)priorityDepth=null;
    if(r.depth && /优先级|priorit/iu.test(r.text))priorityDepth=r.depth;
    if(r.depth && sectionType(r.text)==='limits'){antiDepth=r.depth;continue;}
    if((priorityDepth!==null && priority.test(r.text)) || crossStage.test(r.text) || (antiDepth!==null && !r.depth && !r.label))
      bound.push(guidance,{text:bound.text(r.text,400),ref:ref(r.n)},16);
  }
  const named=rows.find(r=>/^\*\*(?:最终目标|总体目标|终局目标|目标)[:：]\*\*\s*\S/u.test(r.text));
  const purpose=named ? {...item(named),text:bound.text(named.text.replace(/^\*\*[^*]+\*\*\s*/u,''),400)} : null;
  const all=stages.flatMap(s=>[s,...s.topics]);
  function lookup(text,includeLabel=false) {
    const key=normal(text); if(!key)return null;
    const hits=all.filter(node=>[node.examTopic,node.title,...(includeLabel?[node.label,node.ref]:[])].some(v=>v&&normal(v)===key));
    return hits.length===1?hits[0].id:null;
  }
  // Show the checkpoint even when its prose cannot pin a unique node. Never match arbitrary substrings.
  const state=String(status).replace(/^STATUS:\s*/iu,'').trim();
  const current={text:bound.text(checkpoint || state,480),nodeId:null};
  for(const original of [checkpoint,state]) {
    const positioned=/^(?:当前阶段|当前节点|当前目标|当前主题|当前学习|当前|current(?: phase| topic)?)\s*[:：]\s*(.+)$/iu.exec(String(original));
    const target=(positioned?.[1] ?? String(original)).trim();
    current.nodeId=lookup(target,true) ?? (positioned ? lookup(phase.exec(target)?.[1],true) : null);
    if(current.nodeId)break;
  }
  const receipts=evidence.slice(0,20).map(({kind,topic,requestedTopic,detail,at,source})=>{
    const selected=lookup(requestedTopic),nodeId=selected ?? lookup(topic);
    return {kind,topic,requestedTopic,detail,at,source,nodeId,link:selected?'selected':nodeId?'topic':null};
  });
  return {title:bound.text(first?.text || '学习目标',240),source:'goal.md',mode:phases.length?'phases':'outline',
    purpose,stages,guidance,current,evidence:receipts,discussed:citedNodes(all,discussions),truncated};
}

export async function readGoalMap(directory, progress) {
  const file=join(directory,'goal.md');
  const dir=await lstat(directory);
  if(!dir.isDirectory())throw Error('目标纲领目录不可用。');
  const st=await lstat(file).catch(err=>{if(err.code!=='ENOENT')throw err;});
  if(!st)return null;
  if(!st.isFile() || st.nlink!==1 || st.size>512*1024)throw Error('目标纲领须是模块内不超过 512 KiB 的普通文件。');
  const handle=await open(file,'r');
  try {
    const actual=await handle.stat();
    if(actual.dev!==st.dev || actual.ino!==st.ino || actual.size>512*1024)throw Error('目标纲领已变化，请重新打开。');
    return buildGoalMap(new TextDecoder('utf-8',{fatal:true}).decode(await handle.readFile()),progress);
  } finally {await handle.close();}
}
