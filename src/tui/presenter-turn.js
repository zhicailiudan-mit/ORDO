import { randomUUID } from 'node:crypto';
import { examOpeningDisplay, parseExamArgs } from '../core/exam.js';
import { openIncidents } from '../core/incidents.js';
import { openingDisplay, openingPrompt } from './cockpit-data.js';
import { agentStart, takeAlerts } from './presenter-state.js';

export function presenterTurn(s) {
  async function settle(turn) {
    const view = s.read();
    if (view.home && (turn.input.trim() === '/list' || !turn.home)) {
      s.focus = await s.readFocus();
    }
    if (turn.prefix && view.text.startsWith(turn.prefix)) {
      const [tail, flags] = takeAlerts(view.text.slice(turn.prefix.length),
        openIncidents(view.incidentRecords).filter(({ id }) => !turn.openIds.has(id)));
      const receipt = view.lastJournalTurn, examAt = view.exam?.startedAt;
      s.entries.push({ type: 'user', text: turn.message, turnId: receipt?.id, examAt });
      if (tail.startsWith(agentStart(view))) {
        const body = tail.slice(agentStart(view).length);
        const extra = turn.reply && body.startsWith(turn.reply) ? body.slice(turn.reply.length) : '';
        const systemNotice = !view.exam && view.notice && body.endsWith('\n\n' + view.notice) ? '\n\n' + view.notice : '';
        const suffix = turn.failed || /^\n\n系统：卫生提醒未记账/u.test(extra) ? extra : systemNotice;
        s.entries.push({ type: 'agent', text: suffix ? body.slice(0, -suffix.length) : body, elapsed: turn.elapsed, modelSettings: turn.modelSettings, receipt, turnId: receipt?.id, examAt });
        if (suffix.trim()) s.entries.push({ type: 'notice', text: suffix.trim(), examAt });
      } else if (tail.trim()) s.entries.push({ type: 'notice', text: tail.trim(), examAt });
      s.entries.push(...flags);
      s.anchor = view.text;
    } else if (!view.home && !view.approval && view.text.startsWith(s.anchor)) {
      s.note = view.text.slice(s.anchor.length).trim();
      if (s.note.startsWith('错误：') || s.note.startsWith('系统：')) {
        s.entries.push({ type: 'notice', text: s.note.replace(/^系统：/u, ''), examAt: view.exam?.startedAt });
        s.anchor = view.text;
        s.note = '';
      }
    } else if (view.home && !view.stopped) {
      s.note = view.notice;
      s.archiveReceipt = !turn.home && Boolean(s.note);
    }
    s.pending = undefined;
    s.notify();
  }

  function submit(input, { first = false, quick, display, attachments, folded = false, learningTarget } = {}) {
    if (s.picker.menu || s.disposed) return;
    const view = s.read();
    if (s.pending) {
      if (!first && input.trim() === '/brief' && s.pending.prefix && view.mounted && !view.approval && !s.pending.brief) {
        s.pending.brief = true;
        return s.pending.done.then(() => {
          if (s.read().module === view.module) return s.submit('/brief');
        });
      }
      return;
    }
    if (quick !== undefined && (s.asked || !view.mounted || view.approval || view.examRequest)) return;
    if (!input.trim() && quick === undefined) return;
    if (!first && !folded && !view.approval && input.trim() === '/model') return s.picker.open(s.preferred(view) ?? s.connected?.settings);
    if (quick === '2') input = '/open note';
    const opening = quick === 'enter' || quick === '1';
    const trimmed = input.trim();
    const examParsed = !first && !folded && !view.home && view.module !== 'ops' && !view.approval && /^\/exam(?:\s|$)/iu.test(trimmed)
      ? parseExamArgs(trimmed.slice('/exam'.length)) : undefined;
    const examStart = examParsed?.action === 'start' && !view.exam;
    const examEnd = (examParsed?.action === 'end' || (!first && !folded && !view.home && !view.approval && /^\/explain$/iu.test(trimmed))) && Boolean(view.exam);
    const phase = (view.approval ? /^other\s+\S/u.test(trimmed) : opening || first || examStart && view.mounted?.hasGoal || examEnd ||
      (!view.home && !input.trimStart().startsWith('/')) || /^\s*(?:@|\/close\s+review\s*$)/u.test(input))
      ? 'mounting' : undefined;
    const turn = {
      input, requestId: randomUUID(), home: view.home, openIds: new Set(openIncidents(view.incidentRecords).map(({ id }) => id)),
      phase, at: performance.now(), display: display ?? (examStart ? examOpeningDisplay({ ...examParsed, learningTarget })
        : view.examRequest && !trimmed.startsWith('/') ? '确认考核范围：' + input : undefined),
    };
    s.pending = turn;
    s.note = '';
    s.archiveReceipt = false;
    s.notify();
    async function dispatch() {
      if (opening) {
        await s.core.checkWorkspace();
        const latest = s.read();
        if (s.disposed || latest.editWarning) return;
        const activeIncidents = openIncidents(latest.incidentRecords);
        input = openingPrompt(latest.mounted, activeIncidents, quick);
        turn.display = openingDisplay(latest.mounted, activeIncidents, quick);
      }
      return s.core.submit(input, { attachments, asMessage: first || opening || folded, learningTarget });
    }
    turn.done = dispatch().then(() => s.settle(turn));
    return turn.done;
  }
  return { settle, submit };
}
