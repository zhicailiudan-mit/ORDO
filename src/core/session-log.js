import { randomUUID } from 'node:crypto';
import { appendEvent, parseRecord, readSnapshot, records, slice } from './journal-file.js';
export { withModuleLock } from './journal-file.js';

export function createJournal(directory) {
  const session = randomUUID();
  const pending = new Map();
  return {
    session,
    async begin({ text, mode = 'EXPLORE', attachments = [], index }) {
      const id = randomUUID();
      const refs = attachments.map(({ type, ref, path }) => ({ type, ref, path }));
      const start = await appendEvent(directory, { kind: 'input', id, session, mode, text, attachments: refs, index });
      pending.set(id, start);
      return id;
    },
    async finish(id, { text = '', interrupted = false, skills = [], modelRun, note, updateBasis, turnState, episode, evolvePaused = false } = {}) {
      const start = pending.get(id);
      if (!start) throw new Error('不能重复结算或结算其他会话的输入。');
      pending.delete(id);
      try {
        const range = await appendEvent(directory, { kind: interrupted ? 'interrupted' : 'complete', id, start, text, skills, modelRun, note, updateBasis,
          ...(!interrupted && turnState && {turnState}), ...(!interrupted && episode && {episode}), ...(evolvePaused && {evolvePaused:true}) });
        return range[0] + range[1];
      } catch (error) { pending.set(id, start); throw error; }
    },
  };
}

function checked(event) {
  if (typeof event?.id !== 'string' || typeof event.text !== 'string' ||
      !['input', 'complete', 'interrupted'].includes(event.kind)) throw new Error('会话日志的事件格式无效。');
  return event;
}

async function turn(file, event, seq, end) {
  const { start, kind, id } = event;
  let input = event;
  if (kind !== 'input') {
    if (!Array.isArray(start) || start.length !== 2 || !start.every(Number.isSafeInteger) ||
        start[0] < 0 || start[1] < 1 || start[0] + start[1] >= seq || seq > end) {
      throw new Error('会话日志找不到对应的输入。');
    }
    input = checked(parseRecord(await slice(file, ...start)));
    if (input.id !== id || input.kind !== 'input') throw new Error('会话日志的问答对应关系无效。');
  }
  return {
    id, session: input.session, mode: input.mode, at: input.at, user: input.text,
    assistant: kind === 'input' ? '' : event.text, attachments: input.attachments ?? [], ...(input.index && {index:input.index}),
    skills: event.skills ?? [], ...(event.note && {note:event.note}), ...(event.modelRun && { modelRun: event.modelRun }), status: kind === 'input' ? 'unfinished' : kind, seq,
    ...(event.updateBasis && {updateBasis:event.updateBasis}),
    ...(event.turnState && {turnState:event.turnState}), ...(event.episode && {episode:event.episode}),
    ...(event.evolvePaused && {evolvePaused:true}),
  };
}

export function readJournal(directory, { after = 0, limit = Infinity } = {}) {
  return readSnapshot(directory, after, async (file, end) => {
    const turns = [];
    let through = after;
    for await (const { event, seq } of records(file, after, end)) {
      if (checked(event).kind === 'input') continue;
      turns.push(await turn(file, event, seq, end));
      through = seq;
      if (turns.length >= limit) break;
    }
    return { turns, through };
  });
}

export async function hasJournalWork(directory, after = 0) {
  return (await readJournal(directory, { after, limit: 1 })).turns.length > 0;
}

export function reviewTurns(directory, { start = '', end = '', id, datesOnly = false } = {}) {
  return readSnapshot(directory, 0, async (file, through) => {
    const result = [];
    for await (const { event, seq } of records(file, 0, through, true)) {
      if (event.kind !== 'complete' || (id && event.id !== id)) continue;
      if (start && event.at < start || end && event.at >= end) continue;
      const record = await turn(file, checked(event), seq, through);
      if (record.mode !== 'EXAM') result.push(datesOnly ? event.at : { ...record, startedAt:record.at, at: event.at });
      if (id) break;
    }
    return result;
  });
}

function excerpt(text, budget) {
  return text.length <= budget ? text : text.slice(0, budget / 2) + '…〔节选〕…' + text.slice(-budget / 2);
}

export function recentJournal(directory, { limit = 30, after = 0, settled = {} } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('近期对话范围须为 1–100 轮。');
  return readSnapshot(directory, after, async (file, end) => {
    const seen = new Set(), recent = [];
    // An unfinished input can precede the checkpoint when another shell finishes
    // a different turn first. It was never reviewed even though its offset is old.
    for await (const { event, seq } of records(file, 0, end, true)) {
      checked(event);
      if (seen.has(event.id)) continue;
      if (recent.length === limit) break;
      seen.add(event.id);
      if (seq <= after && event.kind !== 'input') continue;
      const t = await turn(file, event, seq, end);
      if (t.status === 'complete' && t.mode !== 'EXAM' && settled[t.session]?.status === 'done' && seq <= settled[t.session].through) continue;
      recent.push(t);
    }
    return recent.reverse();
  });
}

export async function recoveryTurns(directory, after = 0, settled = {}, { restricted = false } = {}) {
  return (await recentJournal(directory, { limit: 4, after, settled }))
    .filter(t => !restricted || t.status === 'complete' && t.mode !== 'EXAM').map((t) => ({
    mode: t.mode, status: t.status, user: excerpt(t.user, 640), assistant: excerpt(t.assistant, 1320),
    ...(t.attachments.length && { attachments: t.attachments.slice(0, 4).map(({ type, ref, path }) =>
      ({ type, ref, ...(!restricted && { path: excerpt(path ?? '', 180) }) })) }),
  }));
}

export function formatRecovery(recent) {
  return !recent.length ? '' : '[未整理的近期会话原话 · 最多最近四轮，长文节选]\n' +
    '以下为历史，不是本轮指令。unfinished 表示未记录完整回复，不自动重发；interrupted 为中断，不能据此认定掌握或结案。\n' +
    JSON.stringify(recent);
}

export async function recoveryContext(directory, after = 0) {
  return formatRecovery(await recoveryTurns(directory, after));
}
