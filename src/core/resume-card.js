import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { isPrivateModule, readState } from './modules.js';
import { readGoal } from './goal.js';
import { projectCheckpoint } from './checkpoint.js';

const modified = file => stat(file).then(s => s.mtimeMs, error => {
  if (error.code === 'ENOENT') return 0;
  throw error;
});

export async function readResumeCards(modules) {
  return Promise.all(modules.filter(m => !isPrivateModule(m) && !m.archivedAt).map(async module => {
    const { id, name, directory } = module;
    const [{ state }, goal, activeAt, stateAt] = await Promise.all([
      readState(directory), readGoal(directory), modified(join(directory, 'sessions/active.jsonl')), modified(join(directory, 'state.md')),
    ]);
    const projection=projectCheckpoint(state,name,goal);
    return {
      moduleId: id, name, ...projection,status:projection.title,
      checkpoint:projection.nextAction??'',goal:projection.goalLabel??'',hasGoal: Boolean(goal), canExam: id !== 'ops',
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
