import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { isPrivateModule, readState } from './modules.js';
import { readGoal } from './goal.js';

const sentences = text => text.replace(/<!--[\s\S]*?-->/gu, '').split(/\r?\n/u)
  .map(line => line.trim()).filter(line => line && !/^(?:#{1,6}(?:\s|$)|[-*_]{3,}$)/u.test(line))
  .map(line => line.replace(/^(?:[-*+]\s+|\d+[.)]\s+)/u, '').trim()).filter(Boolean);
const modified = file => stat(file).then(s => s.mtimeMs, error => {
  if (error.code === 'ENOENT') return 0;
  throw error;
});

export async function readResumeCards(modules) {
  return Promise.all(modules.filter(m => !isPrivateModule(m)).map(async module => {
    const { id, name, directory } = module;
    const [{ state, status }, goal, activeAt, stateAt] = await Promise.all([
      readState(directory), readGoal(directory), modified(join(directory, 'sessions/active.jsonl')), modified(join(directory, 'state.md')),
    ]);
    return {
      moduleId: id, name, status: status.replace(/^STATUS:\s*/u, ''),
      checkpoint: sentences(state.split(/\r?\n/u).slice(1).join('\n'))[0] ?? '',
      goal: sentences(goal?.digest ?? '')[0] ?? '', hasGoal: Boolean(goal), canExam: id !== 'ops',
      activeAt: Math.max(activeAt, stateAt)
    };
  }));
}

export function resumeCard(cards = [], liveModuleId, unsettledTurns = 0) {
  const live = cards.find(c => c.moduleId === liveModuleId);
  const chosen = live ?? cards.toSorted((a, b) => b.activeAt - a.activeAt || a.moduleId.localeCompare(b.moduleId))[0];
  if (!chosen) return null;
  const { activeAt, ...card } = chosen;
  return { ...card, live: Boolean(live), unsettledTurns: live ? unsettledTurns : 0 };
}
