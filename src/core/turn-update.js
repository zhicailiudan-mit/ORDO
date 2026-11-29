import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { clean, patchSchema } from './evolution-evidence.js';
import { evolutionSnapshot, persistentTurn, planEvolution } from './evolution-publish.js';
import { commitEvolution, recoverEvolution } from './evolution-store.js';
import { withModuleLock } from './session-log.js';

const string = { type: 'string' }, nullable = schema => ({ anyOf: [schema, { type: 'null' }] });
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const bases = ['durable_feedback', 'method_defect', 'execution_lapse', 'fact_correction', 'one_time'];
const properties = {
  basis: { type: 'string', enum: bases },
  memories: { type: 'array', maxItems: 4, items: object({ quote: string, conflictsWith: nullable(string) }) },
  proposal: nullable(object({ ...patchSchema.properties, evidence: { type: 'array', minItems: 1, maxItems: 6,
    items: object({ role: { type: 'string', enum: ['user', 'assistant'] }, quote: string }) } })),
};
export const turnUpdateTool = {
  type: 'function', name: 'ordo_update', deferLoading: false,
  description: '可选：在当前普通回复内提交有依据的最小改进候选，不直接写文件。basis 由你分诊：长期明确反馈 durable_feedback；已有方法确有缺陷 method_defect；规则漏执行 execution_lapse、纠正事实 fact_correction、一次性要求 one_time 仅当场纠偏，不固化。memories 仅本人本轮逐字短句、跨会话有效且无冲突；冲突必须填 conflictsWith 并用 memory.md 精确替换提案。proposal 只改本模块实际已加载的 Skill，或征询新建/冲突替换；提供目标当前唯一 remove、insert、原因、下次可见行为和本轮 user/assistant 逐字引文。回复成功且原话落盘后 Core 才校验发布；新 Skill/冲突/私档需本人确认；不要把候选说成已写入。没有值得保留的变化不调用。',
  inputSchema: object(properties),
};
const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));

export async function stageTurnUpdate({ workspace, directory, args, id, privateModule }) {
  if (!exact(args, Object.keys(properties)) || !bases.includes(args.basis) ||
    !Array.isArray(args.memories) || args.memories.length > 4) throw Error('改进候选结构无效。');
  const memories = args.memories.map(m => {
    if (!exact(m, ['quote', 'conflictsWith']) || m.conflictsWith !== null && typeof m.conflictsWith !== 'string')
      throw Error('记忆须给本人原话和冲突位置。');
    return { turn: id, quote: clean(m.quote, 360), conflictsWith: m.conflictsWith };
  });
  if (memories.length && (privateModule || args.basis !== 'durable_feedback'))
    throw Error('这里只保存本人明确的长期新记忆；私人档案走本人确认入口。');
  let proposal = null;
  if (args.proposal !== null) {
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
  return { basis: args.basis, raw: { state: null, memories, proposal, observations: [] },
    snapshot: persistentTurn({ updateBasis: args.basis }) ? await evolutionSnapshot(workspace, directory) : null };
}

export async function publishTurnUpdate({ directory, candidate, turn, privateModule, canApply }) {
  if (!candidate.snapshot) return null;
  return withModuleLock(directory, async () => {
    const book = await recoverEvolution(directory);
    if (book.turnUpdates?.[turn.id]) return null;
    if (!canApply() || await readFile(join(directory, 'module.yaml'), 'utf8') !== candidate.snapshot.config)
      throw Error('本轮模块或会话已改变，未保存候选。');
    const plan = await planEvolution({ directory, raw: candidate.raw, snapshot: candidate.snapshot,
      turns: [turn], book, privateModule, phase: 'turn' });
    if (!plan.changes.length && plan.next.pending === book.pending) return null;
    if (!canApply()) throw Error('本轮已中断，未保存候选。');
    const receipt = { turnId: turn.id, ...plan.receipt };
    plan.next.turnUpdates = { ...book.turnUpdates, [turn.id]: { session: turn.session, seq: turn.seq,
      evidence:[...candidate.raw.memories.map(m=>({turn:m.turn,role:'user',quote:m.quote})),...(candidate.raw.proposal?.evidence ?? [])],
      ...receipt, at: new Date().toISOString() } };
    await commitEvolution(directory, book, plan.next, plan.changes);
    return { receipt: privateModule ? null : receipt,
      notice: [plan.changes.length && '本轮已保存 ' + plan.changes.map(c => c.file).join('、') + '，下一轮起可用。',
        plan.next.pending !== book.pending && '有待听取意见的提案，/evolve 查看后决定。'].filter(Boolean).join(' ') };
  });
}
