import { join } from 'node:path';
import { findModule, isPrivateModule, scanModules } from './modules.js';
import { readScopedText, failure } from './cas-store.js';
import { readEvolution } from './evolution-store.js';
import { methodView } from './change-view.js';

// Display the saved contract and its actual evidence. No model, inferred trait or cache score.
export function projectMemory(content, scope, moduleId, history = []) {
  const masked = (content || '').replace(/<!-- ORDO:EXAM_GAP [^\n]*\n[\s\S]*?<!-- \/ORDO:EXAM_GAP -->/gu,
    value => value.replace(/[^\r\n]/gu, ''));
  const lines = masked.split(/\r?\n/u), rules = [], rawNotes = [], used = new Set();
  for (let i=0;i<lines.length;i++) {
    const when = /^\s*(?:-\s*)?(?:(?:认知|行为)\s+)?When[：:]\s*(.+)$/u.exec(lines[i]);
    const structure = /^\s*Structure[：:]\s*(.+)$/u.exec(lines[i+1] || '');
    const boundary = /^\s*When NOT[：:]\s*(.+)$/u.exec(lines[i+2] || '');
    if (!when || !structure || !boundary) continue;
    const record = history.findLast(h => !h.undoneAt && h.decision==='accepted' &&
      (scope==='global' ? h.kind==='global_promotion' : h.kind==='consolidation') &&
      (scope==='global'?h.insert:h.after)?.replaceAll('\r\n','\n').includes(lines.slice(i,i+3).join('\n')));
    const axiom = record?.axioms?.find(a=>a.when===when[1] && a.structure===structure[1] && a.whenNot===boundary[1]);
    const refs = axiom?.evidence ?? record?.evidence ?? [];
    const evidence = refs.filter(r=>typeof r.quote==='string' && ['user','assistant'].includes(r.role)).slice(0,6).map(r=>({ moduleId, turnId:r.turn==='existing_memory'?null:r.turn,
      kind:r.turn==='existing_memory'?'memory':r.role, quote:r.quote.slice(0,640) }));
    if (record?.peerModule) evidence.push({moduleId:record.peerModule,turnId:null,kind:'memory',quote:record.peerQuote.slice(0,640)});
    rules.push({scope,line:i+1,when:when[1].slice(0,640),structure:structure[1].slice(0,640),whenNot:boundary[1].slice(0,640),
      evidence, provenance:record?(scope==='module' && !axiom?'batch':'linked'):'untracked'});
    used.add(i);used.add(i+1);used.add(i+2); i+=2;
    if (rules.length===32) break;
  }
  for (const [i,line] of lines.entries()) {
    if (used.has(i) || !line.trim() || /^\s*(?:#|<!--)/u.test(line)) continue;
    rawNotes.push({scope,line:i+1,text:line.replace(/^\s*-\s*/u,'').slice(0,640),truncated:line.length>640});
    if (rawNotes.length===32) break;
  }
  return {scope,rules,rawNotes,truncated:rules.length===32 || rawNotes.length===32};
}

export async function memoryWorkbench(workspace,moduleId) {
  const module = await findModule(workspace,moduleId);
  if(isPrivateModule(module))throw failure(404,'NOT_FOUND','私域不提供工程记忆工作集。');
  const [memory,global,book,modules] = await Promise.all([
    readScopedText(module.directory,'memory.md'),readScopedText(join(workspace,'global'),'memory.md'),readEvolution(module.directory),scanModules(workspace),
  ]);
  if(isPrivateModule(await findModule(workspace,moduleId)))throw failure(404,'NOT_FOUND','模块授权已变化。');
  const publicIds=new Set(modules.filter(m=>!isPrivateModule(m)).map(m=>m.id));
  const allowed=h=>h.kind!=='global_promotion' || publicIds.has(h.peerModule);
  const history=book.history.filter(allowed);
  return {moduleId,layers:[projectMemory(memory.content,'module',moduleId,history),projectMemory(global.content,'global',moduleId,history)],
    pending:book.pending && allowed(book.pending)?methodView(book.pending):null,
    closures:Object.values(book.closures ?? {}).slice(-8).map(c=>({status:c.status,count:c.count,at:c.at??null,issue:c.issue??null})),
    recent:history.filter(h=>!h.undoneAt && ['consolidation','global_promotion'].includes(h.kind)).slice(-5).map(methodView)};
}
