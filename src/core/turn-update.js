import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { clean, patchSchema } from './evolution-evidence.js';
import { evolutionSnapshot, persistentTurn, planEvolution } from './evolution-publish.js';
import { commitEvolution, recoverEvolution } from './evolution-store.js';
import { withModuleLock, recentJournal } from './session-log.js';
import { consolidationSchema } from './dream-consolidation.js';
import { buildGlobalPromotion, globalPromotionSchema } from './global-promotion.js';
import { methodView } from './change-view.js';
const string = { type: 'string' }, nullable = schema => ({ anyOf: [schema, { type: 'null' }] });
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const bases = ['durable_feedback', 'experience_pattern', 'method_defect', 'execution_lapse', 'fact_correction', 'one_time'];
const properties = {
  basis: { type: 'string', enum: bases }, memories: { type: 'array', maxItems: 4, items: object({ quote: string, conflictsWith: nullable(string) }) },
  proposal: nullable(object({ ...patchSchema.properties, evidence: { type: 'array', minItems: 1, maxItems: 6,
    items: object({ role: { type: 'string', enum: ['user', 'assistant'] }, quote: string }) } })),
  // Native Structured Outputs requires every object field; legacy close drafts may omit graduated.
  consolidation: nullable({...consolidationSchema,required:Object.keys(consolidationSchema.properties)}),
  globalPromotion: nullable(globalPromotionSchema),
};
export const turnEvolutionSchema = object(properties);
const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
export async function stageTurnUpdate({ workspace, directory, args, id, privateModule, memoryReview }) {
  const required = ['basis','memories','proposal'];
  if (!args || typeof args !== 'object' || !required.every(k=>Object.hasOwn(args,k)) || Object.keys(args).some(k=>!Object.hasOwn(properties,k)) || !bases.includes(args.basis) ||
    !Array.isArray(args.memories) || args.memories.length > 4) throw Error('改进候选结构无效。');
  const memories = args.memories.map(m => { if (!exact(m, ['quote', 'conflictsWith']) || m.conflictsWith !== null && typeof m.conflictsWith !== 'string')
      throw Error('记忆须给本人原话和冲突位置。');
    return { turn: id, quote: clean(m.quote, 360), conflictsWith: m.conflictsWith };
  });
  if (memories.length && (privateModule || args.basis !== 'durable_feedback'))
    throw Error('这里只保存本人明确的长期新记忆；私人档案走本人确认入口。');
  let proposal = null; if (args.proposal !== null) {
    const p = args.proposal;
    if (!exact(p, Object.keys(patchSchema.properties)) || !Array.isArray(p.evidence) || p.evidence.length < 1 || p.evidence.length > 6)
      throw Error('方法候选须给完整精确改动和 1～6 条本轮原话。');
    proposal = { file: clean(p.file, 180), remove: clean(p.remove, 18000, true), insert: clean(p.insert, 18000, true),
      reason: clean(p.reason, 640), expected: clean(p.expected, 640), evidence: p.evidence.map(e => {
        if (!exact(e, ['role', 'quote']) || !['user', 'assistant'].includes(e.role)) throw Error('候选只能引用本轮真实角色。');
        return { turn: id, role: e.role, quote: clean(e.quote, 640) };
      }) };
    if (privateModule && proposal.file === 'memory.md') throw Error('私人档案须由本人确认。');
  }
  if (memories.some(m => m.conflictsWith !== null) && proposal?.file !== 'memory.md')
    throw Error('冲突记忆须给替换提案，先征询本人。');
  if ((args.consolidation || args.globalPromotion) && (privateModule || !memoryReview || !['durable_feedback','experience_pattern'].includes(args.basis)))
    throw Error('抽象须使用本轮提供的普通模块证据快照，临时要求不能固化。');
  if (args.basis === 'experience_pattern' && (memories.length || !args.consolidation && !args.globalPromotion))
    throw Error('跨经历模式只能提交带依据的抽象，不得追加推断为本人原话。');
  return { workspace, basis: args.basis, memoryReview,
    raw: { state: null, memories, proposal, observations: [], consolidation: args.consolidation ?? null, globalPromotion: args.globalPromotion ?? null },
    snapshot: persistentTurn({ updateBasis: args.basis }) ? memoryReview?.snapshot ?? await evolutionSnapshot(workspace, directory) : null };
}
export async function publishTurnUpdate({ directory, candidate, turn, privateModule, canApply }) {
  if (!candidate.snapshot) return null; return withModuleLock(directory, async () => {
    const book = await recoverEvolution(directory); if (book.turnUpdates?.[turn.id]) return null;
    if (!canApply() || await readFile(join(directory, 'module.yaml'), 'utf8') !== candidate.snapshot.config)
      throw Error('本轮模块或会话已改变，未保存候选。');
    if (candidate.raw.consolidation && candidate.basis === 'experience_pattern') {
      const refs = candidate.raw.consolidation.axioms.flatMap(a=>a.evidence ?? []);
      const ids = new Set(refs.filter(r=>r.role==='user' && (r.turn===turn.id || candidate.memoryReview.historyTurns.some(t=>t.id===r.turn && t.user.includes(r.quote)))).map(r=>r.turn));
      if (ids.size < 2) throw Error('同构模式须有至少两轮不同的本人经历，不能从单次问答推断。');
    }
    if (candidate.raw.consolidation) {
      const current=await recentJournal(directory,{limit:20});
      const draft=candidate.raw.consolidation;
      const refs=[...draft.axioms,...draft.guardrails,...(draft.graduated ?? [])].flatMap(a=>a.evidence ?? []);
      refs.push(...Object.values(draft.counterfactual ?? {}).map(r=>({...r,role:null})));
      for (const ref of refs) {
        if(!candidate.memoryReview?.historyTurns.some(t=>t.id===ref.turn))continue;
        const present=current.some(t=>t.id===ref.turn && t.status==='complete' &&
          (ref.role ? t[ref.role]?.includes(ref.quote) : [t.user,t.assistant].some(text=>text?.includes(ref.quote))));
        if(!present)throw Error('归并引用的历史原话已变化，保留当前记忆。');
      }
    }
    const plan = await planEvolution({ directory, raw: candidate.raw, snapshot: candidate.snapshot,
      turns: [turn], book, privateModule, phase: 'turn', historyTurns: candidate.memoryReview?.historyTurns ?? [] });
    if (candidate.raw.globalPromotion && !book.pending && !plan.next.pending) {
      plan.next.pending=await buildGlobalPromotion({workspace:candidate.workspace,directory,draft:candidate.raw.globalPromotion,turns:[turn],book,
        globalBefore:candidate.memoryReview.references.globalMemory});
      plan.receipt.method = methodView(plan.next.pending);
    }
    if (candidate.memoryReview?.references.nextPeer) plan.next.peerCursor=candidate.memoryReview.references.nextPeer;
    if (!plan.changes.length && plan.next.pending === book.pending) {
      if(plan.next.peerCursor!==book.peerCursor)await commitEvolution(directory,book,plan.next,[]);
      return null;
    }
    if (!canApply()) throw Error('本轮已中断，未保存候选。'); const receipt = { turnId: turn.id, ...plan.receipt };
    plan.next.turnUpdates = { ...book.turnUpdates, [turn.id]: { session: turn.session, seq: turn.seq,
      evidence:[...candidate.raw.memories.map(m=>({turn:m.turn,role:'user',quote:m.quote})),...(candidate.raw.proposal?.evidence ?? [])],
      ...receipt, at: new Date().toISOString() } };
    await commitEvolution(directory, book, plan.next, plan.changes);
    return { receipt: privateModule ? null : receipt,
      notice: [plan.changes.length && '本轮已保存 ' + plan.changes.map(c => c.file).join('、') + '，下一轮起可用。',
        plan.next.pending !== book.pending && '有待听取意见的提案，/evolve 查看后决定。'].filter(Boolean).join(' ') };
  });
}
