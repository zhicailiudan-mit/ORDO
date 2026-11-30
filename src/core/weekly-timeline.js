import { projectMemory } from './memory-workbench.js';

// Session identity comes from the journal, never from guessed idle-time boundaries.
export function weeklyTimeline(rows,{start,end},globalMemory='') {
  const modules=rows.map(({module:m})=>({id:m.id,name:m.name,archivedAt:m.archivedAt ?? null}));
  const publicIds=new Set(modules.map(m=>m.id)),sessions=new Map(),turns=new Map(),connections=[];
  for(const {module,items} of rows)for(const item of items) {
    if(!item.turn)continue;
    const t=item.turn;turns.set(item.source.id,{...t,moduleId:module.id,at:item.at});
    const key=module.id+':'+t.sessionId;
    if(!sessions.has(key))sessions.set(key,{id:t.sessionId,moduleId:module.id,startAt:t.startedAt,endAt:item.at,turns:[]});
    const session=sessions.get(key);
    if(t.startedAt<session.startAt)session.startAt=t.startedAt;
    if(item.at>session.endAt)session.endAt=item.at;
    session.turns.push({id:item.source.id,at:item.at,question:t.question.slice(0,180),answer:t.answer.slice(0,240)});
  }
  for(const {module,book} of rows) {
    for(const h of [...book.history,...(book.pending?[book.pending]:[])]) {
      if(h.undoneAt || h.decision==='rejected' || !['consolidation','global_promotion'].includes(h.kind))continue;
      if(h.peerModule && !publicIds.has(h.peerModule))continue;
      const inWeek=(h.evidence ?? []).some(e=>turns.has(e.turn));
      if(!inWeek && (!h.acceptedAt || h.acceptedAt<start || h.acceptedAt>=end))continue;
      const rules=h.axioms ?? projectMemory(h.kind==='global_promotion'?h.insert:h.after,'module',module.id).rules;
      for(const [i,rule] of rules.entries()) {
        const evidence=(rule.evidence?.length?rule.evidence:h.evidence ?? []).slice(0,6).map(e=>({moduleId:module.id,turnId:e.turn==='existing_memory'?null:e.turn,
          kind:e.role || e.kind || 'memory',quote:e.quote?.slice(0,640) || ''}));
        if(h.peerModule)evidence.push({moduleId:h.peerModule,turnId:null,kind:'memory',quote:h.peerQuote.slice(0,640)});
        connections.push({id:h.id+':'+i,status:h.kind==='global_promotion'?(h.decision==='accepted'?'global':'pending'):'local',
          when:rule.when,structure:rule.structure,whenNot:rule.whenNot,evidence,
          moduleIds:[...new Set(evidence.map(e=>e.moduleId))],
          sessionCount:new Set(evidence.map(e=>turns.get(e.turnId)?.sessionId).filter(Boolean)).size,
          exactSources:h.kind==='global_promotion' || Boolean(h.axioms),source:{moduleId:module.id,key:'sessions/evolution.json',id:h.id}});
      }
    }
  }
  return {modules,sessions:[...sessions.values()].map(s=>({...s,turns:s.turns.sort((a,b)=>a.at.localeCompare(b.at))})).sort((a,b)=>a.startAt.localeCompare(b.startAt)),
    connections,globalRules:projectMemory(globalMemory,'global','global').rules.map(({when,structure,whenNot})=>({when,structure,whenNot}))};
}
