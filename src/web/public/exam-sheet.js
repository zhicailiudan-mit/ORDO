import { button, el, locked } from './detail-ui.js';

export function hasLearningTarget(value) {
  return Boolean(
    value && typeof value === 'object' && !Array.isArray(value) &&
    typeof value.ability === 'string' && value.ability &&
    typeof value.criterion === 'string' && value.criterion &&
    typeof value.boundary === 'string' && value.boundary,
  );
}

const cloneTarget = t => ({ ability: t.ability, criterion: t.criterion, boundary: t.boundary });
const token = s => s?.module + '|' + s?.closeRevision;
const cleanCheckpoint = s => String(s?.brief?.checkpoint || s?.brief?.status || '').replace(/^STATUS\s*:\s*/iu, '').trim();

export function createExamSheet({ dialog, titleEl, bodyEl, closeBtn, getState, gate, submit }) {
  let scope = '', mode = '', baseMode = '', snapshot = null, routeTopic = '', draftTopic = '';
  let submitting = false, errorText = '', stale = false;

  function reset() {
    scope = ''; mode = ''; baseMode = ''; snapshot = null; routeTopic = ''; draftTopic = '';
    submitting = false; errorText = ''; stale = false;
    closeBtn.disabled = false;
    bodyEl.replaceChildren();
  }

  function close(force = false) {
    if (submitting && !force) return;
    if (dialog.open) dialog.close();
    reset();
  }

  function addError() {
    if (!errorText) return;
    const p = el('p', 'panel-error', errorText);
    p.setAttribute('role', 'alert');
    bodyEl.append(p);
  }

  async function runSubmit(cmd, opts = {}, confirmText = '') {
    if (submitting || gate()) return;
    const current = getState();
    if (!opts.learningTarget && token(current) !== scope) return close(true);
    if (confirmText && !window.confirm(confirmText)) return;
    submitting = true; errorText = '';
    render();
    const ok = await submit(cmd, opts, {
      onError(err) {
        if (!dialog.open) return false;
        errorText = err?.message || '操作未能完成，请重试。';
        if (mode === 'target' && err?.status === 409) stale = true;
        return true;
      },
    });
    submitting = false;
    if (ok) return close(true);
    if (dialog.open) render();
  }

  function syncButtons() {
    if (!mode) return;
    const disabled = submitting || gate();
    for (const b of bodyEl.querySelectorAll('button[data-exam-action]')) {
      const act = b.dataset.examAction;
      b.disabled = (act === 'cancel' || act === 'custom' || act === 'back') ? submitting : disabled;
    }
    closeBtn.disabled = submitting;
  }

  function targetList(rows, extraCls = '') {
    const list = el('dl', ('exam-target ' + extraCls).trim());
    if (stale) list.dataset.stale = 'true';
    for (const [cls, label, value] of rows) {
      const row = el('div', 'exam-target-row ' + cls);
      row.append(el('dt', '', label), el('dd', '', value));
      list.append(row);
    }
    return list;
  }

  function openCustom(initial = '') {
    baseMode = mode; mode = 'custom'; draftTopic = initial; errorText = ''; stale = false;
    render(true);
  }

  function previewActions({ primaryLabel, primaryAction, onPrimary, customInitial = '' }) {
    const actions = el('div', 'exam-actions');
    const primary = button(primaryLabel, onPrimary, 'btn btn-primary');
    primary.dataset.examAction = primaryAction;
    const sub = el('div', 'exam-actions-sub');
    const change = button('换个范围', () => openCustom(customInitial), 'btn btn-ghost');
    change.dataset.examAction = 'custom';
    const keep = button('继续学', () => close(), 'btn btn-ghost');
    keep.dataset.examAction = 'cancel';
    sub.append(change, keep);
    actions.append(primary, sub);
    return actions;
  }

  function renderTargetPreview() {
    titleEl.textContent = '闭卷自测';
    const t = snapshot.learningTarget;
    addError();
    const list = targetList([
      ['is-ability', '要能独立做什么', t.ability],
      ['is-criterion', '通过看什么', t.criterion],
      ['is-boundary', '不考什么', t.boundary],
    ]);
    const note = el('p', 'exam-note', stale
      ? '原预览范围已变化，未自动改题；可重新预览或换个范围。'
      : (getState()?.capabilities?.goalMap ? '30 分钟闭卷 · 换一个情境，由你独立作答。'
        : '30 分钟闭卷 · 先确认本场范围，再计时出题。'));
    const actions = previewActions(stale
      ? { primaryLabel: '重新预览', primaryAction: 'reload', onPrimary: () => open() }
      : {
          primaryLabel: submitting ? '正在开考…' : '开始自测',
          primaryAction: 'start',
          onPrimary: () => runSubmit('/exam 30m', {
            module: snapshot.module, closeRevision: snapshot.closeRevision,
            learningTarget: cloneTarget(snapshot.learningTarget),
          }),
        });
    bodyEl.append(list, note, actions);
  }

  function renderFallbackPreview(s) {
    titleEl.textContent = '闭卷自测';
    addError();
    const fromRoute = mode === 'route';
    const summary = fromRoute ? routeTopic : (cleanCheckpoint(s) || '沿用当前模块的最近学习断点');
    const hasGoal = Boolean(s?.capabilities?.goalMap);
    const standard = fromRoute
      ? (hasGoal ? '本次未单独设定通过标准，开考时按模块目标与所选节点出题。' : '本次未单独设定通过标准，开考前先确认侧重与禁考项。')
      : (hasGoal ? '当前会话还没有单独的通过标准，开考时按模块目标与当前断点出题。' : '当前会话还没有单独的通过标准，开考前先确认侧重与禁考项。');
    const list = targetList([
      ['is-ability', fromRoute ? '所选路线节点' : '按当前断点自测', summary],
      ['is-boundary is-unscoped', '通过标准', standard],
    ], 'is-fallback');
    const note = el('p', 'exam-note', hasGoal ? '30 分钟闭卷 · 开考后计时。' : '30 分钟闭卷 · 确认本场范围后计时。');
    const cmd = fromRoute ? '/exam 30m ' + routeTopic : '/exam 30m';
    const actions = previewActions({
      primaryLabel: submitting ? '正在开考…' : '开始自测',
      primaryAction: 'start',
      onPrimary: () => runSubmit(cmd, { module: s?.module, closeRevision: s?.closeRevision }),
      customInitial: fromRoute ? routeTopic : '',
    });
    bodyEl.append(list, note, actions);
  }

  function renderCustom(focusInput = false) {
    titleEl.textContent = '闭卷自测';
    const form = el('form', 'exam-form');
    form.noValidate = true;
    addError();
    const label = el('label', '', '本次考什么？');
    const input = el('input', 'text-field');
    input.type = 'text'; input.maxLength = 200;
    input.placeholder = '输入主题，留空则按当前断点出题';
    input.value = draftTopic; input.disabled = submitting;
    input.oninput = () => { draftTopic = input.value; };
    label.append(input);
    const note = el('p', 'exam-note', baseMode === 'target'
      ? '按所填主题或当前断点开考，不套用刚才的学习目标与标准。'
      : '30 分钟闭卷 · 按所填主题或当前断点开考，不套用旧标准。');
    const actions = el('div', 'exam-actions');
    const start = el('button', 'btn btn-primary', submitting ? '正在开考…' : '开始 30 分钟闭卷');
    start.type = 'submit'; start.dataset.examAction = 'start';
    const sub = el('div', 'exam-actions-sub');
    if (baseMode) {
      const back = button('返回预览', () => {
        if (baseMode === 'route') { mode = 'route'; errorText = ''; render(); }
        else open();
      }, 'btn btn-ghost');
      back.dataset.examAction = 'back';
      sub.append(back);
    }
    const keep = button('继续学', () => close(), 'btn btn-ghost');
    keep.dataset.examAction = 'cancel';
    sub.append(keep);
    actions.append(start, sub);
    form.append(label, note, actions);
    form.onsubmit = e => {
      e.preventDefault();
      const s = getState(), topic = input.value.trim();
      void runSubmit(topic ? '/exam 30m ' + topic : '/exam 30m', { module: s?.module, closeRevision: s?.closeRevision });
    };
    bodyEl.append(form);
    if (focusInput) requestAnimationFrame(() => input.focus({ preventScroll: true }));
  }

  function renderLocked(s) {
    titleEl.textContent = '本场自测';
    addError();
    const actions = el('div', 'exam-actions');
    if (s.exam) {
      bodyEl.append(el('p', 'exam-active-topic', s.exam.topic || '按当前断点自测'));
      const end = button('结束并评定', () => runSubmit('/exam end'), 'btn btn-primary');
      end.dataset.examAction = 'end';
      const abort = button('放弃本场自测', () => runSubmit('/exam abort', {}, '放弃本场自测，不生成回执？'), 'btn btn-danger-ghost');
      abort.dataset.examAction = 'abort';
      actions.append(end, abort);
    } else {
      bodyEl.append(el('p', 'exam-note', '正在等待确认本场考核侧重与禁考项，在下方回复后开始计时。'));
      const abort = button('取消待定自测', () => runSubmit('/exam abort'), 'btn btn-danger-ghost');
      abort.dataset.examAction = 'abort';
      actions.append(abort);
    }
    bodyEl.append(actions);
  }

  function render(focusInput = false) {
    const s = getState();
    bodyEl.replaceChildren();
    if ((mode === 'active' || mode === 'request') && (s?.exam || s?.examRequest)) renderLocked(s);
    else if (mode === 'target' && snapshot) renderTargetPreview();
    else if (mode === 'route' || mode === 'checkpoint') renderFallbackPreview(s);
    else renderCustom(focusInput);
    syncButtons();
  }

  function open(topic = '') {
    const s = getState();
    if (gate() || !s?.capabilities?.exam) return;
    const explicit = typeof topic === 'string' ? topic.trim() : '';
    scope = token(s); submitting = false; errorText = ''; stale = false;
    baseMode = ''; routeTopic = explicit; draftTopic = explicit; snapshot = null;
    if (s.exam) mode = 'active';
    else if (s.examRequest) mode = 'request';
    else if (explicit) mode = 'route';
    else if (hasLearningTarget(s.learningTarget)) {
      mode = 'target';
      snapshot = { module: s.module, closeRevision: s.closeRevision, learningTarget: cloneTarget(s.learningTarget) };
    } else mode = 'checkpoint';
    render();
    if (!dialog.open) dialog.showModal();
  }

  function sync(s, paired) {
    if (!dialog.open) return;
    if (!paired || !s?.module || token(s) !== scope || !s.capabilities?.exam || s.approval || (mode !== 'active' && mode !== 'request' && locked(s))) {
      close(true);
      return;
    }
    syncButtons();
  }

  closeBtn.onclick = () => close();
  dialog.addEventListener('cancel', e => { if (submitting) e.preventDefault(); });
  dialog.addEventListener('close', () => { if (!dialog.open) reset(); });
  dialog.addEventListener('click', e => { if (e.target === dialog && !submitting) close(); });

  return { open, close: () => close(true), sync, syncGate: syncButtons };
}
