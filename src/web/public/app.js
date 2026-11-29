import { AuthError, fetchState, isRestartError, isTransientError, openEventStream, pairWithCode, postAction, uid, uploadImage } from './api.js';
import { isLocalDesktopOrigin, renderAuthPanel, renderConnectionState } from './auth-ui.js';
import { createModelPicker, formatModelSummary } from './model-picker.js';
import { ConversationRenderer, hasCloseSupport, renderLobby, renderTopbar } from './render.js';

import { bindRuler } from './turn-details.js';
import { createWorkbench } from './workbench.js';

const els = {
  app: document.getElementById('app'),
  backBtn: document.getElementById('back-btn'),
  scopeLabel: document.getElementById('scope-label'),
  connPill: document.getElementById('conn-pill'),
  hygienePill: document.getElementById('hygiene-pill'),
  modelStrip: document.getElementById('model-strip'),
  modelBtn: document.getElementById('model-btn'),
  modelLabel: document.getElementById('model-label'),
  modelHint: document.getElementById('model-hint'),
  modelDialog: document.getElementById('model-dialog'),
  modelBody: document.getElementById('model-body'),
  modelFootNote: document.getElementById('model-foot-note'),
  modelClose: document.getElementById('model-close'),
  modelCancel: document.getElementById('model-cancel'),
  modelApply: document.getElementById('model-apply'),
  banner: document.getElementById('banner'),
  main: document.getElementById('main'),
  content: document.getElementById('content'),
  jumpBottom: document.getElementById('jump-bottom'),
  composerWrap: document.getElementById('composer-wrap'),
  attachmentBar: document.getElementById('attachment-bar'),
  attachmentThumb: document.getElementById('attachment-thumb'),
  attachmentName: document.getElementById('attachment-name'),
  attachmentSize: document.getElementById('attachment-size'),
  attachmentRemove: document.getElementById('attachment-remove'),
  approvalBar: document.getElementById('approval-bar'),
  approvalActions: document.getElementById('approval-actions'),
  approveBtn: document.getElementById('approve-btn'),
  reviseBtn: document.getElementById('revise-btn'),
  rejectBtn: document.getElementById('reject-btn'),
  revisePanel: document.getElementById('revise-panel'),
  reviseInput: document.getElementById('revise-input'),
  reviseCancel: document.getElementById('revise-cancel'),
  reviseSubmit: document.getElementById('revise-submit'),
  composerForm: document.getElementById('composer-form'),
  imageInput: document.getElementById('image-input'),
  pickImageBtn: document.getElementById('pick-image-btn'),
  messageInput: document.getElementById('message-input'),
  cancelBtn: document.getElementById('cancel-btn'),
  sendBtn: document.getElementById('send-btn'),
};

const conversation = new ConversationRenderer();
const STICK_THRESHOLD = 72;

const RECONNECT_DELAYS = [400, 700, 1000, 1500, 2500, 4000, 6000];
const OFFLINE_AFTER_FAILURES = 6;

let state = null;
let hasConnectedOnce = false;
let authRequired = false;
let authExpired = false;
let authRecheckBusy = false;
let authRecheckFailed = '';
let desktopFallbackPair = false;
let connStatus = 'connecting'; // connecting | connected | reconnecting | offline
let reconnectFailures = 0;
let reconnectAttempts = 0;
let reconnectRestarting = false;
let reconnectReason = '';
let reconnectActionInterrupted = false;
let loadError = '';
let localError = '';
let localNotice = '';
let pairError = '';
let pairBusy = false;
let actionBusy = false;
let reviseOpen = false;
let reviseTargetKey = null;
let composing = false;
let stickToBottom = true;
let activeModule = null;
let sse = null;
let reconnectTimer = null;
let syncing = false;
let attached = null; // { file, url, imageId }
const parkedDrafts = new Map(); // In this tab only. Unsent text and pictures never change module or enter storage.
let pendingSend = null; // { fingerprint, id, module, text, hadImage }
let pendingDecision = null; // { fingerprint, id }
let pendingClose = null; // { fingerprint, id }
let pendingExitCleanup = null; // { module, expectedText, expectedAttachment, accepted, reachedLobby }

const ruler = bindRuler(document.getElementById('turn-ruler'),els.main);
const workbench = createWorkbench({getState:()=>state, auth:enterAuthRequired,
  transient:e=>{if(isTransientError(e))beginReconnect(e);},
  gate:()=>!state || authRequired || actionBusy || state.busy || state.approval || connStatus!=='connected',
  putDraft:text=>{
    const input=els.messageInput;
    input.value+=(input.value?'\n':'')+text;
    input.dispatchEvent(new Event('input'));input.focus({preventScroll:true});
  },
  submit:(text,opts={},hooks={})=>runAction({
    action:'send', id:uid(),
    module:opts.module ?? state.module,
    closeRevision:opts.closeRevision ?? state.closeRevision,
    text,
    ...(Object.hasOwn(opts,'learningTarget') ? {learningTarget:opts.learningTarget} : {}),
  },{snapBottom:true, onError:hooks.onError}),
  render:()=>renderAll(), follow:()=>{stickToBottom=distanceFromBottom()<=STICK_THRESHOLD;updateJumpButton();}});
els.content.addEventListener('ordo-auth-required',e=>enterAuthRequired(e.detail?.message || ''));
els.content.addEventListener('ordo-details',e=>{
  stickToBottom=!e.detail && distanceFromBottom()<=STICK_THRESHOLD;updateJumpButton();
});
els.content.addEventListener('click', e=>{
  const ref=e.target.closest('button[data-source-ref]');
  if(!ref || !state?.module || authRequired || state.approval || state.mode==='EXAM' || state.examRequest)return;
  const input=els.messageInput, start=input.selectionStart ?? input.value.length, end=input.selectionEnd ?? start;
  const quote=(start && !/\s$/u.test(input.value.slice(0,start))?' ':'')+ref.dataset.sourceRef+' ';
  input.setRangeText(quote,start,end,'end');input.dispatchEvent(new Event('input'));input.focus({preventScroll:true});
});
function extractFragmentCode() {
  const hash = window.location.hash;
  if (!hash || hash.length < 2) return null;
  const params = new URLSearchParams(hash.slice(1));
  const code = params.get('code')?.trim() || null;
  if (code) {
    params.delete('code');
    const rest = params.toString();
    history.replaceState(null, '', window.location.pathname + window.location.search + (rest ? `#${rest}` : ''));
  }
  return code;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function draftFingerprint(moduleId, text, attachment) {
  const fileSig = attachment?.file
    ? `${attachment.file.name}:${attachment.file.size}:${attachment.file.lastModified}`
    : '';
  return `${moduleId || ''}\0${text}\0${fileSig}`;
}

function distanceFromBottom() {
  return els.main.scrollHeight - els.main.scrollTop - els.main.clientHeight;
}

function scrollToBottom() {
  els.main.scrollTop = els.main.scrollHeight;
  stickToBottom = true;
  els.jumpBottom.hidden = true;
}

function updateJumpButton() {
  const inModule = Boolean(state && state.module && !authRequired);
  els.jumpBottom.hidden = workbench.reviewing || !inModule || stickToBottom || els.main.scrollHeight <= els.main.clientHeight + 24;
}

function updateComposerHeightVar() {
  const h = els.composerWrap.hidden ? 0 : els.composerWrap.offsetHeight;
  els.app.style.setProperty('--composer-height', `${h}px`);
}

function autoResizeTextarea(el) {
  el.style.height = 'auto';
  const next = Math.max(40, el.scrollHeight);
  el.style.height = `${Math.min(140, next)}px`;
  el.style.overflowY = next > 140 ? 'auto' : 'hidden';
  updateComposerHeightVar();
}

function showAttachment(next) {
  attached = next;
  els.imageInput.value = '';
  els.attachmentThumb.hidden = false;
  if (next) {
    els.attachmentThumb.src = next.url;
    els.attachmentName.textContent = next.file.name || '已选图片';
    els.attachmentSize.textContent = formatBytes(next.file.size);
  } else {
    els.attachmentThumb.removeAttribute('src');
    els.attachmentName.textContent = '';
    els.attachmentSize.textContent = '';
  }
  els.attachmentBar.hidden = !next;
  updateComposerControls();
}

function clearAttachment() {
  if (attached) URL.revokeObjectURL(attached.url);
  pendingSend = null;
  showAttachment(null);
}

function setAttachment(file) {
  clearAttachment();
  if (file) showAttachment({file,url:URL.createObjectURL(file),imageId:null});
}

function draftScope(s) {
  if(!s?.module)return null;
  return s.exam || s.examRequest || s.mode==='EXAM' ? s.module+'\0'+s.closeRevision : s.module;
}
function switchDraft(from,to) {
  const text = els.messageInput.value;
  if (from?.includes('\0')) { if(attached)URL.revokeObjectURL(attached.url); }
  else if (from && (text || attached || pendingSend)) parkedDrafts.set(from,{text,attached,pendingSend});
  const saved = parkedDrafts.get(to);
  parkedDrafts.delete(to);
  els.messageInput.value = saved?.text ?? '';
  pendingSend = saved?.pendingSend ?? null;
  showAttachment(saved?.attached ?? null);
  autoResizeTextarea(els.messageInput);
}

function showBanner(text, kind = 'info', actionLabel = '', onAction = null) {
  if (!text) {
    els.banner.hidden = true;
    els.banner.textContent = '';
    return;
  }
  els.banner.hidden = false;
  els.banner.className = `banner ${kind === 'error' ? 'is-error' : kind === 'warn' ? 'is-warn' : ''}`;
  els.banner.textContent = '';
  const inner = document.createElement('div');
  inner.className = 'banner-inner';
  const span = document.createElement('span');
  span.textContent = text;
  inner.appendChild(span);
  if (actionLabel && onAction) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'banner-action';
    btn.textContent = actionLabel;
    btn.addEventListener('click', onAction);
    inner.appendChild(btn);
  }
  els.banner.appendChild(inner);
}

function modelGate() {
  if (authRequired || !state || !Object.hasOwn(state, 'modelSettings')) return { blocked: true, reason: '' };
  if (connStatus === 'offline') return { blocked: true, reason: '已断开' };
  if (connStatus === 'reconnecting') return { blocked: true, reason: '重连中' };
  if (state.approval) return { blocked: true, reason: '审批中' };
  if (state.busy) return { blocked: true, reason: '回复中' };
  if (actionBusy) return { blocked: true, reason: '操作中' };
  return { blocked: false, reason: '' };
}

function closeGate() {
  if (authRequired || !state || !state.module) return { blocked: true, reason: '' };
  if (connStatus === 'offline') return { blocked: true, reason: '已断开' };
  if (connStatus === 'reconnecting') return { blocked: true, reason: '重连中' };
  if (state.approval && !state.approval.dismissible) return { blocked: true, reason: '审批中' };
  if (state.busy) return { blocked: true, reason: '回复中' };
  if (actionBusy) return { blocked: true, reason: '操作中' };
  return { blocked: false, reason: '' };
}

function syncLobbyDisabled() {
  if (authRequired || !state || state.module) return;
  const disabled = actionBusy || connStatus !== 'connected';
  for (const card of els.content.querySelectorAll('.module-card')) card.disabled = disabled;
}

function clearUploadedImageIds() {
  if (attached) attached.imageId = null;
  for (const saved of parkedDrafts.values()) if (saved.attached) saved.attached.imageId = null;
}

function syncTopbar() {
  if (!state || !Object.hasOwn(state, 'modelSettings')) modelPicker.close();
  renderTopbar(els, {
    state,
    authRequired,
    connStatus,
    modelDisabledReason: modelGate().reason,
    closeDisabledReason: closeGate().reason,
  });
  modelPicker.syncGate();
  workbench.syncGate();
}

const modelPicker = createModelPicker({
  dialog: els.modelDialog,
  body: els.modelBody,
  footNote: els.modelFootNote,
  cancelBtn: els.modelCancel,
  closeBtn: els.modelClose,
  applyBtn: els.modelApply,
  getGate: modelGate,
  onApplied(choice) {
    localError = '';
    localNotice = `已应用 ${formatModelSummary(choice)}（下次提问生效）`;
    updateBanner();
    void refreshStateNow();
  },
  onConflict() {
    void refreshStateNow();
  },
  onAuthError(message) {
    enterAuthRequired(message);
  },
  onTransientError(error) {
    beginReconnect(error);
  },
});

function updateBanner() {
  if (authRequired || !state) {
    showBanner('');
    return;
  }
  if (connStatus === 'offline') {
    showBanner('连接已断开，重连后将自动同步最新状态（草稿已保留，不会重发消息）。', 'error', '重连', () => void syncAndReconnect());
    return;
  }
  if (connStatus === 'reconnecting') {
    const msg = reconnectReason || (reconnectRestarting
      ? 'ORDO 正在安全重启，正在重连并同步最新状态（草稿已保留，不会重发消息）…'
      : '连接暂时中断，正在重连并同步最新状态（草稿已保留，不会重发消息）…');
    showBanner(msg, 'warn', syncing ? '重连中…' : '立即重试', () => { if (!syncing) void syncAndReconnect(); });
    return;
  }
  if (localError) {
    showBanner(localError, 'error', '关闭', () => { localError = ''; updateBanner(); });
    return;
  }
  if (localNotice) {
    showBanner(localNotice, 'info', '关闭', () => { localNotice = ''; updateBanner(); });
    return;
  }
  if (state.notice && state.notice !== state.brief?.checkpoint) {
    showBanner(state.notice, /错误|失败|超时/u.test(state.notice) ? 'warn' : 'info');
    return;
  }
  showBanner('');
}

function updateComposerControls() {
  const inModule = Boolean(state && state.module && !authRequired);
  const hasApproval = Boolean(state?.approval);
  const canCancel = Boolean(state?.canCancel);
  const busy = Boolean(state?.busy);
  const disconnected = connStatus !== 'connected';

  els.composerWrap.hidden = !inModule || workbench.reviewing;
  if (!inModule) {
    updateComposerHeightVar();
    return;
  }

  els.approvalBar.hidden = !hasApproval;
  els.composerForm.hidden = hasApproval;

  if (hasApproval) {
    els.attachmentBar.hidden = true;
    els.revisePanel.hidden = !reviseOpen;
    els.approvalActions.hidden = reviseOpen;
    els.approveBtn.disabled = actionBusy || busy || disconnected;
    els.reviseBtn.disabled = actionBusy || busy || disconnected;
    els.rejectBtn.disabled = actionBusy || busy || disconnected;
    els.reviseSubmit.disabled = actionBusy || busy || disconnected || !els.reviseInput.value.trim();
  } else {
    reviseOpen = false;
    reviseTargetKey = null;
    els.attachmentBar.hidden = !attached;
    const hasContent = Boolean(els.messageInput.value.trim() || attached);
    const locked=Boolean(state.exam||state.examRequest||state.mode==='EXAM');
    els.pickImageBtn.hidden=locked;els.pickImageBtn.disabled = locked || actionBusy || busy || disconnected;
    els.cancelBtn.hidden = !canCancel;
    els.cancelBtn.disabled = actionBusy || disconnected;
    els.sendBtn.hidden = canCancel && !hasContent;
    els.sendBtn.disabled = actionBusy || busy || disconnected || !hasContent;
    if (els.messageInput.value) autoResizeTextarea(els.messageInput);
  }
  updateComposerHeightVar();
}

function renderAll({ snapBottom = false } = {}) {
  const reviewing=workbench.sync(state,!authRequired);
  syncTopbar();
  updateBanner();
  if(!state?.module || authRequired || reviewing || state.mode==='EXAM' || state.examRequest)ruler(null,false);
  if(reviewing){els.composerWrap.hidden=true;els.jumpBottom.hidden=true;return;}
  if (authRequired) {
    conversation.reset();
    els.composerWrap.hidden = true;
    els.jumpBottom.hidden = true;
    renderAuthPanel(els.content, {
      localDesktop: isLocalDesktopOrigin(),
      expired: authExpired,
      fallbackPair: desktopFallbackPair,
      error: pairError,
      busy: pairBusy,
      recheckBusy: authRecheckBusy,
      recheckFailed: authRecheckFailed,
      onSubmit: submitPairCode,
      onRecheck: recheckAuth,
      onToggleFallback(open) {
        desktopFallbackPair = open;
        pairError = '';
        authRecheckFailed = '';
        renderAll();
      },
    });
    return;
  }

  if (!state) {
    conversation.reset();
    els.composerWrap.hidden = true;
    els.jumpBottom.hidden = true;
    if (connStatus === 'reconnecting' || connStatus === 'offline' || loadError) {
      renderConnectionState(els.content, {
        reconnecting: connStatus === 'reconnecting',
        restarting: reconnectRestarting,
        message: loadError,
        busy: syncing,
        onRetry: () => void syncAndReconnect(),
      });
    } else {
      els.content.textContent = '';
      const loading = document.createElement('div');
      loading.className = 'empty-state';
      loading.textContent = '正在连接 ORDO…';
      els.content.appendChild(loading);
    }
    return;
  }

  if (!state.module) {
    const leftModule = activeModule !== null;
    conversation.reset();
    activeModule = null;
    renderLobby(els.content, { state, busy: actionBusy || connStatus !== 'connected', onSelectModule: enterModule });
    updateComposerControls();
    updateJumpButton();
    if (leftModule) els.main.scrollTop = 0;
    return;
  }

  const switchedModule = activeModule !== state.module;
  const shouldFollow = snapBottom || switchedModule || stickToBottom;
  activeModule = state.module;
  conversation.render(els.content, state);
  ruler(state, state.mode !== 'EXAM' && !state.examRequest);
  updateComposerControls();

  if (shouldFollow) {
    requestAnimationFrame(() => scrollToBottom());
  } else {
    updateJumpButton();
  }
}

function applyServerState(next) {
  const pastScope=draftScope(state);
  const prevModule = state?.module ?? null;
  const prevCloseRevision = state?.closeRevision;
  const prevApprovalKey = state?.approval?.key ?? null;
  const nextApprovalKey = next?.approval?.key ?? null;

  state = next;
  authRequired = false;
  loadError = '';

  if (pastScope !== draftScope(next)) {
    switchDraft(pastScope,draftScope(next));
    pendingDecision = null;
    pendingClose = null;
    reviseOpen = false;
    reviseTargetKey = null;
    els.reviseInput.value = '';
  } else if (prevCloseRevision !== next.closeRevision) {
    pendingClose = null;
  }

  if (pendingExitCleanup) {
    if (!next.module && (prevModule === pendingExitCleanup.module || pendingExitCleanup.reachedLobby)) {
      pendingExitCleanup.reachedLobby = true;
      if (pendingExitCleanup.accepted) {
        const done = pendingExitCleanup;
        pendingExitCleanup = null;
        clearDraftIfMatching(done.draftScope,done.expectedText,done.expectedAttachment);
      }
    } else if (next.module !== pendingExitCleanup.module) {
      pendingExitCleanup = null;
    } else if (next.busy) {
      pendingExitCleanup.sawBusy = true;
    } else if (
      pendingExitCleanup.accepted &&
      (pendingExitCleanup.sawBusy || (next.notice && next.notice !== pendingExitCleanup.prevNotice))
    ) {
      // Core settled and stayed in the module (e.g., EXAM or missing state.md): preserve draft/attachment.
      pendingExitCleanup = null;
    }
  }

  if (!next.approval || (prevApprovalKey && nextApprovalKey !== prevApprovalKey)) {
    const changedWhileRevising = reviseOpen && reviseTargetKey && nextApprovalKey !== reviseTargetKey;
    reviseOpen = false;
    reviseTargetKey = null;
    pendingDecision = null;
    if (changedWhileRevising) {
      els.reviseInput.value = '';
      localError = '审批提案已更新，请重新核对后再操作。';
    } else if (!next.approval) {
      els.reviseInput.value = '';
    }
  }

  renderAll({ snapBottom: prevModule !== next.module });
}

function stopStream() {
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  if (sse) {
    sse.close();
    sse = null;
  }
}

function enterAuthRequired(message = '') {
  stopStream();
  modelPicker.close();
  const preserveLocal = isLocalDesktopOrigin();
  const scope = draftScope(state);
  const hadSession = hasConnectedOnce || Boolean(state);
  state = null;
  activeModule = null;
  authRequired = true;
  authExpired = hadSession;
  authRecheckBusy = false;
  authRecheckFailed = '';
  desktopFallbackPair = false;
  connStatus = 'connecting';
  reconnectFailures = 0;
  reconnectAttempts = 0;
  reconnectRestarting = false;
  reconnectReason = '';
  reconnectActionInterrupted = false;
  loadError = '';
  const defaultServer401 = !message || /请先在本机终端查看配对码|未配对或会话已失效/u.test(message);
  pairError = defaultServer401 ? '' : message;
  localError = '';
  localNotice = '';
  pendingSend = null;
  pendingDecision = null;
  pendingClose = null;
  pendingExitCleanup = null;
  if (preserveLocal) {
    for (const saved of parkedDrafts.values()) if (saved.attached) saved.attached.imageId = null;
    if (scope && !scope.includes('\0') && (els.messageInput.value || attached)) {
      const prev = parkedDrafts.get(scope);
      if (prev?.attached && prev.attached.url !== attached?.url) URL.revokeObjectURL(prev.attached.url);
      parkedDrafts.set(scope, {
        text: els.messageInput.value,
        attached: attached ? { ...attached, imageId: null } : null,
        pendingSend: null,
      });
    } else if (attached) {
      URL.revokeObjectURL(attached.url);
    }
    els.messageInput.value = '';
    showAttachment(null);
  } else {
    for (const saved of parkedDrafts.values()) if (saved.attached) URL.revokeObjectURL(saved.attached.url);
    parkedDrafts.clear();
    els.messageInput.value = '';
    clearAttachment();
  }
  renderAll();
}

function scheduleReconnect() {
  if (authRequired || reconnectTimer || navigator.onLine === false) return;
  const maxIdx = reconnectRestarting ? Math.min(4, RECONNECT_DELAYS.length - 1) : RECONNECT_DELAYS.length - 1;
  const wait = RECONNECT_DELAYS[Math.min(reconnectAttempts, maxIdx)];
  reconnectAttempts++;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void syncAndReconnect();
  }, wait);
}

function beginReconnect(error = null, { actionInterrupted = false, fromSync = false } = {}) {
  if (authRequired) return;
  stopStream();
  const restarting = isRestartError(error) || error?.status === 503;
  if (restarting) {
    reconnectRestarting = true;
    reconnectFailures = 0;
  } else if (fromSync) {
    reconnectFailures++;
  }
  if (actionInterrupted) reconnectActionInterrupted = true;

  const online = navigator.onLine !== false;
  if (!online) {
    connStatus = 'offline';
    reconnectRestarting = false;
  } else if (restarting || reconnectFailures < OFFLINE_AFTER_FAILURES) {
    connStatus = 'reconnecting';
  } else {
    connStatus = 'offline';
  }

  if (restarting) {
    reconnectReason = actionInterrupted
      ? 'ORDO 正在安全重启，本次操作未提交；正在重连并同步最新状态（草稿已保留）。'
      : 'ORDO 正在安全重启，正在重连并同步最新状态（草稿已保留，不会重发消息）…';
  } else if (actionInterrupted) {
    reconnectReason = '连接暂时中断，正在重连…（本次操作未确认，草稿已保留，不会自动重发）';
  }

  if (!state) {
    loadError = restarting
      ? 'ORDO 正在安全重启，正在等待服务就绪并同步当前状态…'
      : (connStatus === 'reconnecting'
        ? '连接暂时中断，正在重连并同步最新状态，不会重发消息…'
        : (error?.message || '连接失败。'));
    renderAll();
  } else {
    syncTopbar();
    updateBanner();
    updateComposerControls();
    syncLobbyDisabled();
  }
  scheduleReconnect();
}

function startStream() {
  stopStream();
  if (authRequired) return;
  const stream = openEventStream({
    onOpen() {
      if (sse !== stream) return;
      connStatus = 'connected';
      reconnectFailures = 0;
      reconnectAttempts = 0;
      reconnectRestarting = false;
      reconnectReason = '';
      syncTopbar();
      updateBanner();
      updateComposerControls();
      syncLobbyDisabled();
    },
    onState(next) {
      if (sse !== stream) return;
      connStatus = 'connected';
      hasConnectedOnce = true;
      reconnectFailures = 0;
      reconnectAttempts = 0;
      reconnectRestarting = false;
      reconnectReason = '';
      applyServerState(next);
    },
    onError() {
      if (sse !== stream) return;
      beginReconnect();
    },
  });
  sse = stream;
}

async function refreshStateNow() {
  try {
    const fresh = await fetchState();
    connStatus = 'connected';
    hasConnectedOnce = true;
    reconnectFailures = 0;
    reconnectAttempts = 0;
    reconnectRestarting = false;
    reconnectReason = '';
    applyServerState(fresh);
    if (!sse) startStream();
  } catch (error) {
    if (error instanceof AuthError) enterAuthRequired(error.message);
    else if (isTransientError(error)) beginReconnect(error);
  }
}

async function syncAndReconnect({ quiet = false } = {}) {
  if (syncing || authRequired) return;
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  syncing = true;
  const wasDisconnected = connStatus === 'reconnecting' || connStatus === 'offline';
  if (!quiet) {
    if (state) {
      connStatus = navigator.onLine !== false ? 'reconnecting' : 'offline';
      syncTopbar();
      updateBanner();
      updateComposerControls();
      syncLobbyDisabled();
    } else {
      if (connStatus === 'offline' && navigator.onLine !== false) {
        connStatus = 'reconnecting';
        reconnectFailures = 0;
        reconnectAttempts = 0;
      }
      renderAll();
    }
  }
  try {
    const fresh = await fetchState();
    const hadInterruptedAction = reconnectActionInterrupted;
    connStatus = 'connected';
    hasConnectedOnce = true;
    reconnectFailures = 0;
    reconnectAttempts = 0;
    reconnectRestarting = false;
    reconnectReason = '';
    reconnectActionInterrupted = false;
    loadError = '';
    if (wasDisconnected) {
      clearUploadedImageIds();
      if (hadInterruptedAction) {
        localError = '';
        localNotice = '已重新连接并同步最新状态；刚才未完成的操作未自动重发，草稿已保留。';
      }
    }
    applyServerState(fresh);
    startStream();
  } catch (error) {
    if (error instanceof AuthError) {
      enterAuthRequired(error.message);
    } else if (isTransientError(error)) {
      beginReconnect(error, { fromSync: true });
    } else {
      stopStream();
      connStatus = 'offline';
      if (!state) loadError = error.message || '连接失败。';
      else localError = error.message || '同步状态失败。';
      renderAll();
      scheduleReconnect();
    }
  } finally {
    syncing = false;
    if (!state && !authRequired) renderAll();
    else if (!authRequired && connStatus === 'reconnecting') updateBanner();
  }
}

async function recheckAuth() {
  if (!authRequired || authRecheckBusy) return;
  authRecheckBusy = true;
  authRecheckFailed = '';
  renderAll();
  try {
    const fresh = await fetchState();
    authRequired = false;
    authExpired = false;
    authRecheckFailed = '';
    desktopFallbackPair = false;
    pairError = '';
    connStatus = 'connected';
    hasConnectedOnce = true;
    reconnectFailures = 0;
    reconnectAttempts = 0;
    reconnectRestarting = false;
    reconnectReason = '';
    applyServerState(fresh);
    startStream();
  } catch (error) {
    if (error instanceof AuthError) {
      authRecheckFailed = '尚未检测到有效本机登录，请先双击桌面 ORDO 或运行 ordo 后再试。';
    } else if (isRestartError(error) || error?.status === 503) {
      authRecheckFailed = 'ORDO 正在安全重启，请稍等片刻再点重新检查。';
    } else {
      authRecheckFailed = error.message || '暂时无法连接到本机 ORDO 服务，请稍后再试。';
    }
  } finally {
    authRecheckBusy = false;
    if (authRequired) renderAll();
  }
}

async function submitPairCode(code) {
  if (pairBusy) return;
  pairBusy = true;
  pairError = '';
  renderAll();
  try {
    await pairWithCode(code);
    authRequired = false;
    authExpired = false;
    desktopFallbackPair = false;
    pairError = '';
    await syncAndReconnect();
  } catch (error) {
    authRequired = true;
    pairError = error.message || '配对码不正确，请重试。';
    renderAll();
  } finally {
    pairBusy = false;
    if (authRequired) renderAll();
  }
}

async function runAction(payload, { snapBottom = false, trackDecision = false, trackExit = null, onError = null } = {}) {
  if (actionBusy) return false;
  let id = payload.id;
  if (trackDecision) {
    const fp = `${payload.action}\0${payload.approvalKey || ''}\0${payload.text || ''}`;
    if (pendingDecision?.fingerprint === fp) id = pendingDecision.id;
    else {
      id = uid();
      pendingDecision = { fingerprint: fp, id };
    }
  } else if (trackExit?.scoped) {
    const fp = `${payload.action}\0${trackExit.module}\0${String(trackExit.closeRevision)}`;
    if (pendingClose?.fingerprint === fp) id = pendingClose.id;
    else {
      id = uid();
      pendingClose = { fingerprint: fp, id };
    }
  }
  const cleanup = trackExit?.clearDraft
    ? {
        module: trackExit.module,
        draftScope: trackExit.draftScope,
        expectedText: trackExit.expectedText,
        expectedAttachment: trackExit.expectedAttachment,
        prevNotice: state?.notice || '',
        accepted: false,
        reachedLobby: false,
        sawBusy: false,
      }
    : null;
  if (cleanup) pendingExitCleanup = cleanup;

  actionBusy = true;
  localError = '';
  localNotice = '';
  syncTopbar();
  updateBanner();
  updateComposerControls();
  try {
    await postAction({ ...payload, ...(id ? { id } : {}) });
    if (trackDecision) pendingDecision = null;
    if (trackExit?.scoped && pendingClose?.id === id) pendingClose = null;
    if (cleanup && pendingExitCleanup === cleanup) {
      cleanup.accepted = true;
      // HTTP 202 only confirms acceptance; clear draft ONLY once server confirms we actually returned to Lobby.
      if (!state?.module && cleanup.reachedLobby) {
        pendingExitCleanup = null;
        clearDraftIfMatching(cleanup.draftScope,cleanup.expectedText,cleanup.expectedAttachment);
      }
    }
    if (snapBottom) stickToBottom = true;
    return true;
  } catch (error) {
    if (cleanup && pendingExitCleanup === cleanup) pendingExitCleanup = null;
    const status = error?.status || 0;
    if (trackDecision && status >= 400 && status < 500) pendingDecision = null;
    if (trackExit?.scoped && status >= 400 && status < 500 && pendingClose?.id === id) pendingClose = null;
    if (error instanceof AuthError) {
      enterAuthRequired(error.message);
    } else if (isTransientError(error)) {
      beginReconnect(error, { actionInterrupted: onError?.(error) !== true });
    } else {
      if (status === 409) await refreshStateNow();
      if (onError?.(error) !== true) {
        localError = error.message || (trackExit ? '操作失败，草稿已保留。' : '请求失败。');
        updateBanner();
      }
    }
    return false;
  } finally {
    actionBusy = false;
    syncTopbar();
    updateComposerControls();
    syncLobbyDisabled();
  }
}

async function enterModule(moduleId) {
  if (await runAction({ action: 'use', module: moduleId }, { snapBottom: true })) {
    void refreshStateNow();
  }
}

function clearDraftIfMatching(module,expectedText,expectedAttachment) {
  if (draftScope(state) !== module) {
    const saved = parkedDrafts.get(module);
    if (!saved || saved.text !== expectedText || saved.attached !== expectedAttachment) return;
    if (saved.attached) URL.revokeObjectURL(saved.attached.url);
    parkedDrafts.delete(module);
    return;
  }
  if (els.messageInput.value !== expectedText || attached !== expectedAttachment) return;
  els.messageInput.value = '';
  autoResizeTextarea(els.messageInput);
  if (expectedAttachment) clearAttachment();
}

async function exitModule(action, { targetModule, targetRevision, scoped, clearDraft, expectedText = '', expectedAttachment = null }) {
  if (closeGate().blocked) return false;
  if (state?.module !== targetModule || (scoped && (!hasCloseSupport(state) || state.closeRevision !== targetRevision))) {
    localError = '当前模块已变化，请确认后再操作。';
    updateBanner();
    return false;
  }
  const payload = scoped ? { action, module: targetModule, closeRevision: targetRevision } : { action };
  const ok = await runAction(payload, {
    trackExit: { module: targetModule, draftScope:draftScope(state), closeRevision: targetRevision, scoped, clearDraft, expectedText, expectedAttachment },
  });
  if (ok) void refreshStateNow();
  return ok;
}

function confirmDiscardDraft({ supportsClose, hasText, hasImage }) {
  const act = supportsClose ? '结束本次' : '返回大厅';
  const what = hasText && hasImage ? '未发送的文字和图片' : hasText ? '未发送的草稿' : '未发送的图片';
  return window.confirm(`输入框还有${what}。\n\n点「确定」放弃草稿并${act}（返回大厅后清空，失败保留）；点「取消」继续编辑。`);
}

function handleTopbarExit() {
  if (closeGate().blocked || !state?.module) return;
  const targetModule = state.module;
  const supportsClose = hasCloseSupport(state);
  const targetRevision = supportsClose ? state.closeRevision : undefined;
  const rawText = els.messageInput.value;
  const trimmed = rawText.trim();
  const pendingAttachment = attached;
  const hasUnsentText = Boolean(trimmed) && !(supportsClose && !pendingAttachment && trimmed === '/close');
  const hasImage = Boolean(pendingAttachment);

  if ((hasUnsentText || hasImage) && !confirmDiscardDraft({ supportsClose, hasText: hasUnsentText, hasImage })) {
    return;
  }

  void exitModule(supportsClose ? 'close' : 'list', {
    targetModule,
    targetRevision,
    scoped: supportsClose,
    clearDraft: Boolean(rawText || pendingAttachment),
    expectedText: rawText,
    expectedAttachment: pendingAttachment,
  });
}

async function sendCurrentDraft() {
  if (actionBusy || state?.busy || state?.approval || connStatus !== 'connected' || !state?.module) return;
  // Capture target module BEFORE image upload so a desktop module switch cannot redirect this draft.
  const targetModule = state.module;
  const targetRevision = state.closeRevision;
  const targetScope=draftScope(state);
  const rawText = els.messageInput.value;
  const text = rawText.trim();
  const pendingAttachment = attached;
  if (!text && !pendingAttachment) return;

  if (pendingAttachment && /^\/(?:close|list|quit)(?:\s|$)/iu.test(text)) {
    localError = '导航命令不能附带图片，请先移除图片。';
    updateBanner();
    return;
  }

  if (!pendingAttachment && text === '/close') {
    if (!hasCloseSupport(state)) {
      localError = '此版本请点左上角「大厅」。';
      updateBanner();
      return;
    }
    await exitModule('close', {
      targetModule,
      targetRevision: state.closeRevision,
      scoped: true,
      clearDraft: true,
      expectedText: rawText,
      expectedAttachment: null,
    });
    return;
  }

  if (!pendingAttachment && text === '/list' && hasCloseSupport(state)) {
    await exitModule('list', {
      targetModule,
      targetRevision: state.closeRevision,
      scoped: true,
      clearDraft: true,
      expectedText: rawText,
      expectedAttachment: null,
    });
    return;
  }

  const fp = draftFingerprint(targetModule, text, pendingAttachment);
  const actionId = pendingSend?.fingerprint === fp ? pendingSend.id : uid();
  pendingSend = { fingerprint: fp, id: actionId, module: targetModule, text, hadImage: Boolean(pendingAttachment) };

  actionBusy = true;
  localError = '';
  localNotice = '';
  syncTopbar();
  updateBanner();
  updateComposerControls();
  try {
    let imageId;
    if (pendingAttachment) {
      imageId = pendingAttachment.imageId || await uploadImage(pendingAttachment.file);
      pendingAttachment.imageId = imageId;
    }
    const payload = { id: actionId, action: 'send', module: targetModule, closeRevision:targetRevision, text };
    if (imageId) payload.imageId = imageId;
    await postAction(payload);
    clearDraftIfMatching(targetScope,rawText,pendingAttachment);
    if (pendingSend?.id === actionId) pendingSend = null;
    stickToBottom = true;
    requestAnimationFrame(() => scrollToBottom());
  } catch (error) {
    const status = error?.status || 0;
    // Definite 4xx rejection means the server did not accept the action; unconfirmed (0/5xx) keeps actionId for explicit retry.
    if (status >= 400 && status < 500) {
      if (pendingSend?.id === actionId) pendingSend = null;
      if (pendingAttachment && status === 400) pendingAttachment.imageId = null;
    }
    if (error instanceof AuthError) {
      enterAuthRequired(error.message);
    } else if (isTransientError(error)) {
      if (pendingAttachment) pendingAttachment.imageId = null;
      beginReconnect(error, { actionInterrupted: true });
    } else {
      localError = error.message || '发送失败，草稿已保留。';
      updateBanner();
      if (status === 409) void refreshStateNow();
    }
  } finally {
    actionBusy = false;
    syncTopbar();
    updateComposerControls();
  }
}

function submitApproval(action, extra = {}, expectedKey = state?.approval?.key) {
  const currentKey = state?.approval?.key;
  if (!state?.approval || (expectedKey && currentKey !== expectedKey)) {
    localError = '审批提案已更新，请重新核对。';
    reviseOpen = false;
    reviseTargetKey = null;
    updateBanner();
    updateComposerControls();
    return Promise.resolve(false);
  }
  const payload = { action, ...(currentKey ? { approvalKey: currentKey } : {}), ...extra };
  return runAction(payload, { trackDecision: true });
}

function syncViewport() {
  const vv = window.visualViewport;
  if (!vv) return;
  const height = Math.round(vv.height);
  const top = Math.round(vv.offsetTop);
  const keyboardOpen = window.innerHeight - height > 120;
  const shrunk = height < window.innerHeight - 2 || top > 0;
  if (shrunk) {
    els.app.style.setProperty('--vv-height', `${Math.min(height, window.innerHeight)}px`);
    els.app.style.setProperty('--vv-top', `${Math.max(0, top)}px`);
  } else {
    els.app.style.removeProperty('--vv-height');
    els.app.style.removeProperty('--vv-top');
  }
  els.app.classList.toggle('kbd-open', keyboardOpen);
  updateComposerHeightVar();
  if (!workbench.reviewing && stickToBottom && state?.module) {
    requestAnimationFrame(() => scrollToBottom());
  }
}

// Event wiring
els.backBtn.addEventListener('click', () => handleTopbarExit());
els.modelBtn.addEventListener('click', () => modelPicker.open());
els.jumpBottom.addEventListener('click', () => scrollToBottom());

els.main.addEventListener('scroll', () => {
  stickToBottom = distanceFromBottom() <= STICK_THRESHOLD;
  updateJumpButton();
}, { passive: true });

els.pickImageBtn.addEventListener('click', () => els.imageInput.click());
els.imageInput.addEventListener('change', () => {
  const file = els.imageInput.files?.[0];
  if (file && !state?.exam && !state?.examRequest && state?.mode!=='EXAM') setAttachment(file);
});
els.attachmentThumb.addEventListener('error', () => {
  els.attachmentThumb.hidden = true;
});
els.attachmentRemove.addEventListener('click', () => clearAttachment());

els.messageInput.addEventListener('compositionstart', () => { composing = true; });
els.messageInput.addEventListener('compositionend', () => {
  composing = false;
  updateComposerControls();
});
els.messageInput.addEventListener('input', () => {
  if (pendingSend && els.messageInput.value.trim() !== pendingSend.text) pendingSend = null;
  if (pendingExitCleanup && els.messageInput.value !== pendingExitCleanup.expectedText) pendingExitCleanup = null;
  autoResizeTextarea(els.messageInput);
  updateComposerControls();
});
els.messageInput.addEventListener('keydown', (e) => {
  const coarse = window.matchMedia?.('(pointer: coarse)').matches;
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !composing && !coarse) {
    e.preventDefault();
    void sendCurrentDraft();
  }
});

els.composerForm.addEventListener('submit', (e) => {
  e.preventDefault();
  void sendCurrentDraft();
});

const cancelTarget=()=>state?.canCancel && {action:'cancel',module:state.module,closeRevision:state.closeRevision,...(state.cancelKey && {cancelKey:state.cancelKey})};
let aimedCancel;
els.cancelBtn.addEventListener('pointerdown',()=>{aimedCancel=cancelTarget();});
els.cancelBtn.addEventListener('pointercancel',()=>{aimedCancel=null;});
els.cancelBtn.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' ')aimedCancel=cancelTarget();});
els.cancelBtn.addEventListener('click', () => {
  const target=aimedCancel || cancelTarget();aimedCancel=null;
  if(target) void runAction(target);
});

els.approveBtn.addEventListener('click', () => void submitApproval('approve'));
els.rejectBtn.addEventListener('click', () => void submitApproval('reject'));
els.reviseBtn.addEventListener('click', () => {
  reviseOpen = true;
  reviseTargetKey = state?.approval?.key ?? null;
  updateComposerControls();
  els.reviseInput.focus();
});
els.reviseCancel.addEventListener('click', () => {
  reviseOpen = false;
  reviseTargetKey = null;
  els.reviseInput.value = '';
  updateComposerControls();
});
els.reviseInput.addEventListener('input', () => {
  autoResizeTextarea(els.reviseInput);
  updateComposerControls();
});
els.reviseSubmit.addEventListener('click', async () => {
  const text = els.reviseInput.value.trim();
  if (!text) return;
  if (await submitApproval('revise', { text }, reviseTargetKey)) {
    reviseOpen = false;
    reviseTargetKey = null;
    els.reviseInput.value = '';
    updateComposerControls();
  }
});

if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', syncViewport);
  window.visualViewport.addEventListener('scroll', syncViewport);
  syncViewport();
}
window.addEventListener('resize', syncViewport);

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !authRequired) {
    void syncAndReconnect({ quiet: connStatus === 'connected' });
  }
});
window.addEventListener('pageshow', (e) => {
  if (e.persisted && !authRequired) void syncAndReconnect({ quiet: connStatus === 'connected' });
});
window.addEventListener('online', () => {
  if (!authRequired) {
    reconnectFailures = 0;
    reconnectAttempts = 0;
    void syncAndReconnect();
  }
});
window.addEventListener('offline', () => {
  if (authRequired) return;
  stopStream();
  connStatus = 'offline';
  reconnectRestarting = false;
  if (!state) {
    loadError = '网络已断开，恢复后将自动重连。';
    renderAll();
  } else {
    syncTopbar();
    updateBanner();
    updateComposerControls();
    syncLobbyDisabled();
  }
});
window.addEventListener('hashchange', () => {
  const code = extractFragmentCode();
  if (code) {
    authRequired = true;
    desktopFallbackPair = true;
    void submitPairCode(code);
  }
});

if ('serviceWorker' in navigator && (window.isSecureContext || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

// Boot
async function boot() {
  const fragmentCode = extractFragmentCode();
  if (fragmentCode) {
    authRequired = true;
    desktopFallbackPair = true;
    await submitPairCode(fragmentCode);
    return;
  }
  await syncAndReconnect();
}

void boot();
