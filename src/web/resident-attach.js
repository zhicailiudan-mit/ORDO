import { callHost } from './resident-control.js';
import { driveTerminal } from '../tui/terminal.js';
import { readWindowsClipboard, writeWindowsClipboard } from '../adapters/windows-clipboard.js';

// A view/controller of the resident presenter, never a second workspace writer or provider session.
export async function residentPresenter(dir) {
  let view, listener = () => {}, disposed = false, polling = false, notice = '';
  async function refresh() {
    const next = await callHost(dir, 'manage', { command: 'terminal-state' });
    const offset = performance.now() - next.serverNow;
    if (next.waiting) next.waiting = { ...next.waiting, at: next.waiting.at + offset, lastEvent: next.waiting.lastEvent + offset };
    view = next;
    listener();
  }
  await refresh();
  const timer = setInterval(() => {
    if (disposed || polling) return;
    polling = true;
    void refresh().catch(() => { view = { ...view, stopped: true }; listener(); }).finally(() => { polling = false; });
  }, 200);
  async function action(name, fields = {}) {
    notice = '';
    try {
      await callHost(dir, 'manage', { command: 'terminal-action', action: name,
        generation: view.generation, approvalKey: view.approvalKey, ...fields });
      await refresh();
    } catch (error) {
      notice = error.message;
      listener();
    }
  }
  return {
    snapshot: () => ({ ...view, note: [view.note, notice].filter(Boolean).join('\n') }),
    listen(next) { listener = next; return () => { listener = () => {}; }; },
    submit: (text, options) => action('submit', { text, options }),
    sendFirst: text => action('submit', { text, options: { first: true } }),
    quickKey: key => action('quick', { key }), modelKey: key => action('modelKey', { key }),
    setModel: (model, effort, revision) => action('setModel', { model, effort, revision }),
    modelCatalog: () => callHost(dir, 'manage', { command: 'terminal-models' }),
    interrupt: () => action('cancel'), openReference: value => action('openReference', { value }),
    shutdown() { disposed = true; clearInterval(timer); },
  };
}

export async function attachResidentTerminal(dir, workspace) {
  const presenter = await residentPresenter(dir);
  const stop = new AbortController();
  try {
    await driveTerminal(presenter, { clipboard: () => readWindowsClipboard(workspace), copyText: writeWindowsClipboard,
      resident: { signal: stop.signal, leaveHint: '关闭终端或按 Ctrl+\\ 分离；独立宿主继续运行。' } });
  } finally { presenter.shutdown(); }
}
