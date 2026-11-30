import { randomUUID } from 'node:crypto';

const object = properties => ({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const string = maxLength => ({type:'string',minLength:1,maxLength});
const array = (items,minItems,maxItems) => ({type:'array',items,minItems,maxItems});
const ref = object({turn:string(100),role:{type:'string',enum:['user','assistant']},quote:string(640)});
export const consolidationSchema = object({
  reason:string(640),
  axioms:array(object({when:string(160),structure:string(220),whenNot:string(160),evidence:array(ref,1,4)}),1,6),
  guardrails:array(object({rule:string(200),evidence:array(ref,1,2)}),0,6),
  graduated:array(object({oldClause:string(240),reason:string(360),evidence:array(ref,1,2)}),0,4),
  counterfactual:object({positive:object({turn:string(100),quote:string(640),action:string(240)}),
    negative:object({turn:string(100),quote:string(640),vetoed:string(240)})}),
});
consolidationSchema.required = consolidationSchema.required.filter(k=>k!=='graduated');

// Never normalize or re-render a closed-book record, including its line endings.
export function splitMemory(memory) {
  const gaps=[];
  const ordinary=(memory ?? '').replace(/^<!-- ORDO:EXAM_GAP [^\r\n]* -->\r?\n[\s\S]*?^<!-- \/ORDO:EXAM_GAP -->[ \t]*(?:\r?\n|$)/gmu,
    block=>{gaps.push(block);return '';});
  if (/<!-- \/?ORDO:EXAM_GAP/u.test(ordinary)) throw Error('consolidation：闭卷盲区块不完整，保留原记忆。');
  return {ordinary,gaps};
}

export function verifiedHistory(book) {
  const found=[];
  const add=(items,clipped=false)=>{
    for(const e of items ?? []) {
      if(typeof e?.turn!=='string' || !['user','assistant'].includes(e.role) || typeof e.quote!=='string' || !e.quote.trim()) continue;
      if(clipped && e.quote.endsWith('…')) continue;
      if(!found.some(r=>r.turn===e.turn && r.role===e.role && r.quote===e.quote)) found.push(e);
    }
  };
  for(const h of book.history ?? []) add(h.evidence);
  for(const u of Object.values(book.turnUpdates ?? {})) {
    add(u.evidence);add(u.method?.triggers,true); add(u.pendingMemory?.triggers,true);
    for(const a of u.assets ?? []) add(a.triggers,true);
  }
  return found;
}

function line(value,max,field) {
  if(typeof value!=='string' || !value.trim() || value.length>max ||
    /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(value))
    throw Error('consolidation.'+field+'：需要单行非空文字（≤'+max+'字）。');
  return value.trim();
}
const fail = message => {throw Error('consolidation：'+message);};
const key = r=>JSON.stringify([r.turn,r.role,r.quote]);
const ban = /禁止|严禁|不得|没让你|不用自写/u;
const boundary = /不|勿|禁止|免|仅|除外|停止|不得|避免|不能|无需|别/u;
const normalize = s=>s.replace(/^\s*(?:-\s*)?(?:When NOT[：:]\s*)?/u,'').replace(/[\s\p{P}]/gu,'');
function explicitlyOverridden(quote,clause) {
  const offset=quote.indexOf(clause);
  if(offset>=0) {
    const before=quote.slice(Math.max(0,offset-40),offset),after=quote.slice(offset+clause.length,offset+clause.length+40);
    if(/(?:取消|解除|撤销|推翻)(?:这|条|个|旧|的|限制|禁令|要求|[：:“”「」"' \t]){0,16}$/u.test(before) ||
      /^(?:这|条|个|旧|的|限制|禁令|要求|已经|现已|[。；:：”」"' \t]){0,16}(?:取消|解除|撤销|推翻)/u.test(after)) return true;
  }
  const tool=clause.match(/[a-z][a-z0-9]*(?:[-_.][a-z0-9]+)+/giu) ?? [];
  return tool.some(name=>quote.includes('现在允许使用 '+name) || quote.includes('现在允许调用 '+name));
}

export function consolidateMemory(draft,memory,turns,book,{historyTurns=[],allowEmpty=false}={}) {
  if(memory===null && !allowEmpty) fail('尚无 memory.md 可归并，保留普通记忆追加入口。');
  const {ordinary,gaps}=splitMemory(memory), history=verifiedHistory(book), verified=[];
  let hasFresh=false;
  function verify(raw,role=raw?.role) {
    const turn=line(raw?.turn,100,'evidence.turn'),quote=line(raw?.quote,640,'evidence.quote');
    if(!['user','assistant'].includes(role)) fail('引文角色必须为 user 或 assistant。');
    const current=turns.find(t=>t.id===turn && t[role]?.includes(quote));
    const old=history.find(e=>e.turn===turn && e.role===role && e.quote.includes(quote));
    const prior=historyTurns.find(t=>t.id===turn && t[role]?.includes(quote));
    if(!current && !prior && !(turn==='existing_memory' && role==='user' && ordinary.includes(quote)) && !old)
      fail('找不到指定轮次与角色的逐字原话引文。');
    hasFresh ||= Boolean(current);
    const r={turn,role,quote,...((current?.modelRun ?? prior?.modelRun ?? old?.modelRun) && {modelRun:current?.modelRun ?? prior?.modelRun ?? old.modelRun})};
    if(!verified.some(e=>key(e)===key(r))) verified.push(r);
    return r;
  }
  function proofs(items,max) {
    if(!Array.isArray(items) || items.length<1 || items.length>max) fail('引文数量超出容量。');
    return items.map(e=>verify(e));
  }
  const reason=line(draft?.reason,640,'reason');
  if(!Array.isArray(draft.axioms) || draft.axioms.length<1 || draft.axioms.length>6 ||
    !Array.isArray(draft.guardrails) || draft.guardrails.length>6) fail('只允许 1～6 条公理和 0～6 条红线。');
  const axioms=draft.axioms.map(a=>{
    const when=line(a.when,160,'when'),structure=line(a.structure,220,'structure'),whenNot=line(a.whenNot,160,'whenNot');
    if(!boundary.test(whenNot)) fail('When NOT 缺少明确否定或边界。');
    const concrete=structure.replace(/第一性原理思维|系统性思维|第一性原理|系统思维|全面思考|深入思考|灵活运用|提高效率|解决问题|保持严谨|坚持|采用|运用|思维|方法|进行|做到|通过|来|的|和|与|以|要|应|[\s\p{P}]/gu,'');
    if(concrete.length<4 || /第一性原理|系统性?思维/u.test(structure) &&
      !/对象|状态|调用|路径|输入|输出|队列|线程|进程|锁|接口|结构|锚点|边界|参数|证据|源码|函数|数据|条件|步骤|因果/u.test(concrete))
      fail('核心结构不能只是空泛口号，须给具体对象与动作。');
    const evidence=proofs(a.evidence,4);
    return {when,structure,whenNot,evidence};
  });
  const guardrails=draft.guardrails.map(g=>{
    const rule=line(g.rule,200,'rule');
    if(/^-\s/u.test(rule)) fail('红线不能包含前导列表符。');
    proofs(g.evidence,2);return rule;
  });
  const preserved=[...guardrails,...axioms.map(a=>a.whenNot)].map(normalize);
  if (!Array.isArray(draft.graduated ?? []) || draft.graduated?.length>4) fail('阶段毕业最多四条。');
  const graduated=(draft.graduated ?? []).map(g=>{
    const oldClause=line(g.oldClause,240,'graduated.oldClause'),reason=line(g.reason,360,'graduated.reason');
    if(!ordinary.includes(oldClause)) fail('阶段毕业找不到旧限制原文。');
    const evidence=proofs(g.evidence,2),fresh=evidence.filter(e=>turns.some(t=>t.id===e.turn && t[e.role]?.includes(e.quote)));
    if(!fresh.length) fail('阶段毕业必须有本场真实新证据。');
    const overridden=fresh.some(e=>e.role==='user' && explicitlyOverridden(e.quote,oldClause));
    if(!overridden && (/answer-me-with-html|(?:禁止|严禁|不得).*(?:工具|调用|使用|运行|命令|浏览器|API)/u.test(oldClause) ||
      !/阶段|目前|暂时|初级|入门|不用.*深入|先不|现阶段/u.test(oldClause))) fail('非阶段或工具级死禁令仅本人明确原话推翻才可毕业。');
    return {oldClause,reason,evidence};
  });
  for(const hard of ordinary.split(/[\r\n。；;！!？?]/u).filter(l=>ban.test(l)))
    if(!preserved.some(r=>r.includes(normalize(hard))) && !graduated.some(g=>normalize(g.oldClause).includes(normalize(hard))))
      fail('未毕业的已有硬禁令须逐字保留在 guardrails 或 When NOT，不能蒸发。');
  const positive=draft.counterfactual?.positive,negative=draft.counterfactual?.negative;
  // Anchors have no role in the wire schema: resolve only against authentic sources.
  const anchor=a=>{
    const role=turns.some(t=>t.id===a?.turn && t.user?.includes(a?.quote)) || a?.turn==='existing_memory' ? 'user'
      : historyTurns.some(t=>t.id===a?.turn && t.user?.includes(a?.quote)) ? 'user'
      : history.find(e=>e.turn===a?.turn && e.quote.includes(a?.quote))?.role ?? 'assistant';
    return verify(a,role);
  };
  const pos=anchor(positive),neg=anchor(negative);
  const action=line(positive.action,240,'positive.action'),vetoed=line(negative.vetoed,240,'negative.vetoed');
  const sources=new Set([...turns.flatMap(t=>['user','assistant'].filter(r=>t[r]?.trim()).map(r=>t.id+':'+r)),
    ...history.map(r=>r.turn+':'+r.role),...historyTurns.map(t=>t.id+':user'),...(ordinary.trim()?['existing_memory:user']:[])]);
  if((sources.size>=2 && key(pos)===key(neg)) || action===vetoed) fail('双锚点或动作相同，无法验证负向拦截。');
  if(!hasFresh) fail('至少需要一条本场新证据。');
  const body=[...axioms.map(a=>`- When：${a.when}\n  Structure：${a.structure}\n  When NOT：${a.whenNot}`),
    ...(guardrails.length?[guardrails.map(g=>'- '+g).join('\n')]:[])].join('\n\n');
  if(body.split('\n').filter(l=>l.trim() && !l.trim().startsWith('<!--')).length>32) fail('有效非注释内容最多32行。');
  const eol=memory?.includes('\r\n')?'\r\n':'\n';
  const after=body.replaceAll('\n',eol)+eol+(gaps.length?eol+gaps.map(g=>g.endsWith('\n')?g:g+eol).join(eol):'');
  const counterfactual={positive:{turn:pos.turn,quote:pos.quote,action},negative:{turn:neg.turn,quote:neg.quote,vetoed}};
  return {id:randomUUID(),file:'memory.md',kind:'consolidation',decision:'accepted',auto:true,before:memory,after,
    remove:memory,insert:after,reason,expected:'正向：'+action+'；负向拦截：'+vetoed,
    evidence:verified,axioms,counterfactual,graduated,acceptedAt:new Date().toISOString()};
}
