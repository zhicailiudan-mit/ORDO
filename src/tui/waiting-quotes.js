const delay = 2000;
const dwell = 10_000;
const find = (pools, key) => pools.local?.find(q => q.key === key) ?? pools.global?.find(q => q.key === key);

// One clock per presenter. Rendering, polling or reconnecting only reads current.
export function createWaitingQuotes(draw, notify) {
  let current = null, run, timer;
  function stop() { clearTimeout(timer); run = undefined; current = null; }
  function schedule(turn, when) {
    timer = setTimeout(async () => {
      if (run !== turn) return;
      await draw(turn.scope, turn.pools, (item) => {
        const latest = run === turn && find(turn.pools, item.key);
        if (!latest) return false;
        current = latest; notify(); return true;
      });
      if (run !== turn) return;
      const slot = Math.max(0, Math.floor((performance.now() - turn.first) / dwell));
      schedule(turn, turn.first + (slot + 1) * dwell);
    }, Math.max(0, Math.ceil(when - performance.now())));
    timer.unref?.();
  }
  return {
    get current() { return current; },
    update(scope, pools, at) {
      if (at === undefined || !(pools?.local?.length || pools?.global?.length)) { stop(); return; }
      if (run && run.scope === scope && run.at === at) {
        if (run.pools !== pools && current) current = find(pools, current.key) ?? null;
        run.pools = pools;
        return;
      }
      stop(); run = {scope, pools, at, first: at + delay}; schedule(run, run.first);
    },
    stop,
  };
}
