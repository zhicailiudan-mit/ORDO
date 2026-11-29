import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { openModuleSession } from '../adapters/module-session.js';
import { agyCatalog } from '../adapters/agy-session.js';
import { readCodexModels, turnInterrupted } from '../adapters/codex-session.js';
import { openDestination } from '../adapters/open-reference.js';
import { resolveOpenTarget } from '../core/open-target.js';
import { examOpeningDisplay, parseExamArgs } from '../core/exam.js';
import { liveIncidentNotice, openIncidents } from '../core/incidents.js';
import { openLobby } from '../core/lobby.js';
import { createQuoteDraw } from '../core/quote-deck.js';
import { createWaitingQuotes } from './waiting-quotes.js';
import { openingDisplay, openingPrompt, readCockpit } from './cockpit-data.js';
import { createModelPicker } from './model-picker.js';
const label = view => view.mounted?.foreground?.provider === 'agy' ? 'agy' : 'Codex';
const agentStart = view => '\n\n' + label(view) + ': ';
const brief = (source) => source.replace(/^\uFEFF/u, '').replace(/<!--[\s\S]*?-->/gu, '').split(/\r?\n/)
  .map((line) => line.trim()).filter((line) => line && !/^(?:#{1,6}(?:\s|$)|[-*_]{3,}$)/u.test(line))
  .map((line) => line.replace(/^(?:[-*+]\s+|\d+[.)]\s+)/u, '').trim()).filter(Boolean).slice(0, 3);
function unpack(view) {
  const [, module, mode, count] = /MODULE: (\S+) \| MODE: (\S+) \| HYGIENE: (?:CLEAN|DIRTY \((\d+)\))$/u
    .exec(view.header) ?? [];
  return { ...view, module, mode, count: Number(count ?? 0),
    text: view.approval ? view.body :
      [view.conversation, view.reply && label(view) + ': ' + view.reply, view.notice].filter(Boolean).join('\n\n') };
}
function takeAlerts(text, incidents) {
  const alerts = [];
  for (const incident of incidents.toReversed()) {
    const { id, description, source, origin, history } = incident;
    const reopened = history?.at(-1)?.kind === 'reopen';
    if (!reopened && (source !== 'auto' || origin !== 'live')) continue;
    const suffix = '\n\n系统：' + liveIncidentNotice(incident);
    if (text.endsWith(suffix)) {
      text = text.slice(0, -suffix.length);
      alerts.unshift({ type: 'alert', text: reopened ? history.at(-1).reason : description, id, reopened });
    }
  }
  return [text, alerts];
}

export async function createPresenter(workspace, { connect = openModuleSession,
  discover = readCodexModels, open = openDestination, initialModule, initialPreference, refreshEvery = 850 } = {}) {
  const readFocus = () => readFile(join(workspace, 'global', 'focus.md'), 'utf8').then(brief, () => []);
  let core, pending, mounted, note = '', anchor = '', entries = [], listener = () => {};
  const quotes = createWaitingQuotes(createQuoteDraw(workspace), () => listener());
  let archiveReceipt = false;
  let asked = false, focus = await readFocus(), seenBrief = 0;
  let connected, defaults, preference = initialPreference;
  let seenWorkspace, disposed = false;
  const picker = createModelPicker(async () => {
    const scope = mounted;
    const preset = core.snapshot().mounted?.foreground;
    const result = preset?.provider === 'agy' ? agyCatalog(preset) : connected?.models ? await connected.models() :
      await discover(read().modules.find(({ id }) => id === mounted)?.directory ?? workspace);
    if (scope === mounted && !disposed) { defaults = result.settings; notify(); }
    return result;
  }, () => notify(), (choice) => { if (core.snapshot().mounted?.foreground?.provider !== 'agy') preference = choice; });

  function read() { return unpack(core.snapshot()); }
  const preferred = view => view.mounted?.foreground?.provider === 'agy' ? view.mounted.foreground : preference ?? view.mounted?.foreground;

  function notify() {
    if (disposed) return;
    const view = core.snapshot();
    const waiting = pending?.phase && !pending.cancelled && (!view.approval || view.revising);
    quotes.update(view.home ? null : view.mounted?.id, view.quotes, waiting ? pending.at : undefined);
    listener();
  }

  async function observedConnection(options) {
    const session = await connect(options);
    connected = session;
    const pinned = options.foreground?.provider === 'agy';
    defaults = session.settings ?? defaults;
    return {
      refreshContext(context) { return session.refreshContext(context); },
      ...(session.steward && { steward: (...a) => session.steward(...a) }),
      ...(session.refreshSteward && { refreshSteward: (...a) => session.refreshSteward(...a) }),
      ...(session.steer && { steer: (...a) => session.steer(...a) }),
      close() {
        if (connected === session) connected = undefined;
        return session.close();
      },
      async send(text, delta, settings) {
        const turn = pending;
        if (!turn) return session.send(text, delta, settings);
        if (turn.cancelled) throw Object.assign(new Error('已中止本轮。'), { code: turnInterrupted });
        turn.phase = 'reasoning';
        turn.lastEvent = performance.now();
        turn.modelSettings = preferred(core.snapshot()) ?? session.settings;
        notify();
        try {
          const answer = await session.send(text, delta && ((chunk) => {
            delta(chunk);
            const now = read().text;
            if (turn.prefix && now.startsWith(turn.prefix + agentStart(core.snapshot()))) {
              turn.reply = now.slice(turn.prefix.length + agentStart(core.snapshot()).length);
            }
          }), { ...settings, ...(!pinned && preference), onProgress(event) {
            turn.lastEvent = performance.now();
            if (Object.hasOwn(event, 'activity')) turn.activity = event.activity;
            if (event.model && event.model !== turn.modelSettings?.model) turn.modelSettings = { model: event.model };
            notify();
          } });
          if (turn.cancelled) throw Object.assign(new Error('已中止本轮。'), {code:turnInterrupted});
          turn.phase = 'checking';
          turn.activity = undefined;
          turn.elapsed = performance.now() - turn.at;
          notify();
          return answer;
        } catch (error) {
          turn.failed = true;
          turn.elapsed = performance.now() - turn.at;
          throw error;
        }
      },
    };
  }

  function sync() {
    const view = read();
    if (view.workspaceUpdate && view.workspaceUpdate !== seenWorkspace) {
      seenWorkspace = view.workspaceUpdate;
      focus = brief(seenWorkspace.focus);
    }
    if (view.module !== mounted) {
      picker.invalidate();
      defaults = undefined;
      mounted = view.module;
      entries = [];
      note = '';
      anchor = view.home ? '' : view.conversation;
      asked = false;
    }
    if (seenBrief !== view.briefVersion) {
      seenBrief = view.briefVersion;
      if (view.mounted) entries.push({ type: 'cockpit', data: view.mounted, incidents: openIncidents(view.incidentRecords) });
    }
    if (pending && view.activeInput !== undefined && !pending.prefix) {
      asked = true;
      pending.message = pending.display ?? view.activeInput;
      if (pending.home && pending.display) pending.message = pending.display.replace(/^\s*@\S+\s+/u, '');
      pending.prefix = view.conversation;
    }
    notify();
  }

  core = await openLobby(workspace, { connect: observedConnection, openFile: open, describeModule: readCockpit, initialModule });
  const dispose = core.listen(sync);
  const watcher = refreshEvery > 0 && setInterval(() => { if (!pending) void core.checkWorkspace(); }, refreshEvery);
  watcher?.unref?.();
  sync();

  async function settle(turn) {
    const view = read();
    if (view.home && (turn.input.trim() === '/list' || !turn.home)) {
      focus = await readFocus();
    }
    if (turn.prefix && view.text.startsWith(turn.prefix)) {
      const [tail, flags] = takeAlerts(view.text.slice(turn.prefix.length),
        openIncidents(view.incidentRecords).filter(({ id }) => !turn.openIds.has(id)));
      const receipt = view.lastJournalTurn, examAt = view.exam?.startedAt;
      entries.push({ type: 'user', text: turn.message, turnId:receipt?.id, examAt });
      if (tail.startsWith(agentStart(view))) {
        const body = tail.slice(agentStart(view).length);
        const extra = turn.reply && body.startsWith(turn.reply) ? body.slice(turn.reply.length) : '';
        const systemNotice = !view.exam && view.notice && body.endsWith('\n\n'+view.notice) ? '\n\n'+view.notice : '';
        const suffix = turn.failed || /^\n\n系统：卫生提醒未记账/u.test(extra) ? extra : systemNotice;
        entries.push({ type: 'agent', text: suffix ? body.slice(0,-suffix.length) : body, elapsed: turn.elapsed, modelSettings: turn.modelSettings, receipt, turnId:receipt?.id, examAt });
        if (suffix.trim()) entries.push({ type: 'notice', text: suffix.trim(), examAt });
      } else if (tail.trim()) entries.push({ type: 'notice', text: tail.trim(), examAt });
      entries.push(...flags);
      anchor = view.text;
    } else if (!view.home && !view.approval && view.text.startsWith(anchor)) {
      note = view.text.slice(anchor.length).trim();
      if (note.startsWith('错误：') || note.startsWith('系统：')) {
        entries.push({ type: 'notice', text: note.replace(/^系统：/u, ''), examAt:view.exam?.startedAt });
        anchor = view.text;
        note = '';
      }
    } else if (view.home && !view.stopped) {
      note = view.notice;
      archiveReceipt = !turn.home && Boolean(note);
    }
    pending = undefined;
    notify();
  }

  function submit(input, { first = false, quick, display, attachments, folded = false, learningTarget } = {}) {
    if (picker.menu || disposed) return;
    const view = read();
    if (pending) {
      if (!first && input.trim() === '/brief' && pending.prefix && view.mounted && !view.approval && !pending.brief) {
        pending.brief = true;
        return pending.done.then(() => {
          if (read().module === view.module) return submit('/brief');
        });
      }
      return;
    }
    if (quick !== undefined && (asked || !view.mounted || view.approval || view.examRequest)) return;
    if (!input.trim() && quick === undefined) return;
    if (!first && !folded && !view.approval && input.trim() === '/model') return picker.open(preferred(view) ?? connected?.settings);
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
      input, requestId:randomUUID(), home: view.home, openIds: new Set(openIncidents(view.incidentRecords).map(({ id }) => id)),
      phase, at: performance.now(), display: display ?? (examStart ? examOpeningDisplay({...examParsed,learningTarget})
        : view.examRequest && !trimmed.startsWith('/') ? '确认考核范围：' + input : undefined),
    };
    pending = turn;
    note = '';
    archiveReceipt = false;
    notify();
    async function dispatch() {
      if (opening) {
        await core.checkWorkspace();
        const latest = read();
        if (disposed || latest.editWarning) return;
        const activeIncidents = openIncidents(latest.incidentRecords);
        input = openingPrompt(latest.mounted, activeIncidents, quick);
        turn.display = openingDisplay(latest.mounted, activeIncidents, quick);
      }
      return core.submit(input, { attachments, asMessage: first || opening || folded, learningTarget });
    }
    turn.done = dispatch().then(() => settle(turn));
    return turn.done;
  }

  return {
    snapshot() {
      const view = read();
      const live = pending?.prefix ? [{ type: 'user', text: pending.message, examAt:view.exam?.startedAt },
        ...(pending.reply ? [{ type: 'agent', text: pending.reply, elapsed: pending.elapsed, modelSettings: pending.modelSettings, examAt:view.exam?.startedAt }] : [])] : [];
      const examNotice = view.exam?.timedOut && view.notice && !view.approval ? view.notice : '';
      return { ...view, incidents: openIncidents(view.incidentRecords), focus, cockpit: view.mounted,
        quickStart: Boolean(view.mounted && !asked && !view.approval && !view.exam && !view.examRequest),
        note: [note, examNotice, view.reviewHint, view.editWarning].filter((v, i, arr) => v && arr.indexOf(v) === i).join('\n'),
        archiveReceipt, waitingQuote: quotes.current,
        modelSettings: pending?.modelSettings ?? preferred(view) ?? connected?.settings ?? defaults,
        modelMenu: picker.menu,
        entries: [...entries, ...live], busy: view.busy || Boolean(pending),
        waiting: pending?.phase && (!view.approval || view.revising) ? { phase: pending.phase, at: pending.at, requestId:pending.requestId,
          lastEvent: pending.lastEvent, activity: pending.activity, cancelled: pending.cancelled } : undefined };
    },
    listen(onChange) {
      listener = onChange;
      return () => { listener = () => {}; };
    },
    submit,
    turnInput: id => core.turnInput(id),
    turnChange: id => core.turnChange(id),
    async openReference(value) {
      const view = read();
      if (view.exam || view.approval) throw new Error('当前视图不打开引用。');
      const module = view.home ? undefined : view.modules.find(({ id }) => id === view.module);
      const target = await resolveOpenTarget(workspace, module, value, { existingOnly: true });
      if (disposed || read().module !== view.module || read().exam || read().approval) return;
      await open(target);
      return target.page ? `已打开 PDF 第 ${target.page} 页` : target.line ? `已在 Zed 定位到第 ${target.line} 行` : '已打开引用';
    },
    sendFirst: (input) => submit(input, { first: true }),
    quickKey: (key) => submit('', { quick: key }),
    async modelCatalog() {
      const catalog = await picker.catalog();
      return { ...catalog, current: preferred(core.snapshot()) ?? connected?.settings ?? catalog.current };
    },
    setModel: (model, effort, revision) => picker.select(model, effort, revision),
    modelKey: (name) => picker.key(name),
    selectedModel: () => preference,
    interrupt() {
      if (!pending?.phase || pending.phase === 'checking' || pending.cancelled) return;
      pending.cancelled = true;
      connected?.interrupt?.();
      notify();
    },
    async shutdown() {
      disposed = true;
      quotes.stop();
      clearInterval(watcher);
      dispose();
      await core.shutdown();
    },
  };
}
