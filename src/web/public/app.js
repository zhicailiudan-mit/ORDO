import { uid, isTransientError } from './api.js';
import { createNote, listNotes, resolveRef } from './api-v1.js';
import { isLocalDesktopOrigin, renderAuthPanel, renderConnectionState } from './auth-ui.js';
import { el } from './detail-ui.js';
import { createModelPicker, formatModelSummary } from './model-picker.js';
import { ConversationRenderer, renderDeskHome, renderTopbar } from './render.js';
import { bindRuler } from './turn-details.js';
import { createWorkbench } from './workbench.js';
import { createInputDrawer } from './input-panel.js';
import { createOverlays } from './overlays.js';
import { createDraftManager, draftScope } from './drafts.js';
import { createConnection, extractFragmentCode } from './connection.js';
import { createActions } from './actions.js';
import { bindAppEvents } from './events.js';
import { queryEls, renderBanner } from './dom.js';
import { createDeskNav } from './desk-nav.js';
import { createModuleModals } from './module-settings.js';
import { createInspector } from './inspector.js';
import { renderReaderStudio } from './reader-view.js';
import { renderNotesStudio } from './notes-view.js';
import { renderMethodStudio } from './method-studio.js';
import { renderPersonaStudio } from './persona-view.js';
import { renderWeeklyStudio } from './weekly-view.js';
import { renderSettingsStudio } from './settings-view.js';
import { renderModuleOverview } from './module-overview.js';
import { createGoalPlanner } from './goal-planner.js';

const els = queryEls();
const readerPositions = new Map();
const noteDrafts = new Map();
const STICK_THRESHOLD = 72;
const store = {
  state: null, hasConnectedOnce: false, authRequired: false, authExpired: false, authRecheckBusy: false,
  authRecheckFailed: '', desktopFallbackPair: false, connStatus: 'connecting', reconnectFailures: 0,
  reconnectAttempts: 0, reconnectRestarting: false, reconnectReason: '', reconnectActionInterrupted: false,
  loadError: '', localError: '', localNotice: '', pairError: '', pairBusy: false, actionBusy: false,
  reviseOpen: false, reviseTargetKey: null, composing: false, stickToBottom: true, activeModule: null,
  syncing: false, pendingExitCleanup: null, lobbyIndex: -1,
  navView: 'home', browseModuleId: null, stageTab: 'discuss', readerJumpTarget: null, noteJumpId: null,
};

let studioKey = '';
let settingsReturn = null;
let unmountStudio = () => {};

const isExamLocked = s => Boolean(s && (s.exam || s.examRequest || s.mode === 'EXAM'));
const isLiveDiscuss = () => Boolean(
  !store.authRequired && store.state?.module && store.navView === 'module'
  && (store.browseModuleId || store.state.module) === store.state.module && store.stageTab === 'discuss'
);

const distBottom = () => els.main.scrollHeight - els.main.scrollTop - els.main.clientHeight;
const scrollToBottom = () => { els.main.scrollTop = els.main.scrollHeight; store.stickToBottom = true; els.jumpBottom.hidden = true; };
const updateJump = () => {
  els.jumpBottom.hidden = workbench.reviewing || !isLiveDiscuss() || store.stickToBottom || els.main.scrollHeight <= els.main.clientHeight + 24;
};

const gateReason = (extraBlocked, allowDismissible = false) => {
  if (extraBlocked) return { blocked: true, reason: '' };
  if (store.connStatus === 'offline') return { blocked: true, reason: '已断开' };
  if (store.connStatus === 'reconnecting') return { blocked: true, reason: '重连中' };
  if (store.state.approval && (!allowDismissible || !store.state.approval.dismissible)) return { blocked: true, reason: '审批中' };
  if (store.state.busy) return { blocked: true, reason: '回复中' };
  if (store.actionBusy) return { blocked: true, reason: '操作中' };
  return { blocked: false, reason: '' };
};
const modelGate = () => gateReason(store.authRequired || !store.state || !Object.hasOwn(store.state, 'modelSettings'));
const closeGate = () => gateReason(store.authRequired || !store.state?.module, true);
const leaveGate = () => gateReason(store.authRequired || !store.state?.module, false);

const drafts = createDraftManager({ els, getState: () => store.state, onUpdate: () => updateComposerControls(),
  onOpenExcerpt: excerpt => { if (excerpt.anchor) inspector.pinSource(pinFromAnchor(excerpt.moduleId, excerpt.anchor, excerpt.label)); } });
store.clearUploadedImageIds = () => drafts.clearUploadedImageIds();
const ruler = bindRuler(document.getElementById('turn-ruler'), els.main, document.getElementById('ruler-tip'));

const inputDrawer = createInputDrawer({
  drawer: els.inputDrawer, titleEl: els.inputDrawerTitle, bodyEl: els.inputDrawerBody, closeBtn: els.inputDrawerClose,
  onOpenChange: open => { if (open) overlays.closeAll(); els.scrim.hidden = !open && !overlays.active; },
  onAuthRequired: msg => conn.enterAuthRequired(msg),
});

const inspector = createInspector({
  gridEl: els.deskGrid, panelEl: els.deskInspector, resizerEl: els.inspectorResizer,
  tabsEl: els.inspectorTabs, bodyEl: els.inspectorBody, closeBtn: els.inspectorClose, toggleBtn: els.inspectorToggle,
  getState: () => store.state,
  getBrowseModuleId: () => (store.navView === 'module' ? (store.browseModuleId || store.state?.module) : null),
  onPutDraft: async (text, moduleId) => {
    if (moduleId && store.state?.module !== moduleId) await actions.enterModule(moduleId);
    if (moduleId && store.state?.module !== moduleId) return;
    setStage('discuss');
    els.messageInput.value += (els.messageInput.value ? '\n' : '') + text;
    els.messageInput.dispatchEvent(new Event('input'));
    els.messageInput.focus({ preventScroll: true });
  },
  onOpenExam: topic => workbench.openExam(topic),
  onJumpReader: pin => {
    const hl = Array.isArray(pin.highlightLines) ? pin.highlightLines : null;
    store.readerJumpTarget = {
      resourceId: pin.resourceId, entry: pin.entry || '',
      startLine: hl ? hl[0] : (pin.startLine || 1),
      endLine: hl ? hl[1] : (pin.endLine || pin.startLine || 1),
      page: pin.page || 1,
    };
    clearStudio(); setStage('read');
  },
  onExternalOpen: ref => { if (ref) void actions.sendCommand(`/open ${ref}`); },
  getCloseRevision: async moduleId => {
    if(store.state?.module!==moduleId)await actions.enterModule(moduleId);
    return store.state?.closeRevision;
  },
  onSendExcerpt: stageExcerpt,
  onNoteCreated: note => openExcerptNote(store.browseModuleId || store.state?.module, note),
  onReviewLedger: async moduleId => {
    if(workbench.gate?.())return;
    if(moduleId && store.state.module!==moduleId)await actions.enterModule(moduleId);
    if(!moduleId || store.state.module===moduleId)void actions.sendCommand('/evolve');
  },
  onAuthRequired: msg => conn.enterAuthRequired(msg),
  onRefresh: () => void conn.refreshStateNow(),
  onPlanGoal: (id, content) => openGoalPlanner(id, content),
  showToast: msg => overlays.showToast(msg),
});

function pinFromAnchor(moduleId, anchor, label) {
  return { moduleId, resourceId: anchor.resourceId, entry: anchor.entry || '', kind: anchor.kind,
    label: label || anchor.entry || '摘录原文', filename: anchor.entry || label || '', page: anchor.page || 1,
    startLine: Math.max(1, (anchor.startLine || 1) - 60),
    highlightLines: anchor.kind === 'text' ? [anchor.startLine, anchor.endLine || anchor.startLine] : undefined };
}
async function stageExcerpt(excerpt) {
  if (isExamLocked(store.state)) return;
  if (store.state?.module !== excerpt.moduleId) await actions.enterModule(excerpt.moduleId);
  if (store.state?.module !== excerpt.moduleId || isExamLocked(store.state)) return;
  drafts.setExcerpt(excerpt);
  if (excerpt.anchor) inspector.pinSource(pinFromAnchor(excerpt.moduleId, excerpt.anchor, excerpt.label));
  setStage('discuss'); requestAnimationFrame(() => els.messageInput.focus());
}
function openExcerptNote(moduleId, note) {
  if (!note || !moduleId || isExamLocked(store.state)) return;
  store.noteJumpId = note.id;
  if (note.anchor && note.anchor.kind !== 'turn') inspector.pinSource(pinFromAnchor(moduleId, note.anchor, note.sourceLabel));
  clearStudio();
  setStage('notes');
  overlays.showToast('已摘录到「我的笔记」');
}

async function saveTurnAsNote(entry, moduleId) {
  if (!entry?.turnId || !moduleId) return;
  try {
    const cur = await listNotes(moduleId);
    const quote = String(entry.text || '').trim().slice(0, 600);
    await createNote(moduleId, {
      expectedVersion: cur.version ?? null, id: uid(),
      anchor: { kind: 'turn', turnId: entry.turnId, role: entry.role || 'assistant' },
      quote, judgment: '',
    });
    overlays.showToast('已摘录到「我的笔记」');
  } catch (e) { overlays.showToast(e.message || '摘录失败'); }
}

const conversation = new ConversationRenderer({
  onOpenInput: (entry, st, btn, label) => {
    if (window.innerWidth >= 840) inspector.openInput(entry, st, btn, label);
    else inputDrawer.open(entry, st, btn, label);
  },
  onCopy: text => { navigator.clipboard?.writeText(text).catch(() => {}); overlays.showToast('已复制这一轮的回答'); },
  onSaveNote: (entry, moduleId) => void saveTurnAsNote(entry, moduleId),
});

const conn = createConnection({
  store, onApplyState: applyServerState, onRender: () => renderAll(), onSoftSync: softSync,
  onAuthDrop: () => {
    modelPicker.close(); inputDrawer.close({ restoreFocus: false }); inspector.close(); overlays.closeAll();
    clearStudio(); drafts.handleAuthRequired(draftScope(store.state)); actions.resetTracking(); store.pendingExitCleanup = null;
  },
});

const actions = createActions({ store, els, drafts, conn, closeGate, onSoftSync: softSync, onScrollBottom: scrollToBottom });

const openGoalPlanner = createGoalPlanner({
  showToast: msg => overlays.showToast(msg),
  onGenerate: async (moduleId, text) => {
    if (gateReason(store.authRequired || !store.state).blocked || isExamLocked(store.state)) return false;
    if (store.state.module !== moduleId) await actions.enterModule(moduleId);
    if (store.state?.module !== moduleId || gateReason(false).blocked || isExamLocked(store.state)) return false;
    openModuleView(moduleId, 'discuss');
    return actions.runAction({ action: 'send', id: uid(), module: moduleId, closeRevision: store.state.closeRevision, text }, { snapBottom: true });
  },
});

const workbench = createWorkbench({
  getState: () => store.state, auth: m => conn.enterAuthRequired(m),
  transient: e => { if (isTransientError(e)) conn.beginReconnect(e); },
  gate: () => !store.state || store.authRequired || store.actionBusy || store.state.busy || store.state.approval || store.connStatus !== 'connected',
  putDraft: text => { els.messageInput.value += (els.messageInput.value ? '\n' : '') + text; els.messageInput.dispatchEvent(new Event('input')); els.messageInput.focus({ preventScroll: true }); },
  submit: (text, opts = {}, hooks = {}) => actions.runAction({
    action: 'send', id: uid(), module: opts.module ?? store.state.module, closeRevision: opts.closeRevision ?? store.state.closeRevision,
    text, ...(Object.hasOwn(opts, 'learningTarget') ? { learningTarget: opts.learningTarget } : {}),
  }, { snapBottom: true, onError: hooks.onError }),
  render: () => renderAll(), follow: () => { store.stickToBottom = distBottom() <= STICK_THRESHOLD; updateJump(); },
});

const modelPicker = createModelPicker({
  dialog: els.modelDialog, body: els.modelBody, footNote: els.modelFootNote, cancelBtn: els.modelCancel,
  closeBtn: els.modelClose, applyBtn: els.modelApply, getGate: modelGate,
  onApplied: c => { store.localError = ''; store.localNotice = `已应用 ${formatModelSummary(c)}（下次提问生效）`; softSync(); void conn.refreshStateNow(); },
  onConflict: () => void conn.refreshStateNow(), onAuthError: m => conn.enterAuthRequired(m), onTransientError: e => conn.beginReconnect(e),
});

const moduleModals = createModuleModals({
  dialog: els.modalDialog, titleEl: els.modalTitle, bodyEl: els.modalBody, closeBtn: els.modalClose,
  onRefresh: () => conn.refreshStateNow(), showToast: msg => overlays.showToast(msg),
});

function clearStudio() {
  unmountStudio(); unmountStudio = () => {}; studioKey = '';
  els.studioView.hidden = true;
}

function goHome() {
  if (isExamLocked(store.state)) return;
  workbench.backToStream(); clearStudio(); inspector.close();
  store.navView = 'home'; store.browseModuleId = null; store.stageTab = 'discuss';
  renderAll();
}

function openModuleView(moduleId, stage = 'discuss') {
  if (isExamLocked(store.state)) return;
  workbench.backToStream();
  if (store.browseModuleId !== moduleId) clearStudio();
  store.navView = 'module'; store.browseModuleId = moduleId; store.stageTab = stage;
  renderAll();
}

function setStage(stage) {
  if (isExamLocked(store.state) && stage !== 'discuss') return;
  workbench.backToStream();
  if (stage === 'read' && inspector.tab === 'source') inspector.close();
  store.stageTab = stage;
  renderAll();
}

function openGlobalView(viewName) {
  if (isExamLocked(store.state)) return;
  if (viewName === 'settings' && store.navView !== 'settings') {
    settingsReturn = { navView: store.navView, browseModuleId: store.browseModuleId, stageTab: store.stageTab };
  }
  workbench.backToStream(); inspector.close();
  store.navView = viewName; store.browseModuleId = null;
  renderAll();
}

function backFromSettings() {
  if (!settingsReturn) return goHome();
  Object.assign(store, settingsReturn);
  settingsReturn = null;
  renderAll();
}

const deskNav = createDeskNav({
  navEl: els.deskNav, gridEl: els.deskGrid, toggleBtn: els.navToggle,
  resizerEl: document.getElementById('nav-resizer'),
  onGoHome: () => {
    if (store.state?.module && store.navView === 'module' && store.browseModuleId === store.state.module && !leaveGate().blocked) {
      actions.leaveToLobby();
    } else goHome();
  },
  onOpenModule: id => openModuleView(id, 'overview'),
  onOpenGlobal: viewName => openGlobalView(viewName),
  onNewModule: (recipe = 'study') => moduleModals.openNewModuleModal({
    defaultRecipe: recipe, state: store.state, onCreated: mod => { deskNav.refreshArchived(); openModuleView(mod.id, mod.initialStage || 'overview'); },
  }),
  onOpenSettings: id => moduleModals.openModuleSettingsModal({
    moduleId: id, state: store.state, onChanged: () => deskNav.refreshArchived(),
  }),
});

const overlays = createOverlays({
  els, getState: () => store.state, getWorkbench: () => workbench,
  getDesk: () => ({
    browseModuleId: store.browseModuleId,
    setStage, goHome, openGlobal: openGlobalView,
    openInspector: tab => inspector.openTab(tab),
    openNewModule: () => moduleModals.openNewModuleModal({ state: store.state, onCreated: mod => openModuleView(mod.id, mod.initialStage || 'overview') }),
    openImportModule: () => moduleModals.openImportModal({ onImported: mod => mod?.id && openModuleView(mod.id, 'discuss') }),
    openModuleSettings: id => moduleModals.openModuleSettingsModal({ moduleId: id, state: store.state, onChanged: () => deskNav.refreshArchived() }),
  }),
  isBlocked: () => !store.state || store.authRequired || store.actionBusy || store.state.busy || store.connStatus !== 'connected',
  onSelectModule: id => actions.enterModule(id), onLeaveLobby: () => actions.leaveToLobby(),
  onConfirmClose: () => actions.settleAndClose(), onSendCmd: cmd => actions.sendCommand(cmd),
  onOpenModel: () => modelPicker.open(), onToggleTheme: () => workbench.toggleTheme(), getTheme: () => workbench.theme,
  onCloseOther: () => { if (inputDrawer.isOpen) inputDrawer.close({ restoreFocus: false }); },
});

const updateBanner = () => renderBanner(els.banner, store, {
  onReconnect: () => void conn.syncAndReconnect(),
  onClearError: () => { store.localError = ''; updateBanner(); },
  onClearNotice: () => { store.localNotice = ''; updateBanner(); },
});

function updateComposerControls() {
  const s = store.state, inLive = isLiveDiscuss(), hasApp = Boolean(s?.approval);
  const canCancel = Boolean(s?.canCancel), busy = Boolean(s?.busy), off = store.connStatus !== 'connected';
  els.composerWrap.hidden = !inLive || workbench.reviewing;
  if (!inLive) return drafts.updateComposerHeightVar();
  els.approvalBar.hidden = !hasApp; els.composerForm.hidden = hasApp;
  if (hasApp) {
    els.attachmentBar.hidden = true; els.excerptBar.hidden = true;
    els.revisePanel.hidden = !store.reviseOpen; els.approvalActions.hidden = store.reviseOpen;
    els.approveBtn.disabled = els.reviseBtn.disabled = els.rejectBtn.disabled = store.actionBusy || busy || off;
    els.reviseSubmit.disabled = store.actionBusy || busy || off || !els.reviseInput.value.trim();
  } else {
    store.reviseOpen = false; store.reviseTargetKey = null;
    els.attachmentBar.hidden = !drafts.attached;
    els.excerptBar.hidden = !drafts.excerpt;
    const hasContent = Boolean(els.messageInput.value.trim() || drafts.attached || drafts.excerpt);
    const locked = isExamLocked(s);
    els.messageInput.placeholder = locked ? '独立作答：合上资料，用你自己的话写' : '接着问，或先说说你是怎么理解的…';
    els.pickImageBtn.hidden = locked; els.pickImageBtn.disabled = locked || store.actionBusy || busy || off;
    els.cancelBtn.hidden = !canCancel; els.cancelBtn.disabled = store.actionBusy || off;
    els.sendBtn.hidden = canCancel && !hasContent; els.sendBtn.disabled = store.actionBusy || busy || off || !hasContent;
    if (els.messageInput.value) drafts.autoResizeTextarea(els.messageInput);
  }
  drafts.updateComposerHeightVar();
}

function renderModuleBar() {
  const s = store.state, modId = store.navView === 'module' ? (store.browseModuleId || s?.module) : null;
  const isDesktopRole = s?.clientRole !== 'phone';
  const show = Boolean(s && !store.authRequired && modId && !isExamLocked(s) && isDesktopRole);
  els.moduleBar.hidden = !show;
  if (!show) return;
  const mod = s.modules?.find(m => m.id === modId);
  const isPrivateLife = mod?.recipe === 'private-life';
  els.stageTabs.querySelectorAll('button[data-stage]').forEach(b => {
    const unmounted = store.stageTab === 'discuss' && s.module !== modId;
    b.setAttribute('aria-pressed', String(b.dataset.stage === (unmounted ? 'overview' : store.stageTab)));
    if (b.dataset.stage === 'notes') b.textContent = isPrivateLife ? '生活时间线' : '我的笔记';
  });
  if (mod?.evolvePaused) {
    els.moduleEnginePill.hidden = false; els.moduleEnginePill.className = 'module-pill is-paused'; els.moduleEnginePill.textContent = '自动复盘已暂停';
  } else {
    els.moduleEnginePill.hidden = true;
  }
  els.moduleSettingsBtn.hidden = !s.capabilities?.manage;
}

function renderUnmountedDiscuss(container, modId) {
  const mod = store.state?.modules?.find(m => m.id === modId);
  container.textContent = '';
  const box = el('div', 'panel-box');
  box.append(
    el('p', 'panel-kicker', mod?.locked ? '私域模块 · 仅本机可见' : `模块 · ${modId}`),
    el('h2', 'panel-title', mod?.name || modId),
    el('p', 'panel-desc', mod?.locked
      ? '已打开浏览视图，尚未接管当前活跃对话。点下方按钮进入对话，或直接切到「阅读」「我的笔记」离线整理。'
      : (mod?.status ? mod.status.replace(/^STATUS\s*:\s*/iu, '') : '尚未激活此模块的对话线程；现在可零消耗阅读资料、编辑笔记与四层记忆，需要发问时再进入讨论。')),
  );
  const acts = el('div', 'panel-actions');
  const enter = el('button', 'btn btn-brass', '进入讨论 ↵'); enter.type = 'button'; enter.dataset.browseAction = 'enter-discuss';
  enter.onclick = () => void actions.enterModule(modId);
  const read = el('button', 'btn btn-ghost', '先看资料'); read.type = 'button';
  read.onclick = () => setStage('read');
  const notes = el('button', 'btn btn-ghost', mod?.recipe === 'private-life' ? '生活时间线' : '查看笔记'); notes.type = 'button';
  notes.onclick = () => setStage('notes');
  acts.append(enter, read, notes);
  box.append(acts);
  container.append(box);
}

function mountStudio(key, mountFn) {
  els.content.hidden = true; els.studioView.hidden = false;
  if (studioKey === key) return;
  unmountStudio(); studioKey = key;
  unmountStudio = mountFn(els.studioView) || (() => {});
}

function softSync() {
  if (!store.state || !Object.hasOwn(store.state, 'modelSettings')) modelPicker.close();
  renderTopbar(els, {
    state: store.state, authRequired: store.authRequired, connStatus: store.connStatus,
    navView: store.navView, browseModuleId: store.browseModuleId, inspectorOpen: inspector.isOpen,
    modelDisabledReason: modelGate().reason, closeDisabledReason: closeGate().reason, leaveDisabledReason: leaveGate().reason,
  });
  deskNav.render({
    state: store.state, visible: Boolean(store.state && !store.authRequired && !isExamLocked(store.state) && store.navView !== 'settings'),
    navView: store.navView, browseModuleId: store.browseModuleId,
  });
  renderModuleBar();
  inspector.sync();
  modelPicker.syncGate(); workbench.syncGate(); updateBanner(); updateComposerControls();
  if (!store.authRequired && store.state && store.navView === 'home') {
    const off = store.actionBusy || store.connStatus !== 'connected';
    els.content.querySelectorAll('.module-card, [data-resume-action="continue"], [data-resume-action="exam"], .focus-parked')
      .forEach(b => { b.disabled = off; });
  }
}

function renderAll({ snapBottom = false } = {}) {
  const exam = isExamLocked(store.state);
  if (exam) {
    inspector.forceCloseForExam();
    clearStudio();
    if (drafts.excerpt) drafts.clearExcerpt();
    store.navView = 'module'; store.browseModuleId = store.state.module; store.stageTab = 'discuss';
  }
  const inLiveModView = Boolean(store.state?.module && store.navView === 'module' && (store.browseModuleId || store.state.module) === store.state.module);
  const reviewing = workbench.sync(inLiveModView || exam ? store.state : null, !store.authRequired);
  softSync();
  if (!isLiveDiscuss() || reviewing || exam) {
    ruler(null, false);
    if (inputDrawer.isOpen) inputDrawer.close({ restoreFocus: false });
  }
  if (reviewing) { clearStudio(); els.composerWrap.hidden = true; els.jumpBottom.hidden = true; return; }

  els.content.classList.toggle('is-home', !store.authRequired && Boolean(store.state) && store.navView === 'home');

  if (store.authRequired) {
    clearStudio(); conversation.reset(); els.content.hidden = false; els.composerWrap.hidden = true; els.jumpBottom.hidden = true;
    return renderAuthPanel(els.content, {
      localDesktop: isLocalDesktopOrigin(), expired: store.authExpired, fallbackPair: store.desktopFallbackPair,
      error: store.pairError, busy: store.pairBusy, recheckBusy: store.authRecheckBusy, recheckFailed: store.authRecheckFailed,
      onSubmit: c => conn.submitPairCode(c), onRecheck: () => conn.recheckAuth(),
      onToggleFallback: open => { store.desktopFallbackPair = open; store.pairError = ''; store.authRecheckFailed = ''; renderAll(); },
    });
  }
  if (!store.state) {
    clearStudio(); conversation.reset(); els.content.hidden = false; els.composerWrap.hidden = true; els.jumpBottom.hidden = true;
    if (store.connStatus === 'reconnecting' || store.connStatus === 'offline' || store.loadError) {
      return renderConnectionState(els.content, { reconnecting: store.connStatus === 'reconnecting', restarting: store.reconnectRestarting, message: store.loadError, busy: store.syncing, onRetry: () => void conn.syncAndReconnect() });
    }
    els.content.textContent = ''; els.content.append(el('div', 'empty-state', '正在连接 ORDO…'));
    return;
  }

  // Global Studio Views (Methods Library, My Persona, Weekly Review, Settings)
  if (store.navView === 'methods') {
    conversation.reset(); updateComposerControls(); updateJump();
    return mountStudio('global:methods', root => renderMethodStudio(root, {
      state: store.state, compact: false, showToast: msg => overlays.showToast(msg),
    }));
  }
  if (store.navView === 'persona') {
    conversation.reset(); updateComposerControls(); updateJump();
    return mountStudio('global:persona', root => renderPersonaStudio(root, {
      state: store.state, showToast: msg => overlays.showToast(msg),
    }));
  }
  if (store.navView === 'weekly') {
    conversation.reset(); updateComposerControls(); updateJump();
    const moduleScope = JSON.stringify(store.state.modules?.filter(m => !m.locked).map(m => [m.id, m.name]));
    return mountStudio('global:weekly:' + moduleScope, root => renderWeeklyStudio(root, {
      getModules: () => (store.state?.modules ?? []).filter(m => !m.locked),
      onJumpModule: (id, stage) => openModuleView(id, stage),
      onOpenReference: async (moduleId,ref) => {
        try {
          const result=await resolveRef(moduleId,ref);
          if(isExamLocked(store.state) || store.navView!=='weekly')return;
          store.readerJumpTarget={resourceId:result.resourceId,entry:result.entry,startLine:result.line || 1,endLine:result.endLine || result.line || 1,page:result.page || 1};
          openModuleView(moduleId,'read');
        }catch(error){overlays.showToast(error.status===404?'此引用未登记为本地资料':error.message);}
      },
    }));
  }
  if (store.navView === 'settings') {
    conversation.reset(); updateComposerControls(); updateJump();
    return mountStudio('global:settings', root => renderSettingsStudio(root, {
      getTheme: () => workbench.theme, onToggleTheme: () => workbench.toggleTheme(), showToast: msg => overlays.showToast(msg),
      getEngines: () => store.state?.engines ?? [],
      onBack: backFromSettings,
    }));
  }

  // Overview
  if (store.navView === 'home') {
    clearStudio(); els.content.hidden = false;
    const left = store.activeModule !== null; conversation.reset(); store.activeModule = null; store.lobbyIndex = -1;
    renderDeskHome(els.content, {
      state: store.state, busy: store.actionBusy || store.connStatus !== 'connected',
      onSelectModule: id => actions.enterModule(id),
      onBrowseModule: id => openModuleView(id, 'overview'),
      onBrowseRead: id => openModuleView(id, 'read'),
      onOpenRoute: id => {
        if (store.state.clientRole !== 'desktop') return actions.enterModule(id, () => workbench.openRoute());
        openModuleView(id, 'overview');
        inspector.openTab('route');
      },
      onOpenExam: (id, topic) => actions.enterModule(id, () => workbench.openExam(topic)),
      onNewModule: (recipe = 'study') => moduleModals.openNewModuleModal({
        defaultRecipe: recipe, state: store.state, onCreated: mod => { deskNav.refreshArchived(); openModuleView(mod.id, mod.initialStage || 'overview'); },
      }),
      onHygiene: () => actions.sendCommand('/incident list'),
      onFocusChange: () => renderAll(),
    });
    updateComposerControls(); updateJump(); if (left) els.main.scrollTop = 0;
    return;
  }

  // Module Views: Read / Notes / Discuss
  const modId = store.browseModuleId || store.state.module;
  if (!modId) { store.navView = 'home'; return renderAll(); }
  const modMeta = store.state.modules?.find(m => m.id === modId);
  if (store.state.clientRole === 'desktop' && (store.stageTab === 'overview' || store.stageTab === 'discuss' && store.state.module !== modId)) {
    conversation.reset(); store.activeModule = null; updateComposerControls(); updateJump();
    return mountStudio(`overview:${modId}:${store.state.workspaceRevision}`, root => renderModuleOverview(root, {
      moduleId: modId, meta: modMeta, canRead: store.state.capabilities?.readResources,
      enter: () => store.state.module === modId ? setStage('discuss') : actions.enterModule(modId),
      onStage: (stage, target) => {
        if (stage === 'read' && target) store.readerJumpTarget = target;
        if (stage === 'notes' && target) store.noteJumpId = target.noteId;
        setStage(stage);
      },
      onExam: topic => actions.enterModule(modId, () => workbench.openExam(topic)),
      onRoute: () => inspector.openTab('route'),
    }));
  }

  if (store.stageTab === 'read') {
    conversation.reset(); updateComposerControls(); updateJump();
    const jump = store.readerJumpTarget; store.readerJumpTarget = null;
    if(!readerPositions.has(modId))readerPositions.set(modId,{});
    return mountStudio(`read:${modId}`, root => renderReaderStudio(root, {
      moduleId: modId, canManage: Boolean(store.state.capabilities?.manage), initialTarget: jump,
      readingState: readerPositions.get(modId),
      getCloseRevision: async targetMod => {
        if (store.state?.module !== targetMod) await actions.enterModule(targetMod);
        return store.state?.closeRevision;
      },
      onSendExcerpt: stageExcerpt,
      onPinSource: async pin => {
        if (store.state?.module !== modId) await actions.enterModule(modId);
        if ((store.browseModuleId || store.state?.module) !== modId || isExamLocked(store.state)) return;
        inspector.pinSource(pin); setStage('discuss');
      },
      onNoteCreated: note => openExcerptNote(modId, note),
      showToast: msg => overlays.showToast(msg),
    }));
  }

  if (store.stageTab === 'notes') {
    conversation.reset(); updateComposerControls(); updateJump();
    const initialNoteId = store.noteJumpId; store.noteJumpId = null;
    if (!noteDrafts.has(modId)) noteDrafts.set(modId, {});
    return mountStudio(`notes:${modId}`, root => renderNotesStudio(root, {
      state: noteDrafts.get(modId),
      moduleId: modId, initialNoteId, isPrivateLife: modMeta?.recipe === 'private-life',
      onJumpSource: anchor => {
        if (anchor.kind === 'turn') {
          if (store.state.module !== modId) return overlays.showToast('进入本模块讨论后可定位这轮对话');
          setStage('discuss');
          requestAnimationFrame(() => {
            const target = els.content.querySelector(`.entry-user[data-turn-id="${CSS.escape(anchor.turnId)}"]`);
            if (target) { target.scrollIntoView({ block: 'start', behavior: 'smooth' }); target.focus({ preventScroll: true }); }
            else overlays.showToast('这轮对话不在当前记录中');
          });
        } else {
          store.readerJumpTarget = { resourceId: anchor.resourceId, entry: anchor.entry || '', startLine: anchor.startLine || 1, endLine: anchor.endLine || anchor.startLine || 1, page: anchor.page || 1 };
          clearStudio(); setStage('read');
        }
      },
      onCompareSource: anchor => inspector.pinSource(pinFromAnchor(modId, anchor)),
      showToast: msg => overlays.showToast(msg),
    }));
  }

  // Discuss stage
  clearStudio(); els.content.hidden = false;
  if (store.state.module !== modId) {
    conversation.reset(); store.activeModule = null;
    renderUnmountedDiscuss(els.content, modId);
    updateComposerControls(); updateJump();
    return;
  }

  const follow = snapBottom || store.activeModule !== store.state.module || store.stickToBottom;
  store.activeModule = store.state.module;
  conversation.render(els.content, store.state);
  ruler(store.state, !exam);
  updateComposerControls();
  if (follow) requestAnimationFrame(scrollToBottom); else updateJump();
}

function applyServerState(next) {
  const assetsChanged=store.state?.workspaceRevision!==next?.workspaceRevision;
  const pastScope = draftScope(store.state), prevMod = store.state?.module ?? null, prevRev = store.state?.closeRevision;
  const prevApp = store.state?.approval?.key ?? null, nextApp = next?.approval?.key ?? null;
  store.state = next; store.authRequired = false; store.loadError = '';
  if(assetsChanged)document.dispatchEvent(new Event('ordo:assets-changed'));

  // Sync Desk Navigation with server live module transitions without hijacking offline studio browsing
  if (next.module && next.module !== prevMod) {
    store.navView = 'module'; store.browseModuleId = next.module; store.stageTab = 'discuss';
  } else if (!next.module && prevMod && store.navView === 'module' && store.browseModuleId === prevMod && store.stageTab === 'discuss') {
    store.navView = 'home'; store.browseModuleId = null;
  } else if (!next.module && !prevMod && !store.browseModuleId && store.navView === 'module') {
    store.navView = 'home';
  }

  if (pastScope !== draftScope(next)) {
    drafts.switchDraft(pastScope, draftScope(next));
    actions.resetTracking(); store.reviseOpen = false; store.reviseTargetKey = null; els.reviseInput.value = '';
  } else if (prevRev !== next.closeRevision) actions.clearCloseTracking();

  const cl = store.pendingExitCleanup;
  if (cl) {
    if (!next.module && (prevMod === cl.module || cl.reachedLobby)) {
      cl.reachedLobby = true;
      if (cl.accepted) { store.pendingExitCleanup = null; drafts.clearDraftIfMatching(cl.draftScope, cl.expectedText, cl.expectedAttachment); }
    } else if (next.module !== cl.module) store.pendingExitCleanup = null;
    else if (next.busy) cl.sawBusy = true;
    else if (cl.accepted && (cl.sawBusy || (next.notice && next.notice !== cl.prevNotice))) store.pendingExitCleanup = null;
  }
  if (!next.approval || (prevApp && nextApp !== prevApp)) {
    const changed = store.reviseOpen && store.reviseTargetKey && nextApp !== store.reviseTargetKey;
    store.reviseOpen = false; store.reviseTargetKey = null; actions.resetTracking(); els.reviseInput.value = '';
    if (changed) store.localError = '审批提案已更新，请重新核对后再操作。';
  }
  renderAll({ snapBottom: prevMod !== next.module });
}

bindAppEvents({
  els, store, drafts, actions, conn, overlays, inputDrawer, inspector, deskNav, modelPicker, workbench,
  onBackClick: () => {
    if (store.navView === 'settings') backFromSettings();
    else if (store.navView === 'module' && store.browseModuleId === store.state?.module && store.state?.module) actions.leaveToLobby();
    else goHome();
  },
  onStageSelect: stage => setStage(stage),
  onOpenModuleSettings: () => {
    const id = store.browseModuleId || store.state?.module;
    if (id) moduleModals.openModuleSettingsModal({ moduleId: id, state: store.state, onChanged: () => deskNav.refreshArchived() });
  },
  distBottom, scrollToBottom, updateJump, updateComposerControls, renderAll, softSync, stickThreshold: STICK_THRESHOLD,
});

if ('serviceWorker' in navigator && (window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); });
}
(async () => {
  const c = extractFragmentCode();
  if (c) { store.authRequired = true; store.desktopFallbackPair = true; await conn.submitPairCode(c); return; }
  await conn.syncAndReconnect();
})();
