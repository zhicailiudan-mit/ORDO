import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openModuleSession } from '../adapters/module-session.js';
import { readCodexModels } from '../adapters/codex-session.js';
import { openDestination } from '../adapters/open-reference.js';
import { agyCatalog } from '../adapters/agy-session.js';
import { resolveOpenTarget } from '../core/open-target.js';
import { openIncidents } from '../core/incidents.js';
import { openLobby } from '../core/lobby.js';
import { createQuoteDraw } from '../core/quote-deck.js';
import { createWaitingQuotes } from './waiting-quotes.js';
import { readCockpit } from './cockpit-data.js';
import { createModelPicker } from './model-picker.js';
import { brief, unpack } from './presenter-state.js';
import { presenterConnection } from './presenter-connection.js';
import { presenterTurn } from './presenter-turn.js';

export async function createPresenter(workspace, { connect = openModuleSession, discover = readCodexModels, open = openDestination, initialModule, initialPreference, refreshEvery = 850 } = {}) {
  const s = { workspace, connect, discover, open, initialModule, initialPreference, refreshEvery, preference: initialPreference, listener: () => { }, note: '', anchor: '', entries: [], asked: false, archiveReceipt: false, seenBrief: 0 };
  s.readFocus = () => readFile(join(s.workspace, 'global', 'focus.md'), 'utf8').then(brief, () => []);
  s.focus = await s.readFocus();
  s.quotes = createWaitingQuotes(createQuoteDraw(workspace), () => s.listener());
  Object.assign(s, presenterConnection(s), presenterTurn(s));
  s.picker = createModelPicker(async () => {
    const scope = s.mounted;
    const mounted=s.core.snapshot().mounted,preset = mounted?.foreground;
    if(mounted?.engine===null)throw Error('本地记录，无对话引擎。');
    if(mounted?.engine==='claude')return {settings:preset,models:[]};
    const result = preset?.provider === 'agy' ? agyCatalog(preset) : s.connected?.models ? await s.connected.models() :
      await s.discover(s.read().modules.find(({ id }) => id === s.mounted)?.directory ?? s.workspace);
    if (scope === s.mounted && !s.disposed) { s.defaults = result.settings; s.notify(); }
    return result;
  }, () => s.notify(), (choice) => { if (s.core.snapshot().mounted?.foreground?.provider !== 'agy') s.preference = choice; });
  function read() { return unpack(s.core.snapshot()); }

  function notify() {
    if (s.disposed) return;
    const view = s.core.snapshot();
    const waiting = s.pending?.phase && !s.pending.cancelled && (!view.approval || view.revising);
    s.quotes.update(view.home ? null : view.mounted?.id, view.quotes, waiting ? s.pending.at : undefined);
    s.listener();
  }

  function sync() {
    const view = s.read();
    if (view.workspaceUpdate && view.workspaceUpdate !== s.seenWorkspace) {
      s.seenWorkspace = view.workspaceUpdate;
      s.focus = brief(s.seenWorkspace.focus);
    }
    if (view.module !== s.mounted) {
      if (view.home && view.liveSessionId && view.liveSessionId === s.sessionId) {
        s.parkedView = {
          sessionId: s.sessionId, entries: s.entries, anchor: s.anchor, asked: s.asked,
          preference: s.preference, defaults: s.defaults
        };
      }
      s.picker.invalidate();
      s.defaults = undefined;
      s.mounted = view.module;
      s.entries = [];
      s.note = '';
      s.anchor = view.home ? '' : view.conversation;
      s.asked = false;
      if (!view.home && view.liveSessionId === s.parkedView?.sessionId) Object.assign(s, s.parkedView);
      if (!view.home || !view.liveSessionId) s.parkedView = undefined;
    }
    s.sessionId = view.liveSessionId;
    if (s.seenBrief !== view.briefVersion) {
      s.seenBrief = view.briefVersion;
      if (view.mounted) s.entries.push({ type: 'cockpit', data: view.mounted, incidents: openIncidents(view.incidentRecords) });
    }
    if (s.pending && view.activeInput !== undefined && !s.pending.prefix) {
      s.asked = true;
      s.pending.message = s.pending.display ?? view.activeInput;
      if (s.pending.home && s.pending.display) s.pending.message = s.pending.display.replace(/^\s*@\S+\s+/u, '');
      s.pending.prefix = view.conversation;
    }
    s.notify();
  }
  Object.assign(s, { read, notify, sync, preferred: view => view.mounted?.foreground?.provider === 'agy' ? view.mounted.foreground : s.preference ?? view.mounted?.foreground });
  s.core = await openLobby(s.workspace, { connect: s.observedConnection, openFile: s.open, describeModule: readCockpit, initialModule: s.initialModule });
  s.dispose = s.core.listen(s.sync);
  s.watcher = s.refreshEvery > 0 && setInterval(() => { if (!s.pending) void s.core.checkWorkspace(); }, s.refreshEvery);
  s.watcher?.unref?.();
  s.sync();
  return {
    async refreshWorkspace(id,authorization=false) {if(authorization&&s.pending)await s.connected?.close();if(id && s.read().module===id)await s.core.releaseModule?.(id);await s.core.checkWorkspace();},
    snapshot() {
      const view = s.read();
      const live = s.pending?.prefix ? [{ type: 'user', text: s.pending.message, examAt: view.exam?.startedAt },
      ...(s.pending.reply ? [{ type: 'agent', text: s.pending.reply, elapsed: s.pending.elapsed, modelSettings: s.pending.modelSettings, examAt: view.exam?.startedAt }] : [])] : [];
      const examNotice = view.exam?.timedOut && view.notice && !view.approval ? view.notice : '';
      return {
        ...view, incidents: openIncidents(view.incidentRecords), focus: s.focus, cockpit: view.mounted,
        quickStart: Boolean(view.mounted && !s.asked && !view.approval && !view.exam && !view.examRequest),
        note: [s.note, examNotice, view.reviewHint, view.editWarning].filter((v, i, arr) => v && arr.indexOf(v) === i).join('\n'),
        archiveReceipt: s.archiveReceipt, waitingQuote: s.quotes.current,
        modelSettings: s.pending?.modelSettings ?? s.preferred(view) ?? s.connected?.settings ?? s.defaults,
        modelMenu: s.picker.menu,
        entries: [...s.entries, ...live], busy: view.busy || Boolean(s.pending),
        waiting: s.pending?.phase && (!view.approval || view.revising) ? {
          phase: s.pending.phase, at: s.pending.at, requestId: s.pending.requestId,
          lastEvent: s.pending.lastEvent, activity: s.pending.activity, cancelled: s.pending.cancelled
        } : undefined
      };
    },
    listen(onChange) {
      s.listener = onChange;
      return () => { s.listener = () => { }; };
    },
    submit: s.submit,
    turnInput: id => s.core.turnInput(id),
    turnChange: id => s.core.turnChange(id),
    async openReference(value) {
      const view = s.read();
      if (view.exam || view.approval) throw new Error('当前视图不打开引用。');
      const module = view.home ? undefined : view.modules.find(({ id }) => id === view.module);
      const target = await resolveOpenTarget(s.workspace, module, value, { existingOnly: true });
      if (s.disposed || s.read().module !== view.module || s.read().exam || s.read().approval) return;
      await s.open(target);
      return target.page ? `已打开 PDF 第 ${target.page} 页` : target.line ? `已在 Zed 定位到第 ${target.line} 行` : '已打开引用';
    },
    sendFirst: (input) => s.submit(input, { first: true }),
    quickKey: (key) => s.submit('', { quick: key }),
    async modelCatalog() {
      await s.core.checkWorkspace();
      if(s.core.snapshot().routingChanged)throw Error('模块授权已变化，请重新进入后选择模型。');
      const catalog = await s.picker.catalog();
      return { ...catalog, current: s.preferred(s.core.snapshot()) ?? s.connected?.settings ?? catalog.current };
    },
    setModel: (model, effort, revision) => s.picker.select(model, effort, revision),
    modelKey: (name) => s.picker.key(name),
    selectedModel: () => s.preference,
    interrupt() {
      if (!s.pending?.phase || s.pending.phase === 'checking' || s.pending.cancelled) return;
      s.pending.cancelled = true;
      s.connected?.interrupt?.();
      s.notify();
    },
    async shutdown() {
      s.disposed = true;
      s.quotes.stop();
      clearInterval(s.watcher);
      s.dispose();
      await s.core.shutdown();
    },
  };
}
