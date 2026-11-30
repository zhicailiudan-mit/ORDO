import { scanModules, isPrivateModule, recipeOf } from './modules.js';
import { noteBlocks } from './notes.js';
import { readScopedText } from './cas-store.js';
import { localDay } from './persona.js';
import { examPasses } from './workbench.js';
import { readIncidents } from './incidents.js';
import { reviewTurns } from './session-log.js';

function shift(day, count) {
  const date = new Date(day + 'T12:00:00');
  date.setDate(date.getDate() + count);
  return localDay(date);
}

export async function growthSnapshot(workspace, now = new Date()) {
  const today = localDay(now);
  const modules = (await scanModules(workspace, { includeArchived: true })).filter(m => !isPrivateModule(m));
  const incidents = await readIncidents(workspace).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const days = new Map(), subjects = new Set(), quotes = new Set(), milestones = [];
  let verified = 0, closed = 0;
  const activity = date => days.set(date, (days.get(date) ?? 0) + 1);
  for (const mod of modules) {
    const learning = ['study', 'reading'].includes(recipeOf(mod));
    const [notes, passes, dates] = await Promise.all([
      learning ? readScopedText(mod.directory, 'notes.md') : null,
      examPasses(mod.directory, mod.id, { limit: Infinity }),
      learning ? reviewTurns(mod.directory, { end: now.toISOString(), datesOnly: true }) : [],
    ]);
    for (const date of dates) {
      const at = new Date(date);
      if (!Number.isFinite(at.getTime())) continue;
      activity(localDay(at));
      subjects.add(mod.id);
    }
    for (const { item: note } of noteBlocks(notes?.content ?? '')) {
      const at = new Date(note.createdAt);
      if (!Number.isFinite(at.getTime()) || at > now || ![note.quote, note.judgment].some(s => s.trim())) continue;
      subjects.add(mod.id);
      activity(localDay(at));
      if (note.quote.trim()) quotes.add(note.quote.normalize('NFC').replace(/\s/gu, ''));
    }
    const firstByTopic = new Map();
    for (const pass of passes.toReversed()) {
      if (pass.at > today || !Number.isFinite(Date.parse(pass.at))) continue;
      if (learning) { activity(pass.at); subjects.add(mod.id); }
      const key = (pass.requestedTopic || pass.topic).normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
      if (!firstByTopic.has(key)) firstByTopic.set(key, pass);
    }
    verified += firstByTopic.size;
    for (const pass of firstByTopic.values()) {
      milestones.push({ kind: 'pass', day: pass.at, moduleId: mod.id, moduleName: mod.name, label: pass.topic, key: pass.source });
    }
  }
  for (const item of incidents.filter(i => i.status === 'closed')) {
    const receipt = item.history.at(-1);
    const at = new Date(receipt.at);
    if (!Number.isFinite(at.getTime()) || at > now) continue;
    closed++;
    milestones.push({ kind: 'closed', day: localDay(at), moduleId: 'ops', moduleName: '工程卫生', label: item.description, key: item.id });
  }
  let cursor = days.has(today) ? today : shift(today, -1), streak = 0;
  while (days.has(cursor)) { streak++; cursor = shift(cursor, -1); }
  return {
    today, streak, subjects: subjects.size, verified, closed,
    excerptChars: [...quotes].reduce((sum, text) => sum + [...text].length, 0),
    days: Array.from({ length: 84 }, (_, i) => {
      const day = shift(today, i - 83);
      return { day, count: days.get(day) ?? 0 };
    }),
    milestones: milestones.sort((a, b) => b.day.localeCompare(a.day)).slice(0, 4),
  };
}
