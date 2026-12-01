import { fetchGoal, fetchInput } from './api.js';
import { getModuleGoalMap, readTextPage } from './api-v1.js';
import { el, confirmLocalAction } from './detail-ui.js';
import { appendNoOriginal, appendSnapshot } from './input-panel.js';
import { drawRoute } from './learning-route.js';
import { renderMemoryEditor } from './memory-editor.js';
import { renderMethodStudio } from './method-studio.js';
import { renderPinnedSource } from './reader-pin.js';
import { renderGoalEditor } from './goal-editor.js';

const WIDTH_KEY = 'ordo.desk.inspWidth';
const MIN_W = 360;
const MAX_W = 560;

export function createInspector({
  gridEl, panelEl, resizerEl, tabsEl, bodyEl, closeBtn, toggleBtn,
  getState, getBrowseModuleId, onPutDraft, onOpenExam, onJumpReader, onExternalOpen,
  onReviewLedger, onAuthRequired, onRefresh, onPlanGoal, showToast, getCloseRevision, onSendExcerpt, onNoteCreated,
}) {
  let open = false;
  let tab = 'route'; // 'source' | 'route' | 'memory' | 'methods' | 'input'
  let width = 420;
  let pinnedSource = null;
  let inputState = null; // { entry, state, toggleBtn, turnLabel }
  let cleanupTab = () => {};
  let inputCtl = null;
  let routeChoices = { stage: null, selected: null, here: null, parked: new Set() };
  let routeChoicesMod = null;
  let goalEditMode = false;
  const goalDrafts = new Map();
  const memoryDrafts = new Map();
  let moduleScope = null;

  try {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    if (Number.isFinite(saved) && saved >= MIN_W && saved <= MAX_W) width = saved;
  } catch {}
  gridEl.style.setProperty('--insp-w', `${width}px`);

  function setWidth(next) {
    width = Math.max(MIN_W, Math.min(MAX_W, Math.round(next)));
    gridEl.style.setProperty('--insp-w', `${width}px`);
    try { localStorage.setItem(WIDTH_KEY, String(width)); } catch {}
  }

  resizerEl.addEventListener('pointerdown', e => {
    e.preventDefault();
    resizerEl.classList.add('is-dragging');
    const startX = e.clientX;
    const startW = width;
    const onMove = ev => setWidth(startW + (startX - ev.clientX));
    const onUp = () => {
      resizerEl.classList.remove('is-dragging');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });

  resizerEl.addEventListener('keydown', e => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); setWidth(width + 16); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); setWidth(width - 16); }
    else if (e.key === 'Home') { e.preventDefault(); setWidth(MIN_W); }
    else if (e.key === 'End') { e.preventDefault(); setWidth(MAX_W); }
  });

  function clearActiveInputToggle() {
    if (inputState?.toggleBtn) inputState.toggleBtn.setAttribute('aria-expanded', 'false');
  }

  function unmountTab() {
    cleanupTab();
    cleanupTab = () => {};
    inputCtl?.abort();
    inputCtl = null;
    bodyEl.textContent = '';
  }

  function syncShell() {
    const modId = getBrowseModuleId();
    const s = getState();
    const isExam = Boolean(s?.exam || s?.examRequest || s?.mode === 'EXAM');
    const visible = Boolean(open && modId && !isExam && window.innerWidth >= 840);
    gridEl.classList.toggle('has-inspector', visible);
    panelEl.hidden = !visible;
    resizerEl.hidden = !visible;
    toggleBtn?.setAttribute('aria-pressed', String(visible));
    tabsEl.querySelectorAll('button[data-itab]').forEach(b => {
      b.setAttribute('aria-pressed', String(b.dataset.itab === tab));
    });
  }

  function renderCurrentTab() {
    unmountTab();
    syncShell();
    if (panelEl.hidden) return;
    const modId = getBrowseModuleId();
    const s = getState();
    if (!modId) return;

    if (tab === 'source') {
      cleanupTab = renderPinnedSource(bodyEl, pinnedSource, {
        onClear: () => { pinnedSource = null; renderCurrentTab(); },
        onJumpReader: pin => onJumpReader?.(pin),
        onInsertDraft: ref => onPutDraft?.(ref),
        onExternalOpen: ref => onExternalOpen?.(ref),
          getCloseRevision, onSendExcerpt, onNoteCreated, showToast,
      }) || (() => {});
    } else if (tab === 'memory') {
      if(!memoryDrafts.has(modId))memoryDrafts.set(modId,new Map());
      cleanupTab = renderMemoryEditor(bodyEl, { moduleId: modId, onSaved: onRefresh, onReview:()=>onReviewLedger?.(modId),showToast,drafts:memoryDrafts.get(modId) });
    } else if (tab === 'methods') {
      cleanupTab = renderMethodStudio(bodyEl, {
        moduleId: modId, state: s, compact: true, onReviewLedger, showToast,
      });
    } else if (tab === 'route') {
      void renderRouteTab(modId, s);
    } else if (tab === 'input') {
      void renderInputTab();
    }
  }

  async function renderRouteTab(modId, s) {
    if (routeChoicesMod !== modId) {
      routeChoicesMod = modId;
      routeChoices = { stage: null, selected: null, here: null, parked: new Set() };
    }
    const ctl = new AbortController();
    let release = () => {};
    cleanupTab = () => { ctl.abort(); release(); };
    bodyEl.textContent = '正在读取学习路线…';
    const topRow = el('div', 'studio-bar route-toolbar');
    const plan = el('button', 'btn btn-ghost is-sm', '规划路线');
    plan.type = 'button'; plan.dataset.routeAction = 'plan-goal';
    plan.onclick = () => onPlanGoal?.(modId, goalDrafts.get(modId)?.content);
    const editToggle = el('button', 'ghost-btn', goalEditMode ? '返回路线图' : '编辑目标');
    editToggle.type = 'button'; editToggle.dataset.routeAction = 'toggle-goal-edit';
    editToggle.onclick = () => { goalEditMode = !goalEditMode; renderCurrentTab(); };
    topRow.append(plan, editToggle);
    bodyEl.replaceChildren(topRow);
    if (goalEditMode) {
      const host = el('div', 'goal-editor'); bodyEl.append(host);
      release = renderGoalEditor(host, {
        moduleId: modId, draft: goalDrafts.get(modId), showToast,
        onDraft: value => goalDrafts.set(modId, value),
        onSaved: () => { goalDrafts.delete(modId); goalEditMode = false; onRefresh?.(); renderCurrentTab(); },
      });
      return;
    }
    try {
      const active = s?.module === modId && s.capabilities?.goalMap;
      const data = active ? await fetchGoal(s.module, s.closeRevision, ctl.signal) : await getModuleGoalMap(modId, ctl.signal);
      if (ctl.signal.aborted) return;
      const host = el('div'); bodyEl.append(host);
      release = drawRoute(host, data, routeChoices, {
        draft: text => onPutDraft?.(text, modId),
        exam: active && s.capabilities?.exam ? topic => onOpenExam?.(topic) : null,
      });
    } catch (e) {
      if (!ctl.signal.aborted) bodyEl.append(el('p', 'panel-error', e.message || '读取路线失败'));
    }
  }

  async function renderInputTab() {
    if (!inputState) {
      bodyEl.append(el('p', 'basis-empty', '点击任意一轮回答下方的「本轮输入」，即可在此对照本轮发给模型的完整上下文、工具与认知姿态。'));
      return;
    }
    const { entry, state, turnLabel } = inputState;
    const head = el('div', 'studio-head');
    head.append(el('h2', '', turnLabel ? `第 ${turnLabel} 轮 · 本轮输入` : '本轮输入'));
    const rec = el('section', 'input-record');
    rec.dataset.turnId = entry.turnId || '';
    bodyEl.append(
      head,
      el('p', 'drawer-sub', '仅展示 ORDO 交给模型的内容，不代表模型已读取全部索引。'),
      rec,
    );

    if (!state.capabilities?.input) {
      appendNoOriginal(rec, entry, state);
      return;
    }
    rec.textContent = '正在读取这轮的发送记录…';
    const ctl = (inputCtl = new AbortController());
    try {
      const data = await fetchInput(state.module, state.closeRevision, entry.turnId, ctl.signal);
      if (inputCtl !== ctl || panelEl.hidden) return;
      rec.replaceChildren();
      appendSnapshot(rec, data, entry, state);
    } catch (e) {
      if (inputCtl !== ctl || panelEl.hidden || e?.name === 'AbortError') return;
      rec.replaceChildren();
      if (e.status === 401) { close(); onAuthRequired?.(e.message || ''); return; }
      if (e.status === 404) appendNoOriginal(rec, entry, state);
      else rec.append(el('p', '', e.status === 409 ? '这轮输入已不可查看。' : e.message || '本轮输入读取失败。'));
    }
  }

  function openTab(nextTab = tab) {
    tab = nextTab;
    open = true;
    renderCurrentTab();
  }

  function close({ restoreFocus = false } = {}) {
    const prevBtn = inputState?.toggleBtn;
    clearActiveInputToggle();
    inputState = null;
    open = false;
    unmountTab();
    syncShell();
    if (restoreFocus && prevBtn?.isConnected) prevBtn.focus({ preventScroll: true });
  }

  function openInput(entry, state, toggleBtn, turnLabel = '') {
    if (open && tab === 'input' && inputState?.entry?.turnId === entry.turnId) {
      close({ restoreFocus: true });
      return;
    }
    clearActiveInputToggle();
    inputState = { entry, state, toggleBtn, turnLabel };
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'true');
    openTab('input');
    requestAnimationFrame(() => closeBtn.focus({ preventScroll: true }));
  }

  function pinSource(pin) {
    pinnedSource = pin;
    openTab('source');
    showToast?.('已固定到右栏「对照」');
  }

  async function openResolvedRef(moduleId, rawRef, resolved, isCurrent) {
    if (!isCurrent()) return;
    if (resolved.kind === 'pdf') {
      pinnedSource = {
        moduleId, resourceId: resolved.resourceId, entry: resolved.entry || '',
        label: resolved.label || resolved.entry || rawRef, kind: 'pdf',
        page: resolved.page || 1, rawRef,
      };
      openTab('source');
      return;
    }
    const targetLine = resolved.line || 1;
    const endLine = resolved.endLine || targetLine;
    const startLine = Math.max(1, targetLine - 60);
    const page = await readTextPage(moduleId, resolved.resourceId, { entry: resolved.entry || '', startLine, limit: 240 });
    if (!isCurrent()) return;
    pinnedSource = {
      moduleId, resourceId: resolved.resourceId, entry: resolved.entry || '',
      label: resolved.label || resolved.entry || rawRef,
      filename: resolved.entry || resolved.label || rawRef,
      kind: 'text',
      doc: (page.lines || []).join('\n'),
      startLine: page.startLine,
      highlightLines: resolved.line ? [targetLine, endLine] : undefined,
      rawRef,
    };
    openTab('source');
  }

  function forceCloseForExam() {
    pinnedSource = null;
    clearActiveInputToggle();
    inputState = null;
    goalEditMode = false;
    open = false;
    unmountTab();
    syncShell();
  }

  tabsEl.addEventListener('click', e => {
    const btn = e.target.closest('button[data-itab]');
    if (!btn) return;
    if (tab !== btn.dataset.itab || !open) openTab(btn.dataset.itab);
  });
  closeBtn.addEventListener('click', () => close({ restoreFocus: true }));
  toggleBtn?.addEventListener('click', () => { if (open) close(); else openTab(tab); });

  return {
    openTab, close, openInput, pinSource, openResolvedRef, forceCloseForExam,
    acceptGoalDraft: (moduleId, content) => {
      const previous = goalDrafts.get(moduleId);
      const accept = () => { goalDrafts.set(moduleId, { content, base: previous?.base, preview: true }); goalEditMode = true; openTab('route'); };
      if (previous && previous.content !== content && previous.content !== previous.base?.content) {
        confirmLocalAction(document.body, { title: '替换未保存的目标草案？', description: '磁盘上的目标不会改变。取消可继续编辑原草案。', label: '使用新草案', run: accept });
      } else accept();
    },
    sync: () => {
      const s = getState();
      if (s?.exam || s?.examRequest || s?.mode === 'EXAM') return forceCloseForExam();
      const mod = getBrowseModuleId();
      if (mod !== moduleScope) {
        moduleScope = mod;
        pinnedSource = null;
        clearActiveInputToggle();
        inputState = null;
        goalEditMode = false;
        if (!mod && open) return close();
        if (open) return renderCurrentTab();
      }
      syncShell();
    },
    get isOpen() { return open && !panelEl.hidden; },
    get tab() { return tab; },
  };
}
