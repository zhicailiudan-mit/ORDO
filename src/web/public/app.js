import { uid, isTransientError } from './api.js';
import { isLocalDesktopOrigin, renderAuthPanel, renderConnectionState } from './auth-ui.js';
import { createModelPicker, formatModelSummary } from './model-picker.js';
import { ConversationRenderer, renderLobby, renderTopbar } from './render.js';
import { bindRuler } from './turn-details.js';
import { createWorkbench } from './workbench.js';
import { createInputDrawer } from './input-panel.js';
import { createOverlays } from './overlays.js';
import { createDraftManager, draftScope } from './drafts.js';
import { createConnection, extractFragmentCode } from './connection.js';
import { createActions } from './actions.js';
import { bindAppEvents } from './events.js';
import { queryEls, renderBanner } from './dom.js';

const els = queryEls();
const STICK_THRESHOLD = 72;
const store = {
  state: null, hasConnectedOnce: false, authRequired: false, authExpired: false, authRecheckBusy: false,
  authRecheckFailed: '', desktopFallbackPair: false, connStatus: 'connecting', reconnectFailures: 0,
  reconnectAttempts: 0, reconnectRestarting: false, reconnectReason: '', reconnectActionInterrupted: false,
  loadError: '', localError: '', localNotice: '', pairError: '', pairBusy: false, actionBusy: false,
  reviseOpen: false, reviseTargetKey: null, composing: false, stickToBottom: true, activeModule: null,
  syncing: false, pendingExitCleanup: null, lobbyIndex: -1,
};

const distBottom = () => els.main.scrollHeight - els.main.scrollTop - els.main.clientHeight;
const scrollToBottom = () => { els.main.scrollTop = els.main.scrollHeight; store.stickToBottom = true; els.jumpBottom.hidden = true; };
const updateJump = () => {
  const inMod = Boolean(store.state?.module && !store.authRequired);
  els.jumpBottom.hidden = workbench.reviewing || !inMod || store.stickToBottom || els.main.scrollHeight <= els.main.clientHeight + 24;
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
const drafts = createDraftManager({ els, getState: () => store.state, onUpdate: () => updateComposerControls() });
store.clearUploadedImageIds = () => drafts.clearUploadedImageIds();
const ruler = bindRuler(document.getElementById('turn-ruler'), els.main, document.getElementById('ruler-tip'));
const inputDrawer = createInputDrawer({
  drawer: els.inputDrawer, titleEl: els.inputDrawerTitle, bodyEl: els.inputDrawerBody, closeBtn: els.inputDrawerClose,
  onOpenChange: open => { if (open) overlays.closeAll(); els.scrim.hidden = !open && !overlays.active; },
  onAuthRequired: msg => conn.enterAuthRequired(msg),
});
const conversation = new ConversationRenderer({
  onOpenInput: (entry, st, btn, label) => inputDrawer.open(entry, st, btn, label),
  onCopy: text => { navigator.clipboard?.writeText(text).catch(() => {}); overlays.showToast('已复制这一轮的回答'); },
});
const conn = createConnection({
  store, onApplyState: applyServerState, onRender: () => renderAll(), onSoftSync: softSync,
  onAuthDrop: () => { modelPicker.close(); inputDrawer.close({ restoreFocus: false }); overlays.closeAll(); drafts.handleAuthRequired(draftScope(store.state)); actions.resetTracking(); store.pendingExitCleanup = null; },
});
const actions = createActions({ store, els, drafts, conn, closeGate, onSoftSync: softSync, onScrollBottom: scrollToBottom });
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
const overlays = createOverlays({
  els, getState: () => store.state, getWorkbench: () => workbench,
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
  const s = store.state, inMod = Boolean(s?.module && !store.authRequired), hasApp = Boolean(s?.approval);
  const canCancel = Boolean(s?.canCancel), busy = Boolean(s?.busy), off = store.connStatus !== 'connected';
  els.composerWrap.hidden = !inMod || workbench.reviewing;
  if (!inMod) return drafts.updateComposerHeightVar();
  els.approvalBar.hidden = !hasApp; els.composerForm.hidden = hasApp;
  if (hasApp) {
    els.attachmentBar.hidden = true; els.revisePanel.hidden = !store.reviseOpen; els.approvalActions.hidden = store.reviseOpen;
    els.approveBtn.disabled = els.reviseBtn.disabled = els.rejectBtn.disabled = store.actionBusy || busy || off;
    els.reviseSubmit.disabled = store.actionBusy || busy || off || !els.reviseInput.value.trim();
  } else {
    store.reviseOpen = false; store.reviseTargetKey = null; els.attachmentBar.hidden = !drafts.attached;
    const hasContent = Boolean(els.messageInput.value.trim() || drafts.attached), locked = Boolean(s.exam || s.examRequest || s.mode === 'EXAM');
    els.messageInput.placeholder = locked ? '独立作答：合上资料，用你自己的话写' : '接着问，或先说说你是怎么理解的…';
    els.pickImageBtn.hidden = locked; els.pickImageBtn.disabled = locked || store.actionBusy || busy || off;
    els.cancelBtn.hidden = !canCancel; els.cancelBtn.disabled = store.actionBusy || off;
    els.sendBtn.hidden = canCancel && !hasContent; els.sendBtn.disabled = store.actionBusy || busy || off || !hasContent;
    if (els.messageInput.value) drafts.autoResizeTextarea(els.messageInput);
  }
  drafts.updateComposerHeightVar();
}

function softSync() {
  if (!store.state || !Object.hasOwn(store.state, 'modelSettings')) modelPicker.close();
  renderTopbar(els, { state: store.state, authRequired: store.authRequired, connStatus: store.connStatus, modelDisabledReason: modelGate().reason, closeDisabledReason: closeGate().reason, leaveDisabledReason: leaveGate().reason });
  modelPicker.syncGate(); workbench.syncGate(); updateBanner(); updateComposerControls();
  if (!store.authRequired && store.state && !store.state.module) {
    const off = store.actionBusy || store.connStatus !== 'connected';
    els.content.querySelectorAll('.module-card, .resume-actions button').forEach(b => { b.disabled = off; });
  }
}

function renderAll({ snapBottom = false } = {}) {
  const reviewing = workbench.sync(store.state, !store.authRequired);
  softSync();
  if (!store.state?.module || store.authRequired || reviewing || store.state.mode === 'EXAM' || store.state.examRequest) {
    ruler(null, false);
    if (inputDrawer.isOpen) inputDrawer.close({ restoreFocus: false });
  }
  if (reviewing) { els.composerWrap.hidden = true; els.jumpBottom.hidden = true; return; }
  if (store.authRequired) {
    conversation.reset(); els.composerWrap.hidden = true; els.jumpBottom.hidden = true;
    return renderAuthPanel(els.content, {
      localDesktop: isLocalDesktopOrigin(), expired: store.authExpired, fallbackPair: store.desktopFallbackPair,
      error: store.pairError, busy: store.pairBusy, recheckBusy: store.authRecheckBusy, recheckFailed: store.authRecheckFailed,
      onSubmit: c => conn.submitPairCode(c), onRecheck: () => conn.recheckAuth(),
      onToggleFallback: open => { store.desktopFallbackPair = open; store.pairError = ''; store.authRecheckFailed = ''; renderAll(); },
    });
  }
  if (!store.state) {
    conversation.reset(); els.composerWrap.hidden = true; els.jumpBottom.hidden = true;
    if (store.connStatus === 'reconnecting' || store.connStatus === 'offline' || store.loadError) {
      return renderConnectionState(els.content, { reconnecting: store.connStatus === 'reconnecting', restarting: store.reconnectRestarting, message: store.loadError, busy: store.syncing, onRetry: () => void conn.syncAndReconnect() });
    }
    els.content.textContent = ''; const loading = document.createElement('div'); loading.className = 'empty-state'; loading.textContent = '正在连接 ORDO…'; els.content.append(loading);
    return;
  }
  if (!store.state.module) {
    const left = store.activeModule !== null; conversation.reset(); store.activeModule = null; store.lobbyIndex = -1;
    renderLobby(els.content, {
      state: store.state, busy: store.actionBusy || store.connStatus !== 'connected',
      onSelectModule: id => actions.enterModule(id), onOpenRoute: id => actions.enterModule(id, () => workbench.openRoute()),
      onOpenExam: id => actions.enterModule(id, () => workbench.openExam()),
    });
    updateComposerControls(); updateJump(); if (left) els.main.scrollTop = 0;
    return;
  }
  const follow = snapBottom || store.activeModule !== store.state.module || store.stickToBottom;
  store.activeModule = store.state.module;
  conversation.render(els.content, store.state);
  ruler(store.state, store.state.mode !== 'EXAM' && !store.state.examRequest);
  updateComposerControls();
  if (follow) requestAnimationFrame(scrollToBottom); else updateJump();
}

function applyServerState(next) {
  const pastScope = draftScope(store.state), prevMod = store.state?.module ?? null, prevRev = store.state?.closeRevision;
  const prevApp = store.state?.approval?.key ?? null, nextApp = next?.approval?.key ?? null;
  store.state = next; store.authRequired = false; store.loadError = '';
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

bindAppEvents({ els, store, drafts, actions, conn, overlays, inputDrawer, modelPicker, workbench, distBottom, scrollToBottom, updateJump, updateComposerControls, renderAll, softSync, stickThreshold: STICK_THRESHOLD });
if ('serviceWorker' in navigator && (window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); });
}
(async () => {
  const c = extractFragmentCode();
  if (c) { store.authRequired = true; store.desktopFallbackPair = true; await conn.submitPairCode(c); return; }
  await conn.syncAndReconnect();
})();
