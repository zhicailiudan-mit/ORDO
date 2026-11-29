const clip = (x,n) => typeof x === 'string' ? (x.length>n ? x.slice(0,n)+'…' : x) : '';
const statuses = {not_loaded:'未投放该版本',recurred:'问题复发',behavior_changed:'已观察到行为变化',inconclusive:'证据不足'};
const refs = items => (items ?? []).slice(0,6).map(e=>({turn:e.turn,role:e.role,quote:clip(e.quote,480)}));

// Only project evidence Core validated from the ordinary turn or origin review.
export function methodView(change) {
  if (!change?.file?.startsWith('skills/') && !['consolidation','global_promotion'].includes(change?.kind)) return null;
  const status = change.undoneAt ? '已撤回' : change.kind==='global_promotion' ? (change.decision==='accepted' ? '已升入全局记忆'
    : change.decision==='rejected' ? '未采纳' : '待征询 · 跨模块全局晋升') : change.kind==='consolidation' ? '归并压缩 · 可撤回' : change.decision==='accepted'
    ? [change.auto?'自动修订':'已采纳',statuses[change.observation?.status] ?? '待可比任务'].join(' · ')
    : change.decision==='rejected' ? '未采纳' : '待征询';
  return {id:change.id,file:clip(change.file,180),status,at:change.undoneAt ?? change.acceptedAt ?? '',
    reason:clip(change.reason,360),before:clip(change.remove,1200),after:clip(change.insert,1200),
    version:clip(change.version,80),triggers:refs(change.evidence),expected:clip(change.expected,280),
    turnIds:[...new Set([...(change.evidence ?? []).map(e=>e.turn),change.observation?.turn].filter(Boolean))],
    observation:clip(change.observation?.quote,280)};
}

export function latestMethod(book) {
  return book && (methodView(book.pending?.file?.startsWith('skills/') || book.pending?.kind==='global_promotion' ? book.pending : null) ??
    methodView(book.history.findLast(e=>e.file?.startsWith('skills/') || e.kind==='global_promotion')));
}

export function pendingMemoryView(change) {
  if (change?.file !== 'memory.md') return null;
  return {before:clip(change.remove,1200),after:clip(change.insert,1200),triggers:refs(change.evidence)};
}

export function updatedAssets(changes, raw) {
  return changes.filter(c=>c.file==='state.md'||c.file==='memory.md'||c.file.startsWith('memory/')).map(c=>{
    if(c.file.startsWith('memory/')) return {file:c.file,topicArchive:true,before:'',after:clip(c.after.slice((c.before ?? '').length).trim(),650),triggers:refs(c.evidence)};
    if (c.file==='state.md') return {file:c.file,before:clip(c.before,550),after:clip(c.after,550),triggers:refs(raw.state?.evidence)};
    if (c.consolidated || !c.after.startsWith(c.before ?? '')) return {file:c.file,consolidated:true,
      before:clip(c.before,650),after:clip(c.after,650),triggers:refs(c.evidence ??
        [...(raw.consolidation?.axioms ?? []),...(raw.consolidation?.guardrails ?? [])].flatMap(a=>a.evidence))};
    const appended=c.after.slice((c.before ?? '').length).trim();
    const lines=new Set(appended.split(/\r?\n/).map(l=>l.replace(/^- /,'')));
    return {file:c.file,before:'',after:clip(appended,650),triggers:refs((raw.memories??[]).filter(m=>lines.has(m.quote)).map(m=>({...m,role:'user'})))};
  });
}
