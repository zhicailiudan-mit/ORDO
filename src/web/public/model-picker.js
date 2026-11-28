import { AuthError, fetchModels, isRestartError, isTransientError, postAction, uid } from './api.js';

const EFFORT_ZH = {
  none: '关闭',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高',
  ultra: '超高',
};

export function formatEffortZh(effort) {
  if (!effort) return '';
  const key = String(effort).trim().toLowerCase();
  return EFFORT_ZH[key] ?? String(effort);
}

export function formatModelSummary(settings) {
  const model = settings && typeof settings.model === 'string' ? settings.model.trim() : '';
  if (!model) return '跟随 Codex';
  const effort = settings.effort ? formatEffortZh(settings.effort) : '';
  return effort ? `${model} · ${effort}` : model;
}

function normalizeModelKey(value) {
  return String(value ?? '').toLowerCase().replace(/[\s_-]+/g, '');
}

function showSecondaryId(item) {
  if (!item.label) return false;
  return normalizeModelKey(item.label) !== normalizeModelKey(item.id);
}

function defaultEffortFor(entry, current) {
  const efforts = Array.isArray(entry?.efforts) ? entry.efforts : [];
  if (!efforts.length) return null;
  if (current?.model === entry.id && current.effort && efforts.includes(current.effort)) {
    return current.effort;
  }
  if (entry.defaultEffort && efforts.includes(entry.defaultEffort)) return entry.defaultEffort;
  return efforts[0];
}

export function createModelPicker({ dialog, body, footNote, cancelBtn, closeBtn, applyBtn, getGate, onApplied, onConflict, onAuthError, onTransientError }) {
  let opened = false;
  let loadSeq = 0;
  let controller = null;
  let loading = false;
  let applying = false;
  let loadError = '';
  let applyError = '';
  let catalog = null; // { models, current, revision }
  let selectedModel = null;
  let selectedEffort = null;
  let pendingApply = null; // { key, id }

  // Persistent child refs inside body so selecting a model never resets list scrollTop.
  let alertBox = null;
  let listEl = null;
  let effortSec = null;

  function selectedEntry() {
    return catalog?.models?.find((m) => m.id === selectedModel) ?? null;
  }

  function isUnchanged() {
    const cur = catalog?.current;
    if (!cur?.model) return false;
    return cur.model === selectedModel && (cur.effort ?? null) === (selectedEffort ?? null);
  }

  function updateFooter() {
    const gate = getGate();
    const entry = selectedEntry();
    const canSubmit = opened && !loading && !applying && Boolean(entry) && typeof catalog?.revision === 'number' && !gate.blocked;
    applyBtn.disabled = !canSubmit;
    applyBtn.textContent = applying ? '应用中…' : '应用';
    cancelBtn.disabled = applying;
    if (gate.blocked && gate.reason) {
      footNote.textContent = gate.reason;
    } else if (entry && isUnchanged()) {
      footNote.textContent = '当前已是此设置';
    } else {
      footNote.textContent = '下次提问生效';
    }
  }

  function renderAlertBox() {
    if (!alertBox) return;
    alertBox.textContent = '';
    alertBox.hidden = !applyError;
    if (!applyError) return;
    const err = document.createElement('p');
    err.className = 'panel-error';
    err.textContent = applyError;
    const reload = document.createElement('button');
    reload.type = 'button';
    reload.className = 'btn btn-ghost sheet-reload';
    reload.textContent = '刷新列表';
    reload.disabled = applying;
    reload.addEventListener('click', () => void loadCatalog());
    alertBox.append(err, reload);
  }

  function syncModelSelectionDom() {
    if (!listEl) return;
    for (const btn of listEl.querySelectorAll('.model-option')) {
      const active = btn.dataset.modelId === selectedModel;
      btn.classList.toggle('is-selected', active);
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
      btn.disabled = applying;
    }
  }

  function renderEffortSection() {
    if (!effortSec) return;
    effortSec.textContent = '';
    const entry = selectedEntry();
    if (!entry) return;

    const effortHead = document.createElement('div');
    effortHead.className = 'sheet-label';
    effortHead.textContent = '推理强度';
    effortSec.appendChild(effortHead);

    const efforts = Array.isArray(entry.efforts) ? entry.efforts : [];
    if (!efforts.length) {
      const none = document.createElement('p');
      none.className = 'sheet-hint';
      none.textContent = '该模型无需单独设置推理强度。';
      effortSec.appendChild(none);
      return;
    }

    const group = document.createElement('div');
    group.className = 'effort-group';
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', '推理强度');
    for (const effort of efforts) {
      const active = effort === selectedEffort;
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = active ? 'effort-chip is-selected' : 'effort-chip';
      chip.setAttribute('role', 'radio');
      chip.setAttribute('aria-checked', active ? 'true' : 'false');
      chip.disabled = applying;
      chip.dataset.effort = effort;
      const isDef = entry.defaultEffort === effort;
      chip.textContent = isDef ? `${formatEffortZh(effort)} · 默认` : formatEffortZh(effort);
      chip.addEventListener('click', () => {
        if (selectedEffort === effort) return;
        selectedEffort = effort;
        applyError = '';
        pendingApply = null;
        renderAlertBox();
        renderEffortSection();
        updateFooter();
      });
      group.appendChild(chip);
    }
    effortSec.appendChild(group);
  }

  function scrollSelectedModelIntoList() {
    if (!listEl) return;
    const selected = listEl.querySelector('.model-option.is-selected');
    if (!selected) return;
    // Scroll ONLY inside .model-list (never scroll the outer document/conversation).
    const listRect = listEl.getBoundingClientRect();
    const selRect = selected.getBoundingClientRect();
    const delta = (selRect.top - listRect.top) - Math.max(0, (listEl.clientHeight - selRect.height) / 2);
    listEl.scrollTop = Math.max(0, listEl.scrollTop + delta);
  }

  function renderFullBody({ scrollToSelected = false } = {}) {
    body.textContent = '';
    alertBox = null;
    listEl = null;
    effortSec = null;

    if (loading) {
      const box = document.createElement('div');
      box.className = 'sheet-status';
      box.textContent = '正在读取可用模型…';
      body.appendChild(box);
      updateFooter();
      return;
    }

    if (loadError) {
      const err = document.createElement('p');
      err.className = 'panel-error';
      err.textContent = loadError;
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn btn-ghost sheet-retry';
      retry.textContent = '重试读取';
      retry.addEventListener('click', () => void loadCatalog());
      body.append(err, retry);
      updateFooter();
      return;
    }

    const models = Array.isArray(catalog?.models) ? catalog.models : [];
    if (!models.length) {
      const empty = document.createElement('div');
      empty.className = 'sheet-status';
      empty.textContent = '当前没有可选模型。';
      body.appendChild(empty);
      updateFooter();
      return;
    }

    alertBox = document.createElement('div');
    alertBox.className = 'sheet-error-row';
    renderAlertBox();
    body.appendChild(alertBox);

    const modelSec = document.createElement('section');
    modelSec.className = 'sheet-models';
    const modelHead = document.createElement('div');
    modelHead.className = 'sheet-label';
    modelHead.textContent = `选择模型（${models.length}）`;

    listEl = document.createElement('div');
    listEl.className = 'model-list';
    listEl.setAttribute('role', 'radiogroup');
    listEl.setAttribute('aria-label', '模型列表');

    for (const item of models) {
      const active = item.id === selectedModel;
      const isCurrent = catalog.current?.model === item.id;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = active ? 'model-option is-selected' : 'model-option';
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
      btn.disabled = applying;
      btn.dataset.modelId = item.id;

      const main = document.createElement('span');
      main.className = 'model-option-main';
      const title = document.createElement('span');
      title.className = 'model-option-title';
      title.textContent = item.label || item.id;
      main.appendChild(title);
      if (showSecondaryId(item)) {
        const sub = document.createElement('span');
        sub.className = 'model-option-id';
        sub.textContent = item.id;
        main.appendChild(sub);
      }

      btn.appendChild(main);
      if (isCurrent) {
        const tag = document.createElement('span');
        tag.className = 'model-current-tag';
        tag.textContent = '当前';
        btn.appendChild(tag);
      }

      btn.addEventListener('click', () => {
        if (selectedModel === item.id) return;
        selectedModel = item.id;
        selectedEffort = defaultEffortFor(item, catalog.current);
        applyError = '';
        pendingApply = null;
        renderAlertBox();
        syncModelSelectionDom();
        renderEffortSection();
        updateFooter();
      });
      listEl.appendChild(btn);
    }

    modelSec.append(modelHead, listEl);
    body.appendChild(modelSec);

    effortSec = document.createElement('section');
    effortSec.className = 'sheet-effort';
    renderEffortSection();
    body.appendChild(effortSec);

    updateFooter();
    if (scrollToSelected) {
      requestAnimationFrame(() => scrollSelectedModelIntoList());
    }
  }

  async function loadCatalog() {
    const seq = ++loadSeq;
    controller?.abort();
    controller = new AbortController();
    loading = true;
    loadError = '';
    applyError = '';
    pendingApply = null;
    renderFullBody();
    try {
      const data = await fetchModels(controller.signal);
      if (seq !== loadSeq || !opened) return;
      const models = Array.isArray(data?.models) ? data.models.filter((m) => m && typeof m.id === 'string' && m.id) : [];
      const current = data?.current && typeof data.current.model === 'string' ? data.current : null;
      const revision = typeof data?.revision === 'number' ? data.revision : null;
      catalog = { models, current, revision };
      const initial = models.find((m) => m.id === current?.model) ?? models[0] ?? null;
      selectedModel = initial ? initial.id : null;
      selectedEffort = initial ? defaultEffortFor(initial, current) : null;
      loading = false;
      renderFullBody({ scrollToSelected: true });
    } catch (error) {
      if (error?.name === 'AbortError' || seq !== loadSeq || !opened) return;
      loading = false;
      if (error instanceof AuthError) {
        close();
        onAuthError(error.message);
        return;
      }
      if (isRestartError(error) || error?.status === 0 || error?.status === 502 || error?.status === 504) {
        onTransientError?.(error);
      }
      loadError = error.message || '暂时无法读取模型目录，请重试。';
      renderFullBody();
    }
  }

  async function applySelection() {
    const entry = selectedEntry();
    const gate = getGate();
    if (!opened || loading || applying || !entry || typeof catalog?.revision !== 'number' || gate.blocked) return;
    const effort = Array.isArray(entry.efforts) && entry.efforts.length ? selectedEffort : null;
    const key = `${entry.id}\0${effort ?? ''}\0${catalog.revision}`;
    const id = pendingApply?.key === key ? pendingApply.id : uid();
    pendingApply = { key, id };
    applying = true;
    applyError = '';
    renderAlertBox();
    syncModelSelectionDom();
    renderEffortSection();
    updateFooter();
    try {
      await postAction({ id, action: 'setModel', model: entry.id, effort, revision: catalog.revision });
      pendingApply = null;
      applying = false;
      close();
      onApplied({ model: entry.id, effort });
    } catch (error) {
      applying = false;
      const status = error?.status || 0;
      if (status >= 400 && status < 500) pendingApply = null;
      if (error instanceof AuthError) {
        close();
        onAuthError(error.message);
        return;
      }
      if (isTransientError(error)) onTransientError?.(error);
      applyError = error.message || '切换模型失败，当前设置未改变。';
      renderAlertBox();
      syncModelSelectionDom();
      renderEffortSection();
      updateFooter();
      if (status === 400 || status === 409) onConflict();
    }
  }

  function open() {
    if (opened || getGate().blocked) return;
    opened = true;
    catalog = null;
    selectedModel = null;
    selectedEffort = null;
    loadError = '';
    applyError = '';
    pendingApply = null;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    void loadCatalog();
  }

  function close() {
    if (!opened) return;
    opened = false;
    loadSeq++;
    controller?.abort();
    controller = null;
    applying = false;
    loading = false;
    pendingApply = null;
    if (dialog.open && typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }

  cancelBtn.addEventListener('click', () => { if (!applying) close(); });
  closeBtn.addEventListener('click', () => { if (!applying) close(); });
  applyBtn.addEventListener('click', () => void applySelection());
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    if (!applying) close();
  });
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog && !applying) close();
  });

  return {
    open,
    close,
    get isOpen() { return opened; },
    syncGate() { if (opened) updateFooter(); },
  };
}
