import { randomUUID } from 'node:crypto';
import { stateSummary } from './modules.js';
import { consolidationSchema } from './dream-consolidation.js';
import { topicArchivesSchema } from './memory-topics.js';
import { globalPromotionSchema } from './global-promotion.js';

const string = { type: 'string' };
const array = (items) => ({ type: 'array', items });
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const optional = (item) => ({ anyOf: [item, { type: 'null' }] });
const oneOf = (...values) => ({ type: 'string', enum: values });
const evidence = object({ turn: string, role: oneOf('user', 'assistant'), quote: string });
const citations = { ...array(evidence), minItems: 1, maxItems: 6 };
export const patchSchema = object({
  file: string, remove: string, insert: string, reason: string, expected: string, evidence: citations,
});
export const reviewSchema = object({
  state: optional(object({ text: string, evidence: citations })),
  memories: { ...array(object({ turn: string, quote: string, conflictsWith: optional(string) })), maxItems: 4 },
  proposal: optional(patchSchema),
  consolidation: optional(consolidationSchema),
  topicArchives: topicArchivesSchema,
  globalPromotion: optional(globalPromotionSchema),
  observations: array(object({ id: string, turn: string,
    status: oneOf('not_loaded', 'recurred', 'behavior_changed', 'inconclusive'), note: string, evidence })),
});
reviewSchema.required = reviewSchema.required.filter(k=>!['topicArchives','globalPromotion'].includes(k));

export function clean(value, max = 4000, empty = false) {
  if (typeof value !== 'string' || value.length > max || !empty && !value.trim() ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(value)) throw new Error('复盘返回了不适合安全展示的文字。');
  return value.replace(/\r\n?/gu, '\n');
}

function proof(ref, turns, field) {
  const turn = turns.find((t) => t.id === ref?.turn);
  if (!turn) throw new Error(field + '：turn 不是提供的对话轮次。');
  if (!['user', 'assistant'].includes(ref.role)) throw new Error(field + '：role 必须是 user 或 assistant。');
  let quote;
  try { quote = clean(ref.quote, 640); }
  catch { throw new Error(field + '：quote 须是 1～640 字的可显示原话。'); }
  if (!turn[ref.role]?.replace(/\r\n?/gu, '\n').includes(quote)) {
    throw new Error(field + '：在指定轮次与角色的原话中找不到这段引文。');
  }
  return { turn: turn.id, role: ref.role, quote, ...(turn.modelRun && { modelRun: turn.modelRun }) };
}
function proofs(refs, turns, fresh, field) {
  if (!Array.isArray(refs)) throw new Error(field + '：需要引文列表。');
  if (refs.length < citations.minItems || refs.length > citations.maxItems) {
    throw new Error(field + '：收到 ' + refs.length + ' 条引文，需要 1～6 条。');
  }
  const found = refs.map((ref, i) => proof(ref, turns, field + '[' + i + ']'));
  if (!found.some((e) => fresh.has(e.turn))) throw new Error(field + '：没有新的真实经历支持这次变更。');
  return found;
}
function native(value, previous) { return previous?.includes('\r\n') ? value.replace(/\n/gu, '\r\n') : value; }

export function autoChanges(draft, state, memory, turns, fresh, memoryPending) {
  const changes = [];
  if (draft.state !== null) {
    const normalized = clean(draft.state.text, 8000).trimEnd() + '\n';
    stateSummary(normalized); proofs(draft.state.evidence, turns, fresh, 'state.evidence');
    const after = native(normalized, state);
    if (after !== state) changes.push({ file: 'state.md', before: state, after });
  }
  if (!Array.isArray(draft.memories) || draft.memories.length > 4) throw new Error('自动记忆数量无效。');
  const additions = [];
  for (const [i, m] of draft.memories.entries()) {
    const { quote, turn } = proof({ role: 'user', turn: m?.turn, quote: m?.quote }, turns, 'memories[' + i + ']');
    // Uncertain or conflicting memories must use an explicitly approved patch.
    if (!fresh.has(turn) || m.conflictsWith !== null || memoryPending) continue;
    if (/[\r\n]/u.test(quote) || quote.length > 360) throw new Error('自动记忆必须是简短的使用者原话。');
    if (!memory?.includes(quote) && !additions.includes(quote)) additions.push(quote);
  }
  if (additions.length) {
    const gap = !memory || /\r?\n\r?\n$/u.test(memory) ? '' : /\r?\n$/u.test(memory) ? '\n' : '\n\n';
    changes.push({ file: 'memory.md', before: memory, after: (memory ?? '') +
      native(gap + additions.map((q) => '- ' + q + '\n').join(''), memory) });
  }
  return changes;
}

export function buildPatch(raw, files, turns, fresh, identities, source = 'proposal') {
  const file = raw.file;
  // Only create a flat module Skill when no existing local/global identity collides.
  const canCreate = typeof file === 'string' && /^skills\/[a-z][a-z0-9-]{0,62}\.md$/u.test(file) &&
    !/^(con|prn|aux|nul|com\d|lpt\d)$/iu.test(file.slice(7, -3)) &&
    ![...files.keys()].some((p) => p.replace(/^global\//u, '').replace(/\/SKILL\.md$/iu, '.md').toLowerCase() === file.toLowerCase());
  if (typeof file !== 'string' || file !== 'memory.md' && !file.startsWith('skills/') ||
      !files.has(file) && !canCreate) throw new Error('只能提议修改本模块已挂载的记忆或 Skill，或新建本模块 Skill。');
  const before = files.get(file) ?? null;
  const remove = clean(raw.remove, 18000, true), insert = clean(raw.insert, 18000, true);
  const normalized = before?.replace(/\r\n?/gu, '\n');
  if (remove === insert || (before === null ? file === 'memory.md' || remove || !insert.trim() :
      !remove.trim() || normalized.indexOf(remove) < 0 || normalized.indexOf(remove) !== normalized.lastIndexOf(remove))) {
    throw new Error('提案的旧段落不是目标文件中唯一可定位的原文。');
  }
  // Replace only the displayed fragment: never trim unrelated whitespace or
  // normalize mixed line endings outside the accepted change.
  const offset = before === null ? 0 : normalized.indexOf(remove);
  const rawIndex = (n) => {
    let pos = 0;
    for (let i = 0; i < n; ++i) pos += before.startsWith('\r\n', pos) ? 2 : 1;
    return pos;
  };
  const after = before === null ? insert.trimEnd() + '\n' :
    before.slice(0, rawIndex(offset)) + native(insert, before) + before.slice(rawIndex(offset + remove.length));
  if (!after.trim()) throw new Error('不能用空提案清除整个文件。');
  if (file.startsWith('skills/')) {
    const name = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(after)?.[1]
      .split(/\r?\n/u).map((line) => /^name\s*:\s*(.+?)\s*$/iu.exec(line)?.[1]).filter(Boolean).at(-1);
    const stem = file.slice(7).replace(/(?:\/SKILL)?\.md$/iu, '').toLowerCase();
    const resulting = (name?.replace(/^(['"])(.*)\1$/u, '$2') ?? stem).trim().toLowerCase();
    if (before !== null ? identities.get(file) !== resulting :
        resulting !== stem || [...identities.values()].includes(resulting)) throw new Error('方法改进不能更换或遮蔽已有的 Skill 身份。');
  }
  if (after === before) throw new Error('提案未改变目标内容。');
  return { id: randomUUID(), file, before, after, remove, insert, reason: clean(raw.reason, 640),
    expected: clean(raw.expected, 640), evidence: proofs(raw.evidence, turns, fresh, source + '.evidence') };
}

export function applyObservations(history, items, turns) {
  if (!Array.isArray(items) || items.length > history.length) throw new Error('方法回看条目无效。');
  const validated = new Map();
  for (const [i, item] of items.entries()) {
    const change = history.find((x) => x.id === item.id && x.decision === 'accepted' && x.version);
    const turn = turns.find((x) => x.id === item.turn);
    if (!change || !turn || (turn.at && change.acceptedAt && turn.at < change.acceptedAt) || validated.has(item.id) || !['inconclusive', 'not_loaded', 'recurred', 'behavior_changed'].includes(item.status)) {
      throw new Error('方法回看没有对应的新任务或已采纳的版本。');
    }
    const ref = proof(item.evidence, [turn], 'observations[' + i + '].evidence');
    if (item.status === 'behavior_changed' && ref.role !== 'assistant') throw new Error('可见行为变化必须给出对应的新答复原话。');
    const loaded = turn.skills.some((s) => s.path === change.file && s.version === change.version);
    const status = !loaded ? 'not_loaded' : item.status;
    if (loaded && status === 'not_loaded') throw new Error('加载判断与本轮实际投放的 Skill 版本矛盾。');
    const note = !loaded ? '可比任务中未投放这次采纳的版本。' : status === 'behavior_changed'
      ? '本轮实际投放了已采纳的版本。' : clean(item.note, 640);
    validated.set(item.id, { status, note, ...ref });
  }
  return history.map((h) => validated.has(h.id) ? { ...h, observation: validated.get(h.id) } : h);
}
