import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openCodexSession, readCodexModels, turnInterrupted } from '../adapters/codex-session.js';
import { openEditorWindow } from '../adapters/editor-window.js';
import { openIncidents } from '../core/incidents.js';
import { openLobby } from '../core/lobby.js';
import { openingPrompt, readCockpit } from './cockpit-data.js';
import { createModelPicker } from './model-picker.js';

const agentStart = '\n\nCodex: ';
const brief = (source) => source.replace(/^\uFEFF/u, '').replace(/<!--[\s\S]*?-->/gu, '').split(/\r?\n/)
  .map((line) => line.trim()).filter((line) => line && !/^(?:#{1,6}(?:\s|$)|[-*_]{3,}$)/u.test(line))
  .map((line) => line.replace(/^(?:[-*+]\s+|\d+[.)]\s+)/u, '').trim()).filter(Boolean).slice(0, 3);

function unpack(view) {
  const [, module, mode, count] = /MODULE: (\S+) \| MODE: (\S+) \| HYGIENE: (?:CLEAN|DIRTY \((\d+)\))$/u
    .exec(view.header) ?? [];
  return { ...view, module, mode, count: Number(count ?? 0),
    text: view.approval ? view.body :
      [view.conversation, view.reply && 'Codex: ' + view.reply, view.notice].filter(Boolean).join('\n\n') };
}

function takeAlerts(text, incidents) {
  const alerts = [];
  for (const { id, description, source, origin } of incidents.toReversed()) {
    if (source !== 'auto' || origin !== 'live') continue;
    const suffix = `\n\n系统：卫生提醒 ${id} · ${description}`;
    if (text.endsWith(suffix)) {
      text = text.slice(0, -suffix.length);
      alerts.unshift({ type: 'alert', text: description, id });
    }
  }
  return [text, alerts];
}

export async function createPresenter(workspace, { connect = openCodexSession, discover = readCodexModels,
  edit = openEditorWindow, initialModule } = {}) {
  const readFocus = () => readFile(join(workspace, 'global', 'focus.md'), 'utf8').then(brief, () => []);
  let core, pending, mounted, note = '', anchor = '', entries = [], notify = () => {};
  let asked = false, focus = await readFocus(), seenBrief = 0;
  let connected, defaults, preference;
  let attachment, seenWorkspace, editorNotice, disposed = false;
  const editors = new Set();
  const picker = createModelPicker(async () => {
    const result = connected?.models ? await connected.models() :
      await discover(read().modules.find(({ id }) => id === mounted)?.directory ?? workspace);
    defaults = result.settings;
    return result;
  }, () => notify(), (choice) => { preference = choice; });

  function read() { return unpack(core.snapshot()); }

  async function openEditor(target, module) {
    let window;
    window = await edit(target, (event) => {
      if (disposed) return;
      if (event.type === 'saved' || event.type === 'done') void core.reloadAfterEdit();
      if (event.type === 'done') editors.delete(window);
      if (event.error) editorNotice = event.error;
      if (event.type === 'selection') {
        const { path, first, last, text, modified } = event;
        if (!module || mounted !== module) {
          editorNotice = module ? `请先切回 ${module} 再附上这个窗口的选区。` : '请从目标模块打开文件后再附上选区。';
        } else if (typeof path === 'string' && typeof text === 'string' && text && Buffer.byteLength(text) <= 32768 &&
          Number.isSafeInteger(first) && Number.isSafeInteger(last) && first >= 1 && last >= first && last - first < 200) {
          const nativePath = process.platform === 'win32' ? path.replace(/^\/([a-z])\//iu, '$1:/') : path;
          attachment = { module, data: { path: nativePath, first, last, text, modified: Boolean(modified) } };
          editorNotice = undefined;
        }
      }
      notify();
    });
    if (disposed) await window.detach();
    else editors.add(window);
  }

  async function observedConnection(options) {
    const session = await connect(options);
    connected = session;
    defaults = session.settings ?? defaults;
    return {
      refreshContext(context) { return session.refreshContext(context); },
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
        turn.modelSettings = preference ?? session.settings;
        notify();
        try {
          const answer = await session.send(text, delta && ((chunk) => {
            delta(chunk);
            const now = read().text;
            if (turn.prefix && now.startsWith(turn.prefix + agentStart)) {
              turn.reply = now.slice(turn.prefix.length + agentStart.length);
            }
          }), { ...settings, ...preference, onProgress(event) {
            turn.lastEvent = performance.now();
            if (Object.hasOwn(event, 'activity')) turn.activity = event.activity;
            if (event.model) turn.modelSettings = { model: event.model };
            notify();
          } });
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
      mounted = view.module;
      entries = [];
      note = '';
      anchor = view.home ? '' : view.conversation;
      asked = false;
      attachment = editorNotice = undefined;
    }
    if (seenBrief !== view.briefVersion) {
      seenBrief = view.briefVersion;
      if (view.mounted) entries.push({ type: 'cockpit', data: view.mounted, incidents: openIncidents(view.incidentRecords) });
    }
    if (pending && view.activeInput !== undefined && !pending.prefix) {
      asked = true;
      pending.message = view.activeInput;
      pending.prefix = view.conversation;
    }
    notify();
  }

  core = await openLobby(workspace, { connect: observedConnection, openEditor, describeModule: readCockpit, initialModule });
  const dispose = core.listen(sync);
  sync();

  async function settle(turn) {
    const view = read();
    if (view.home && (turn.input.trim() === '/list' || !turn.home)) {
      focus = await readFocus();
    }
    if (turn.prefix && view.text.startsWith(turn.prefix)) {
      if (attachment === turn.attachment) attachment = undefined;
      const [tail, flags] = takeAlerts(view.text.slice(turn.prefix.length), view.incidentRecords.filter(({ id }) => !turn.oldIds.has(id)));
      entries.push({ type: 'user', text: turn.message, attachment: turn.attachment?.data });
      if (tail.startsWith(agentStart)) {
        const body = tail.slice(agentStart.length);
        const extra = turn.reply && body.startsWith(turn.reply) ? body.slice(turn.reply.length) : '';
        const suffix = turn.failed || /^\n\n系统：卫生提醒未记账/u.test(extra) ? extra : '';
        entries.push({ type: 'agent', text: suffix ? turn.reply : body, elapsed: turn.elapsed, modelSettings: turn.modelSettings });
        if (suffix.trim()) entries.push({ type: 'notice', text: suffix.trim() });
      } else if (tail.trim()) entries.push({ type: 'notice', text: tail.trim() });
      entries.push(...flags);
      anchor = view.text;
    } else if (!view.home && !view.approval && view.text.startsWith(anchor)) {
      note = view.text.slice(anchor.length).trim();
      if (note.startsWith('错误：')) {
        entries.push({ type: 'notice', text: note });
        anchor = view.text;
        note = '';
      }
    } else if (view.home && !view.stopped) note = view.notice;
    pending = undefined;
    notify();
  }

  function submit(input, { first = false, quick } = {}) {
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
    if (quick !== undefined && (asked || !view.mounted || view.approval || attachment)) return;
    if (!input.trim() && quick === undefined) return;
    if (!first && !view.approval && input.trim() === '/model') return picker.open(preference ?? connected?.settings);
    if (quick === '2') input = '/edit note';
    const opening = quick === 'enter' || quick === '1';
    const phase = (view.approval ? /^other\s+\S/u.test(input.trim()) : opening || first ||
      (!view.home && !input.trimStart().startsWith('/')) || /^\s*(?:@|\/close(?:\s|$))/u.test(input))
      ? 'mounting' : undefined;
    const turn = { input, home: view.home, oldIds: new Set(view.incidentRecords.map(({ id }) => id)),
      phase, at: performance.now(), attachment };
    pending = turn;
    note = '';
    notify();
    async function dispatch() {
      if (opening) {
        await core.reloadAfterEdit();
        const latest = read();
        if (disposed || latest.editWarning) return;
        input = openingPrompt(latest.mounted, openIncidents(latest.incidentRecords), quick);
      }
      return core.submit(input, { attachment: turn.attachment, asMessage: first || opening });
    }
    turn.done = dispatch().then(() => settle(turn));
    return turn.done;
  }

  return {
    snapshot() {
      const view = read();
      const live = pending?.prefix ? [{ type: 'user', text: pending.message, attachment: pending.attachment?.data },
        ...(pending.reply ? [{ type: 'agent', text: pending.reply, elapsed: pending.elapsed, modelSettings: pending.modelSettings }] : [])] : [];
      return { ...view, incidents: openIncidents(view.incidentRecords), focus, cockpit: view.mounted,
        quickStart: Boolean(view.mounted && !asked && !view.approval),
        note: [note, editorNotice, view.editWarning].filter(Boolean).join('\n'), attachment: attachment?.data,
        modelSettings: pending?.modelSettings ?? preference ?? connected?.settings ?? defaults,
        modelMenu: picker.menu,
        entries: [...entries, ...live], busy: view.busy || Boolean(pending),
        waiting: pending?.phase && (!view.approval || view.revising) ? { phase: pending.phase, at: pending.at,
          lastEvent: pending.lastEvent, activity: pending.activity, cancelled: pending.cancelled } : undefined };
    },
    listen(listener) {
      notify = listener;
      return () => { notify = () => {}; };
    },
    submit,
    sendFirst: (input) => submit(input, { first: true }),
    quickKey: (key) => submit('', { quick: key }),
    removeAttachment() { attachment = undefined; notify(); },
    modelKey: (name) => picker.key(name),
    interrupt() {
      if (!pending?.phase || pending.phase === 'checking' || pending.cancelled) return;
      pending.cancelled = true;
      connected?.interrupt?.();
      notify();
    },
    async shutdown() {
      disposed = true;
      dispose();
      await Promise.allSettled([...editors].map((window) => window.detach()));
      await core.shutdown();
    },
  };
}
