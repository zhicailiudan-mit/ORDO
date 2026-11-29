import { formatModelSummary } from './model-picker.js';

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

function moduleTitleFor(state) {
  const mod = state?.modules?.find(m => m.id === state.module);
  return mod?.name || state?.module || '';
}

export function renderTopbar(els, { state, authRequired, connStatus, modelDisabledReason = '', closeDisabledReason = '', leaveDisabledReason = closeDisabledReason }) {
  const hygiene = state ? parseHygiene(state.hygiene) : null;
  const inModule = Boolean(state && state.module);
  const mode = String(state?.mode || 'EXPLORE').toUpperCase();
  const isExam = mode === 'EXAM' || Boolean(state?.examRequest);
  const canClose = inModule && hasCloseSupport(state);

  els.app.classList.toggle('is-dirty', Boolean(hygiene?.dirty));
  els.app.classList.toggle('is-exam', isExam);
  els.app.classList.toggle('in-module', inModule && !authRequired);

  // Back button (<) is pure leave-to-lobby (keepalive); hidden in Lobby and EXAM.
  els.backBtn.hidden = authRequired || !inModule || isExam;
  els.backBtn.disabled = Boolean(leaveDisabledReason);
  els.backBtn.title = leaveDisabledReason || '返回大厅（暂离，不结束本次）';

  // Brand mark shown in Lobby/Auth; module name shown inside a module.
  els.brandMark.hidden = Boolean(inModule && !authRequired);
  els.scopeLabel.textContent = '';
  if (!authRequired && inModule) {
    const title = moduleTitleFor(state);
    const nameSpan = document.createElement('span');
    nameSpan.className = 'scope-name';
    nameSpan.textContent = title;
    els.scopeLabel.append(nameSpan);
    if (title !== state.module) {
      const slug = document.createElement('span');
      slug.className = 'scope-slug';
      slug.textContent = state.module;
      els.scopeLabel.append(slug);
    }
    if (mode === 'GATE') {
      const gate = document.createElement('span');
      gate.className = 'scope-mode-gate';
      gate.textContent = 'GATE';
      els.scopeLabel.append(gate);
    }
  }

  // Right-side explicit "收尾" button (desktop only, separated from < back).
  els.closeBtn.hidden = authRequired || !canClose || isExam;
  els.closeBtn.disabled = Boolean(closeDisabledReason);
  els.closeBtn.title = closeDisabledReason || '收尾本次对话并整理断点';

  // Connection pill only appears when offline or reconnecting.
  if (!authRequired && (connStatus === 'offline' || connStatus === 'reconnecting')) {
    els.connPill.hidden = false;
    els.connPill.className = `conn-pill ${connStatus === 'offline' ? 'is-error' : 'is-reconnecting'}`;
    els.connPill.textContent = connStatus === 'offline' ? '已断开' : '重连中';
  } else {
    els.connPill.hidden = true;
  }

  // Management by exception: CLEAN stays silent; DIRTY lights up in vermilion.
  if (!authRequired && hygiene?.dirty) {
    els.hygienePill.hidden = false;
    els.hygienePill.textContent = '';
    const led = document.createElement('span');
    led.className = 'led';
    const match = hygiene.label.match(/\((\d+)\)/u);
    els.hygienePill.append(led, document.createTextNode(match ? `卫生 ${match[1]}` : hygiene.label));
  } else {
    els.hygienePill.hidden = true;
  }

  // Model chip now lives cleanly inside the Composer card (hidden in EXAM or auth).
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
