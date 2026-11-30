import { drawMethods, changeHeadline } from './change-record.js';
import { drawRoute } from './learning-route.js';
import { fetchGoal, fetchLedger } from './api.js';
import { button, el, locked } from './detail-ui.js';
import { createExamSheet } from './exam-sheet.js';

const SUN_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3"/><path d="M8 1.5v1.8M8 12.7v1.8M1.5 8h1.8M12.7 8h1.8M3.4 3.4l1.3 1.3M11.3 11.3l1.3 1.3M12.6 3.4l-1.3 1.3M4.7 11.3l-1.3 1.3"/></svg>';
const MOON_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 9.8A5.2 5.2 0 1 1 6.2 3a4.2 4.2 0 0 0 6.8 6.8Z"/></svg>';

export function createWorkbench({ getState, submit, putDraft, render, gate, auth, transient, follow }) {
  const $ = id => document.getElementById(id), main = $('main'), content = $('content');
  const views = { route: $('route-view'), methods: $('method-view') };
  const nav = $('view-tabs'), stream = $('show-stream'), route = $('show-route');
  const methods = $('methods-btn'), change = $('latest-change'), test = $('exam-btn'), profile = $('profile-btn');
  const examStrip = $('exam-strip'), examLabel = $('exam-label'), examClock = $('exam-clock'), examLine = $('exam-line');
  let view = '', scope = '', ctl, clock, scroll = 0, release = () => {}, choices = null, choiceModule;

  const token = s => s?.module + '|' + s?.closeRevision;
  const valid = (s, k) => Boolean(s?.module && !locked(s) && !s.approval && s.capabilities?.[k === 'route' ? 'goalMap' : 'ledger']);

  const examSheet = createExamSheet({
    dialog: $('exam-dialog'), titleEl: $('exam-title'), bodyEl: $('exam-body'), closeBtn: $('exam-close'),
    getState, gate, submit,
  });

  const themeBtn = $('theme-btn'), themeKey = 'ordo.appearance';
  function setTheme(value) {
    const next = value === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    themeBtn.innerHTML = next === 'dark' ? SUN_SVG : MOON_SVG;
    themeBtn.setAttribute('aria-label', next === 'dark' ? '切换到浅色主题' : '切换到深色主题');
    themeBtn.title = next === 'dark' ? '切换浅色（暖纸）' : '切换深色（炭黑）';
    const meta = document.querySelector('meta[name=theme-color]');
    if (meta) meta.content = next === 'dark' ? '#0f0f0e' : '#f6f4ef';
    if (window.ordoDesktop?.setTitleBarColors) {
      const tokens = getComputedStyle(document.documentElement);
      void window.ordoDesktop.setTitleBarColors({
        color: tokens.getPropertyValue('--bg').trim(),
        symbolColor: tokens.getPropertyValue('--t1').trim(),
      }).catch(error => console.warn('窗口按钮配色未同步', error));
    }
    window.dispatchEvent(new CustomEvent('ordo:theme', { detail: next }));
  }
  function toggleTheme() {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    try { localStorage.setItem(themeKey, next); } catch {}
  }
  let initialTheme = 'dark';
  try { if (localStorage.getItem(themeKey) === 'light') initialTheme = 'light'; } catch {}
  setTheme(initialTheme);
  themeBtn.onclick = toggleTheme;

  function hide() {
    view = ''; ctl?.abort(); ctl = null; release(); release = () => {};
    for (const root of Object.values(views)) { root.hidden = true; root.replaceChildren(); }
    content.hidden = false;
  }

  function back(focus = true) {
    if (!view) return;
    hide(); render();
    requestAnimationFrame(() => { main.scrollTop = scroll; follow(); if (focus) stream.focus({ preventScroll: true }); });
  }

  function findTurns(ids) {
    return [...content.querySelectorAll('.entry-user[data-turn-id]')].filter(n => ids.includes(n.dataset.turnId)).map(n => ({
      label: n.dataset.turnLabel,
      go() { back(false); requestAnimationFrame(() => { n.scrollIntoView({ block: 'start' }); n.focus({ preventScroll: true }); follow(); }); },
    }));
  }

  async function open(v, retry = false) {
    const s = getState();
    if (!valid(s, v) || (view === v && !retry)) return;
    if (!view) scroll = main.scrollTop;
    hide(); view = v;
    const run = (ctl = new AbortController()), root = views[v];
    root.textContent = v === 'route' ? '正在读取模块目标…' : '正在读取方法修订…';
    render(); main.scrollTop = 0;
    try {
      const data = await (v === 'route' ? fetchGoal : fetchLedger)(s.module, s.closeRevision, run.signal);
      if (ctl !== run || !valid(getState(), v) || token(getState()) !== token(s)) return;
      if (v === 'route') {
        release = drawRoute(root, data, choices, {
          draft: text => { back(false); putDraft(text); },
          exam: s.capabilities.exam ? (topic => { back(false); examSheet.open(topic); }) : null,
        });
      } else {
        drawMethods(root, data.methods, findTurns, () => { back(false); if (!gate()) submit('/evolve'); });
      }
    } catch (e) {
      if (ctl !== run || e.name === 'AbortError') return;
      if (e.status === 401) return auth(e.message);
      transient?.(e);
      root.replaceChildren(el('p', '', e.message || '读取失败。'), button('重新读取', () => open(v, true), 'btn btn-ghost'));
    }
  }

  function tickExam() {
    const x = getState()?.exam;
    if (!x) return;
    const ms = x.startedAt + x.durationMs - Date.now();
    const sec = Math.ceil(Math.abs(ms) / 1000);
    examClock.textContent = (ms < 0 ? '已超时 +' : '剩余 ') + [Math.floor(sec / 60), sec % 60].map(n => String(n).padStart(2, '0')).join(':');
    const pct = x.durationMs > 0 ? Math.max(0, Math.min(100, (ms / x.durationMs) * 100)) : 0;
    examLine.style.width = `${pct}%`;
  }

  stream.onclick = () => back();
  route.onclick = () => open('route');
  methods.onclick = () => {
    if (getState()?.capabilities?.ledger) return open('methods');
    if (getState()?.capabilities?.profile && !gate()) submit('/evolve');
  };
  change.onclick = () => open('methods');
  profile.onclick = () => { if (!gate()) submit('/profile'); };
  test.onclick = () => examSheet.open();

  function sync(state, paired) {
    const s = paired ? state : null, next = token(s), exam = locked(s), caps = s?.capabilities;
    if (next !== scope) hide();
    if (choiceModule !== s?.module) { choiceModule = s?.module; choices = { stage: null, selected: null, here: null, parked: new Set() }; }
    if (view && !valid(s, view)) hide();
    scope = next;
    examSheet.sync(s, paired);

    examStrip.hidden = !exam;
    examLine.hidden = !s?.exam;
    examLabel.textContent = s?.examRequest ? '待补本场考核范围' : s?.exam ? '闭卷 · ' + (s.exam.topic || '当前断点') : '';
    if (s?.exam) { tickExam(); clock ??= setInterval(tickExam, 1000); }
    else { clearInterval(clock); clock = null; examClock.textContent = ''; examLine.style.width = '0%'; }

    nav.hidden = !s?.module || !caps || exam || (!caps.goalMap && !view);
    route.hidden = !caps?.goalMap;
    route.disabled = !valid(s, 'route');
    route.setAttribute('aria-pressed', String(view === 'route'));
    stream.setAttribute('aria-pressed', String(!view));

    methods.hidden = !s?.module || (!caps?.ledger && !caps?.profile) || exam || Boolean(s.latestChange);
    methods.textContent = caps?.ledger ? '方法变化' : '方法建议';
    methods.disabled = caps?.ledger ? !valid(s, 'methods') : Boolean(gate());

    const latest = valid(s, 'methods') ? s.latestChange : null;
    change.hidden = !latest || Boolean(view);
    if (latest) {
      const label = latest.status === '待征询' ? '有一项方法建议' : '最近的方法变化';
      change.textContent = `${label} · ${changeHeadline(latest)} ›`;
    }
    if (view === 'methods' && nav.hidden && s?.module) { nav.hidden = false; route.hidden = !caps?.goalMap; }

    profile.hidden = !s?.module || !caps?.profile || exam;
    profile.disabled = Boolean(gate());

    test.hidden = !s?.module || !caps?.exam;
    test.disabled = Boolean(gate());
    test.textContent = exam ? '本场自测' : '闭卷自测';
    test.setAttribute('aria-label', exam ? '本场自测：结束评定或放弃' : '闭卷自测（可选）');
    delete test.dataset.hasTarget;

    views.route.hidden = view !== 'route';
    views.methods.hidden = view !== 'methods';
    content.hidden = Boolean(view);
    return Boolean(view);
  }

  function syncGate() {
    const s = getState(), blocked = Boolean(gate()), caps = s?.capabilities;
    if (s?.module && caps) {
      test.disabled = blocked;
      profile.disabled = blocked;
      if (!caps.ledger && caps.profile) methods.disabled = blocked;
    }
    examSheet.syncGate();
  }

  return {
    sync, syncGate, toggleTheme,
    openRoute: () => open('route'),
    openMethods: () => open('methods'),
    openExam: topic => examSheet.open(topic),
    backToStream: () => back(),
    get view() { return view; },
    get reviewing() { return Boolean(view); },
    get theme() { return document.documentElement.dataset.theme || 'dark'; },
  };
}
