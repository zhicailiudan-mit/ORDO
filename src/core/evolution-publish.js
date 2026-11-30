import { readArchiveFile } from './archive-files.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { scanSkills, skillVersion } from './skills.js';
import { autoChanges, buildPatch } from './evolution-evidence.js';
import { methodView, pendingMemoryView, updatedAssets } from './change-view.js';
import { consolidateMemory } from './dream-consolidation.js';
import { archiveTopics } from './memory-topics.js';

export async function evolutionSnapshot(workspace, directory) {
  const [state, memory, skills, config] = await Promise.all([
    readArchiveFile(directory, 'state.md'), readArchiveFile(directory, 'memory.md'),
    scanSkills(workspace, directory), readFile(join(directory, 'module.yaml'), 'utf8'),
  ]);
  if (!state) throw Error('模块缺少有效 state.md。');
  const files = new Map([['memory.md', memory]]);
  for (const skill of skills) files.set(skill.contextPath,
    skill.scope === 'module' ? await readArchiveFile(directory, skill.contextPath) : null);
  return { state, memory, files, config, identities: new Map(skills.map(s => [s.contextPath, s.id])) };
}

const ephemeral = new Set(['execution_lapse', 'fact_correction', 'one_time']);
export const persistentTurn = turn => !ephemeral.has(turn.updateBasis);
function recorded(p, book, turns) {
  if (!Array.isArray(p.evidence) || !p.evidence.length || p.evidence.length>6 || !p.evidence.every(e =>
    ['user','assistant'].includes(e.role) && typeof e.quote==='string' && e.quote.trim() &&
    turns.some(t=>t.id===e.turn && t[e.role]?.replace(/\r\n?/gu,'\n').includes(e.quote.replace(/\r\n?/gu,'\n'))))) return false;
  return [...book.history, ...(book.pending ? [book.pending] : [])].some(h =>
    h.file === p.file && h.remove === p.remove && h.insert === p.insert &&
    Array.isArray(p.evidence) && p.evidence.length && p.evidence.every(e => h.evidence?.some(r =>
      r.turn === e.turn && r.role === e.role && typeof e.quote === 'string' && r.quote.includes(e.quote))));
}

// Shared by successful ordinary turns and the origin-thread close. Caller holds
// the module lock and publishes this plan through the existing recovery journal.
export async function planEvolution({ directory, raw, snapshot, turns, book, privateModule, replacePending = false, phase, historyTurns = [] }) {
  const { state, memory, identities } = snapshot, files = new Map(snapshot.files);
  const fresh = new Set(turns.map(t => t.id)), durable = new Set(turns.filter(persistentTurn).map(t => t.id));
  const ephemeralTurns = new Set(turns.filter(t=>!persistentTurn(t)).map(t=>t.id));
  const accepted = privateModule ? { ...raw, state: null, memories: [] } : {
    ...raw, memories: Array.isArray(raw.memories) && raw.memories.length<=4
      ? raw.memories.filter(m => !ephemeralTurns.has(m?.turn)) : raw.memories,
  };
  if(privateModule && raw.consolidation) throw Error('私人模块 consolidation 必须为 null。');
  const dreaming=Boolean(raw.consolidation), memoryPending=book.pending?.file === 'memory.md';
  const changes = autoChanges(dreaming ? {...accepted,memories:[]} : accepted, state, memory, turns, fresh, memoryPending);
  const next = { ...book, history: [...book.history] };
  if (phase !== 'turn') {
    if(privateModule && raw.topicArchives?.length) throw Error('私人模块不启用工程主题档案。');
    const topics=await archiveTopics(directory,raw.topicArchives ?? [],turns);
    for(const {history,...change} of topics) {next.history.push(history);changes.push(change);}
  }
  let consolidationError;
  if(dreaming && !memoryPending) {
    try {
      const h=consolidateMemory(raw.consolidation,memory,turns.filter(persistentTurn),book,{historyTurns,allowEmpty:phase==='turn'});
      if(h.after!==memory) {next.history.push(h);changes.push({file:h.file,before:memory,after:h.after,consolidated:true,evidence:h.evidence});}
    } catch(error) {
      if(!accepted.state && !raw.proposal) throw error;
      consolidationError=error.message;
    }
  }
  const mem = changes.find(c => c.file === 'memory.md');
  if (mem) files.set('memory.md', mem.after);
  let patch;
  if (raw.proposal !== null && !recorded(raw.proposal, book, turns)) {
    if(dreaming && raw.proposal.file==='memory.md') throw Error('归并与记忆替换提案不能同时提交。');
    if (privateModule && raw.proposal.file === 'memory.md') throw Error('私人档案只按本人确认保存，不能替换记忆。');
    patch = buildPatch(raw.proposal, files, turns, durable, identities);
    if (patch.file.startsWith('skills/') && patch.before !== null) {
      if (!turns.some(t => t.skills?.some(k => k.path === patch.file && k.version === skillVersion(patch.before))))
        throw Error('自动改法缺少本场实际加载该版本的记录。');
      changes.push({ file: patch.file, before: patch.before, after: patch.after });
      patch = { ...patch, decision: 'accepted', auto: true, version: skillVersion(patch.after),
        acceptedAt: new Date().toISOString(), ...(phase && { phase }) };
      next.history.push(patch);
    } else {
      if (book.pending && !replacePending) throw Error('已有征询尚未决定，不覆盖。');
      if ((await readArchiveFile(directory, patch.file)) !== (patch.file === 'memory.md' ? memory : patch.before))
        throw Error('提案目标已被编辑。');
      next.pending = patch;
    }
  }
  const pendingMemory = patch && next.pending === patch ? pendingMemoryView(patch) : null;
  return { next, changes, consolidationError, receipt: { method: methodView(patch), assets: updatedAssets(changes, accepted),
    ...(pendingMemory && {pendingMemory}) } };
}
