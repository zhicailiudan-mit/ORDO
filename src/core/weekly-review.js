import { readdir, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { scanModules, isPrivateModule, readModule, findModule } from './modules.js';
import { readNotes } from './notes.js';
import { examPasses } from './workbench.js';
import { methodView } from './change-view.js';
import { localDay } from './persona.js';
import { weeklyTimeline } from './weekly-timeline.js';
import { snapshotFile, readScopedText, versionOf, failure, casEdit } from './cas-store.js';
import { reviewTurns } from './session-log.js';
import { readEvolution } from './evolution-store.js';

const midnight = day => new Date(day + 'T00:00:00').toISOString();
const afterWeek = day => {
  const date = new Date(day + 'T00:00:00');
  date.setDate(date.getDate() + 7);
  return localDay(date);
};

export async function moduleGaps(module, { dueOnly = false, includeDismissed = false } = {}) {
  if (isPrivateModule(module)) return [];
  const memory = await readScopedText(module.directory, 'memory.md');
  const file = await snapshotFile(module.directory, 'sessions/evolution.json');
  const book = await readEvolution(module.directory);
  const gaps = [], seen = new Set();
  const pattern = /<!-- ORDO:EXAM_GAP (\d{4}-\d\d-\d\d) (\S+)(?: requested=\S+)? -->\n(?:- [^\n]+\n){1,3}<!-- \/ORDO:EXAM_GAP -->/gu;
  for (const match of (memory.content ?? '').replaceAll('\r\n', '\n').matchAll(pattern)) {
    let topic;
    try { topic = decodeURIComponent(match[2]); } catch { continue; }
    if (Number.isNaN(Date.parse(match[1]))) continue;
    const id = 'g_' + versionOf(Buffer.from(JSON.stringify([module.id, match[0]]))).slice(0, 32);
    const policy = book.gapReminders?.[id];
    if (seen.has(id) || policy?.dismissed && !includeDismissed) continue;
    seen.add(id);
    const dueOn = policy?.dueOn ?? afterWeek(match[1]);
    if (dueOnly && dueOn > localDay()) continue;
    gaps.push({ id, moduleId: module.id, topic, detail: match[0].split('\n').slice(1, -1).join('\n'),
      source: 'memory.md', confirmedOn: match[1], dueOn, version: file.version });
  }
  return gaps;
}

export async function updateGap(module, id, input, guard = () => {}) {
  const file = await casEdit(module.directory, 'sessions/evolution.json', input.expectedVersion, async () => {
    const current = await readModule(module.directory);
    await guard(current);
    if (isPrivateModule(current) || current.archivedAt) throw failure(404, 'NOT_FOUND', '提醒不存在。');
    const gap = (await moduleGaps(current, { includeDismissed: true })).find(item => item.id === id);
    if (!gap) throw failure(404, 'NOT_FOUND', '提醒不存在。');
    const book = await readEvolution(module.directory);
    const gapReminders = { ...book.gapReminders, [id]: { dismissed: input.action === 'dismiss', dueOn: input.dueOn ?? gap.dueOn } };
    return JSON.stringify({ ...book, gapReminders }, null, 2) + '\n';
  });
  return { version: file.version };
}

async function moduleItems(module, range) {
  const [notes, passes, gaps, turns, book] = await Promise.all([
    readNotes(module), examPasses(module.directory, module.id, { limit: Infinity }), moduleGaps(module, { includeDismissed: true }),
    range?.skipTurns ? [] : reviewTurns(module.directory, range), readEvolution(module.directory),
  ]);
  const items = [];
  function add(kind, at, label, source, evidenceLevel, text) {
    if (!at || Number.isNaN(Date.parse(at))) return;
    const item={ moduleId: module.id, kind, at: new Date(at).toISOString(), label, source, evidenceLevel, text };
    items.push(item);return item;
  }
  for (const note of notes.items) {
    if (/^review-\d{4}-\d\d-\d\d$/u.test(note.id)) continue;
    add('note', note.createdAt, note.judgment.slice(0, 100) || note.quote.slice(0, 100),
      { key: 'notes.md', id: note.id }, 'recorded', [note.quote, note.judgment].filter(Boolean).join('\n\n'));
  }
  for (const evidence of passes) {
    if (Number.isNaN(Date.parse(evidence.at))) continue;
    add('pass', midnight(evidence.at), evidence.topic, { key: evidence.source, id: null }, 'independent', evidence.detail);
  }
  for (const gap of gaps) {
    add('gap', midnight(gap.confirmedOn), gap.topic, { key: gap.source, id: gap.id }, 'independent', gap.detail);
  }
  for (const record of book.history) {
    if (!record.file?.startsWith('skills/') && !['consolidation', 'global_promotion'].includes(record.kind)) continue;
    const method = methodView(record);
    add('method', method.at, method.file, { key: 'sessions/evolution.json', id: method.id },
      'notApplicable', [method.reason, method.before, method.after].join('\n\n'));
  }
  for (const turn of turns) {
    const question = turn.user.trim();
    const item=add('discussion', turn.at, question.replace(/\s+/gu, ' ').slice(0, 100) || '附件讨论',
      { key: 'sessions/active.jsonl', id: turn.id }, 'recorded', [question, turn.assistant].join('\n\n'));
    if(item)item.turn={sessionId:turn.session,startedAt:turn.startedAt || turn.at,question,answer:turn.assistant};
    for (const skill of turn.skills ?? []) {
      add('delivery', turn.at, skill.path + ' · ' + skill.version, { key: skill.path, id: turn.id },
        'notApplicable', '实际投递：' + skill.path + ' @ ' + skill.version);
    }
  }
  for (const method of book.history) {
    const observation = method.observation;
    const turn = observation && turns.find(item => item.id === observation.turn);
    if (turn) add('observation', turn.at, method.file + ' · ' + observation.status,
      { key: 'sessions/evolution.json', id: method.id + ':observation' }, 'notApplicable', [observation.note, observation.quote].join('\n'));
  }
  const evidence = await readdir(join(module.directory, 'evidence'), { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const entry of evidence.filter(item => item.isFile() && /^[a-zA-Z0-9_-]+\.md$/u.test(item.name))) {
    const key = 'evidence/' + entry.name;
    if (passes.some(item => item.source === key)) continue;
    const file = await snapshotFile(module.directory, key);
    const info = await lstat(file.path);
    const date = /^\d{4}-\d\d-\d\d/u.exec(entry.name)?.[0];
    add('artifact', date ? midnight(date) : info.mtime.toISOString(), entry.name, { key, id: null }, 'recorded', file.content ?? '');
  }
  return {items,book};
}

async function reviewItems(workspace, range) {
  const modules = (await scanModules(workspace,{includeArchived:true})).filter(module => !isPrivateModule(module));
  const rows=await Promise.all(modules.map(async module => ({module,...await moduleItems(module,range)})));
  const current=(await scanModules(workspace,{includeArchived:true})).filter(module=>!isPrivateModule(module));
  return rows.filter(row=>current.some(m=>m.id===row.module.id));
}

export async function weeklyReview(workspace, { weekOf = localDay() } = {}) {
  const start = new Date(weekOf + 'T00:00:00');
  start.setDate(start.getDate() - (start.getDay() + 6) % 7);
  const end = new Date(start);
  end.setDate(end.getDate() + 7);
  const result = { weekStart: localDay(start), weekEndExclusive: localDay(end),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, work: [], methods: [], ability: [] };
  const range={start:start.toISOString(),end:end.toISOString()},rows=await reviewItems(workspace,range);
  const global=(await snapshotFile(join(workspace,'global'),'memory.md')).content || '';
  result.timeline=weeklyTimeline(rows,range,global);
  const items = rows.flatMap(r=>r.items)
    .filter(item => Date.parse(item.at) >= start && Date.parse(item.at) < end)
    .sort((a, b) => b.at.localeCompare(a.at));
  for (const { text, turn, ...item } of items) {
    const section = ['pass', 'gap'].includes(item.kind) ? 'ability' : ['method', 'delivery', 'observation'].includes(item.kind) ? 'methods' : 'work';
    result[section].push(item);
  }
  return result;
}

export async function reviewSource(workspace, moduleId, { key, id }) {
  const module = await findModule(workspace, moduleId);
  const range = key === 'sessions/active.jsonl' ? { id } : { skipTurns: key !== 'sessions/evolution.json' && !key.startsWith('skills/') };
  const item = !isPrivateModule(module) && (await moduleItems(module, range)).items
    .find(entry => entry.source.key === key && entry.source.id === (id ?? null));
  if (!item) throw failure(404, 'NOT_FOUND', '此回顾来源不存在。');
  if(isPrivateModule(await readModule(module.directory)))throw failure(404,'NOT_FOUND','此回顾来源不存在。');
  return { moduleId, key, id: id ?? null, label: item.label, text: item.text.slice(0, 8192), line: null, truncated: item.text.length > 8192,
    ...(item.turn && {question:item.turn.question.slice(0,8192),answer:item.turn.answer.slice(0,16384),sessionId:item.turn.sessionId}) };
}
