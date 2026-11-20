import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openCodexSession, readCodexModels, turnInterrupted } from '../adapters/codex-session.js';
import { openEditorWindow } from '../adapters/editor-window.js';
import { openIncidents, readIncidents } from '../core/incidents.js';
import { openLobby } from '../core/lobby.js';
import { readOverview } from '../core/overview.js';
import { createModelPicker } from './model-picker.js';

const welcomeEnd = '\n\n直接提问；/close 归档 · /list 回大厅（不保存）。';
const gateEnd = '\n用 /incident close <ID> <回执文件> 结案。\n\n';
const agentStart = '\n\nCodex: ';
const files = ['operator.md', 'focus.md', 'hygiene.md', 'state.md'];
const brief = (source) => source.replace(/^\uFEFF/u, '').replace(/<!--[\s\S]*?-->/gu, '').split(/\r?\n/)
  .map((line) => line.trim()).filter((line) => line && !/^(?:#{1,6}(?:\s|$)|[-*_]{3,}$)/u.test(line))
  .map((line) => line.replace(/^(?:[-*+]\s+|\d+[.)]\s+)/u, '').trim()).filter(Boolean).slice(0, 3);

function unpack(view) {
  const [, module, mode, count] = /MODULE: (\S+) \| MODE: (\S+) \| HYGIENE: (?:CLEAN|DIRTY \((\d+)\))$/u
    .exec(view.header) ?? [];
  const gate = !view.approval && mode === 'GATE' && view.body.startsWith('未闭环 Incident：')
    ? view.body.indexOf(gateEnd) : -1;
  return { ...view, module, mode, count: Number(count ?? 0),
    gate: gate < 0 ? '' : view.body.slice(0, gate) + gateEnd.trimEnd(),
    text: gate < 0 ? view.body : view.body.slice(gate + gateEnd.length) };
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
  edit = openEditorWindow } = {}) {
  const readFocus = () => readFile(join(workspace, 'global', 'focus.md'), 'utf8').then(brief, () => []);
  let core, pending, mounted, receipt, note = '', anchor = '', entries = [], notify = () => {};
  let [focus, [modules, incidents]] = await Promise.all([readFocus(), readOverview(workspace)]);
  let connected, defaults, preference;
  let attachment, seenWorkspace, seenMount, editorNotice, disposed = false;
  const editors = new Set();
  const picker = createModelPicker(async () => {
    const result = connected?.models ? await connected.models() :
      await discover(modules.find(({ id }) => id === mounted)?.directory ?? workspace);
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
      ({ modules, incidents } = seenWorkspace);
      focus = brief(seenWorkspace.focus);
    }
    if (view.module !== mounted) {
      mounted = view.module;
      entries = [];
      note = anchor = '';
      attachment = editorNotice = undefined;
      if (!view.home) {
        const end = view.text.indexOf(welcomeEnd);
        if (end >= 0) {
          anchor = view.text.slice(0, end + welcomeEnd.length);
        }
      }
    }
    if (seenMount !== view.mounted) {
      seenMount = view.mounted;
      receipt = seenMount && { name: seenMount.name, status: seenMount.status.replace(/^STATUS:[ \t]*/u, ''),
        context: [...files, ...(seenMount.hasMemory ? ['memory.md'] : []), 'skills/索引', '资料路径'] };
    }
    if (pending && view.busy && anchor && !pending.prefix) {
      const suffix = '\n\n你: ' + pending.input;
      if (view.text.startsWith(anchor) && view.text.endsWith(suffix)) pending.prefix = view.text;
    }
    notify();
  }

  core = await openLobby(workspace, { connect: observedConnection, openEditor });
  const dispose = core.listen(sync);
  sync();

  async function settle(turn) {
    const view = read();
    const oldIds = new Set(incidents.map(({ id }) => id));
    if (view.home && (turn.input.trim() === '/list' || !turn.home)) {
      await Promise.all([readOverview(workspace).then((data) => { [modules, incidents] = data; }, () => {}),
        readFocus().then((lines) => { focus = lines; })]);
    } else if (view.count !== turn.count || /^\/incident\s/u.test(turn.input.trim())) {
      await readIncidents(workspace).then((next) => { incidents = next; }, () => {});
    }
    if (turn.prefix && view.text.startsWith(turn.prefix)) {
      if (attachment === turn.attachment) attachment = undefined;
      const [tail, flags] = takeAlerts(view.text.slice(turn.prefix.length), incidents.filter(({ id }) => !oldIds.has(id)));
      entries.push({ type: 'user', text: turn.input, attachment: turn.attachment?.data });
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
    } else if (view.home && !view.stopped) {
      // The Core's lobby body ends in a fixed help line followed by its notice.
      const footer = '/list 刷新 · /incident list 查看卫生台账 · /quit 退出。';
      const split = view.text.indexOf(footer);
      note = split < 0 ? view.text : view.text.slice(split + footer.length).trim();
    }
    pending = undefined;
    notify();
  }

  return {
    snapshot() {
      const view = read();
      const live = pending?.prefix ? [{ type: 'user', text: pending.input, attachment: pending.attachment?.data },
        ...(pending.reply ? [{ type: 'agent', text: pending.reply, elapsed: pending.elapsed, modelSettings: pending.modelSettings }] : [])] : [];
      return { ...view, modules, incidents: openIncidents(incidents), focus, receipt,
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
    submit(input) {
      if (pending || picker.menu || !input.trim()) return;
      const { home, count, approval } = read();
      if (!approval && input.trim() === '/model') return picker.open(preference ?? connected?.settings);
      const phase = (approval ? /^other\s+\S/u.test(input.trim()) :
        !input.trimStart().startsWith('/') || /^\s*\/(?:use|close)(?:\s|$)/u.test(input))
        ? 'mounting' : undefined;
      const turn = { input, home, count, phase, at: performance.now(), attachment };
      pending = turn;
      note = '';
      const work = core.submit(input, { attachment });
      if (!work) { pending = undefined; return; }
      notify();
      return work.then(() => settle(turn));
    },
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
