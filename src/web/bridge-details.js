import { readModule, isPrivateModule,engineOf } from '../core/modules.js';
import { moduleLedger } from '../core/workbench.js';
import { readGoalMap } from '../core/goal-map.js';

export function bridgeDetails(presenter, state, invalid) {
  // Route by mounted module, never by a browser-supplied file path. Recheck across I/O.
  function scope(id, rev, allowPrivate = false) {
    const v = presenter.snapshot(), mod = v.modules.find(m => m.id === id);
    if (!mod || state().selected !== id || state().revision !== rev || v.routingChanged || v.exam || v.examRequest || (!allowPrivate && isPrivateModule(mod)))
      throw invalid(409, '模块或考核状态已变化，请返回当前对话。');
    return mod;
  }
  async function diskScope(id, rev) {
    const mod = scope(id, rev), live = await readModule(mod.directory).catch(() => null);
    if (!live || isPrivateModule(live) || engineOf(live)!==engineOf(mod) || live.profile !== mod.profile || JSON.stringify(live.foreground) !== JSON.stringify(mod.foreground))
      throw invalid(409, '模块配置已改变，请重新进入。');
    return scope(id, rev);
  }
  async function ledger(id, rev) {
    const data = await moduleLedger(await diskScope(id, rev));
    await diskScope(id, rev); return data;
  }
  async function goalMap(id, rev) {
    const mod = await diskScope(id, rev), { cockpit, entries } = presenter.snapshot();
    if (!presenter.snapshot().mounted?.hasGoal) throw invalid(404, '本模块还没有目标纲领。');
    const { evidence } = await moduleLedger(mod);
    const completed = new Set(entries.filter(e => e.receipt?.completed && e.receipt.mode !== 'EXAM').map(e => e.turnId));
    const current = entries.filter(e => e.type === 'user' && completed.has(e.turnId)).map(e => ({ turnId: e.turnId, text: e.text }));
    const discussions = [...new Map([...state().recentQuestions, ...current].map(q => [q.turnId, q])).values()].slice(-30);
    scope(id, rev); const data = await readGoalMap(mod.directory, { checkpoint: cockpit?.checkpoint, status: cockpit?.statusLine, evidence, discussions });
    await diskScope(id, rev); if (!data) throw invalid(404, '本模块还没有目标纲领。');
    return data;
  }
  function turnInput(id, rev, turn) {
    scope(id, rev, true);
    const data = typeof turn === 'string' && turn.length <= 100 && presenter.turnInput?.(turn);
    if (!data) throw invalid(404, '本轮的原始输入没有留存，无法逐字还原。');
    return data;
  }
  return { ledger, goalMap, turnInput };
}
