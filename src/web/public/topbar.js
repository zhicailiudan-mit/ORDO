import { formatModelSummary } from './model-picker.js';
import { getHomeFocus } from './home-focus.js';

const GLOBAL_TITLES = {
  methods: '方法库',
  persona: '我的画像',
  weekly: '本周回顾',
  settings: '设置',
};

export function parseHygiene(raw) {
  const text = String(raw ?? '').trim();
  const dirty = /dirty/i.test(text);
  const label = text.replace(/^hygiene\s*:\s*/i, '').trim() || (dirty ? 'DIRTY' : 'CLEAN');
  return { dirty, label };
}

export function hasCloseSupport(state) {
  if (!state || !Object.hasOwn(state, 'closeRevision')) return false;
  const rev = state.closeRevision;
  return (typeof rev === 'number' && Number.isFinite(rev)) || (typeof rev === 'string' && rev.length > 0);
}

function moduleTitleFor(state, moduleId) {
  const mod = state?.modules?.find(m => m.id === moduleId);
  return mod?.name || moduleId || '';
}

export function renderTopbar(els, {
  state, authRequired, connStatus, navView = 'home', browseModuleId = null,
  inspectorOpen = false, modelDisabledReason = '', closeDisabledReason = '', leaveDisabledReason = closeDisabledReason,
}) {
  const hygiene = state ? parseHygiene(state.hygiene) : null;
  const activeModId = state?.module || null;
  const shownModId = navView === 'module' ? (browseModuleId || activeModId) : null;
  const isLiveModule = Boolean(shownModId && shownModId === activeModId);
  const inModule = Boolean(shownModId && !authRequired);
  const mode = String(state?.mode || 'EXPLORE').toUpperCase();
  const isExam = mode === 'EXAM' || Boolean(state?.examRequest);
  const homeFocus = !authRequired && !isExam && navView === 'home' ? getHomeFocus(state) : null;
  const canClose = isLiveModule && hasCloseSupport(state);
  const showScope = Boolean(!authRequired && (shownModId || GLOBAL_TITLES[navView]));

  els.app.classList.toggle('is-dirty', Boolean(hygiene?.dirty));
  els.app.classList.toggle('is-exam', isExam);
  els.app.classList.toggle('in-module', inModule);

  if (els.navToggle) {
    els.navToggle.hidden = authRequired || !state || isExam || navView === 'settings';
  }

  // Back button (<): pure leave to Home (never settles active session).
  els.backBtn.hidden = authRequired || !showScope || isExam || navView === 'settings';
  els.backBtn.disabled = isLiveModule && Boolean(leaveDisabledReason);
  els.backBtn.title = (isLiveModule && leaveDisabledReason) || '返回总览（暂离，不结束本次）';

  els.brandMark.hidden = Boolean(showScope);
  els.scopeLabel.textContent = '';
  if (!authRequired && shownModId) {
    const title = moduleTitleFor(state, shownModId);
    const nameSpan = document.createElement('span');
    nameSpan.className = 'scope-name';
    nameSpan.textContent = title;
    els.scopeLabel.append(nameSpan);
    if (title !== shownModId) {
      const slug = document.createElement('span');
      slug.className = 'scope-slug';
      slug.textContent = shownModId;
      els.scopeLabel.append(slug);
    }
    if (isLiveModule && mode === 'GATE') {
      const gate = document.createElement('span');
      gate.className = 'scope-mode-gate';
      gate.textContent = 'GATE';
      els.scopeLabel.append(gate);
    }
  } else if (!authRequired && GLOBAL_TITLES[navView]) {
    const nameSpan = document.createElement('span');
    nameSpan.className = 'scope-name';
    nameSpan.textContent = GLOBAL_TITLES[navView];
    els.scopeLabel.append(nameSpan);
  } else if (homeFocus) {
    const label = document.createElement('span');
    label.className = 'scope-slug';
    label.textContent = homeFocus.pinned || homeFocus.live ? '当前焦点' : '上次断点';
    const name = document.createElement('span');
    name.className = 'scope-name';
    name.textContent = homeFocus.name || homeFocus.moduleId;
    els.scopeLabel.append(label, name);
  }

  els.closeBtn.hidden = authRequired || !canClose || isExam;
  els.closeBtn.disabled = Boolean(closeDisabledReason);
  els.closeBtn.title = closeDisabledReason || '收尾本次对话并整理断点';

  if (els.inspectorToggle) {
    els.inspectorToggle.hidden = authRequired || !shownModId || isExam;
    els.inspectorToggle.setAttribute('aria-pressed', String(Boolean(inspectorOpen)));
    els.inspectorToggle.title = inspectorOpen ? '收起右侧依据栏' : '展开右侧依据栏';
  }

  if (!authRequired && (connStatus === 'offline' || connStatus === 'reconnecting')) {
    els.connPill.hidden = false;
    els.connPill.className = `conn-pill ${connStatus === 'offline' ? 'is-error' : 'is-reconnecting'}`;
    els.connPill.textContent = connStatus === 'offline' ? '已断开' : '重连中';
  } else {
    els.connPill.hidden = true;
  }

  if (!authRequired && hygiene?.dirty) {
    els.hygienePill.hidden = false;
    els.hygienePill.textContent = '';
    const led = document.createElement('span');
    led.className = 'led';
    const match = hygiene.label.match(/\((\d+)\)/u);
    els.hygienePill.title = '存在未闭环的工程卫生债——问题未彻底收口前不消红灯';
    els.hygienePill.append(led, document.createTextNode(match ? `卫生 ${match[1]}` : hygiene.label));
  } else {
    els.hygienePill.hidden = true;
  }

  const showModel = Boolean(state && !authRequired && !isExam && Object.hasOwn(state, 'modelSettings'));
  els.modelBtn.hidden = !showModel;
  if (showModel) {
    const summary = formatModelSummary(state.modelSettings);
    els.modelLabel.textContent = summary;
    els.modelBtn.disabled = Boolean(modelDisabledReason);
    els.modelHint.textContent = modelDisabledReason || '▾';
    els.modelBtn.setAttribute('aria-label', `当前模型 ${summary}${modelDisabledReason ? `（${modelDisabledReason}）` : '，点击切换'}`);
  }
}
