import { turnInterrupted } from '../adapters/codex-session.js';
import { agentStart } from './presenter-state.js';

export function presenterConnection(s) {
  async function observedConnection(options) {
    const session = await s.connect(options);
    s.connected = session;
    const pinned = options.foreground?.provider === 'agy';
    s.defaults = session.settings ?? s.defaults;
    return {
      refreshContext(context) { return session.refreshContext(context); },
      ...(session.steward && { steward: (...a) => session.steward(...a) }),
      ...(session.refreshSteward && { refreshSteward: (...a) => session.refreshSteward(...a) }),
      ...(session.steer && { steer: (...a) => session.steer(...a) }),
      close() {
        if (s.connected === session) s.connected = undefined;
        return session.close();
      },
      async send(text, delta, settings) {
        const turn = s.pending;
        if (!turn) return session.send(text, delta, settings);
        if (turn.cancelled) throw Object.assign(new Error('已中止本轮。'), { code: turnInterrupted });
        turn.phase = 'reasoning';
        turn.lastEvent = performance.now();
        turn.modelSettings = s.preferred(s.core.snapshot()) ?? session.settings;
        s.notify();
        try {
          const answer = await session.send(text, delta && ((chunk) => {
            delta(chunk);
            const now = s.read().text;
            if (turn.prefix && now.startsWith(turn.prefix + agentStart(s.core.snapshot()))) {
              turn.reply = now.slice(turn.prefix.length + agentStart(s.core.snapshot()).length);
            }
          }), {
            ...settings, ...(!pinned && s.preference), onProgress(event) {
              turn.lastEvent = performance.now();
              if (Object.hasOwn(event, 'activity')) turn.activity = event.activity;
              if (event.model && event.model !== turn.modelSettings?.model) turn.modelSettings = { model: event.model };
              s.notify();
            }
          });
          if (turn.cancelled) throw Object.assign(new Error('已中止本轮。'), { code: turnInterrupted });
          turn.phase = 'checking';
          turn.activity = undefined;
          turn.elapsed = performance.now() - turn.at;
          s.notify();
          return answer;
        } catch (error) {
          turn.failed = true;
          turn.elapsed = performance.now() - turn.at;
          throw error;
        }
      },
    };
  }
  return { observedConnection };
}
