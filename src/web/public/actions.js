import { AuthError, isTransientError, postAction, uid, uploadImage } from './api.js';
import { draftFingerprint, draftScope } from './drafts.js';
import { hasCloseSupport } from './topbar.js';

export function createActions({ store, els, drafts, conn, closeGate, onSoftSync, onScrollBottom }) {
  let pendingDecision = null;
  let pendingClose = null;

  async function runAction(payload, { snapBottom = false, trackDecision = false, trackExit = null, onError = null } = {}) {
    if (store.actionBusy) return false;
    let id = payload.id;
    if (trackDecision) {
      const fp = `${payload.action}\0${payload.approvalKey || ''}\0${payload.text || ''}`;
      id = pendingDecision?.fingerprint === fp ? pendingDecision.id : (pendingDecision = { fingerprint: fp, id: uid() }).id;
    } else if (trackExit?.scoped) {
      const fp = `${payload.action}\0${trackExit.module}\0${String(trackExit.closeRevision)}`;
      id = pendingClose?.fingerprint === fp ? pendingClose.id : (pendingClose = { fingerprint: fp, id: uid() }).id;
    }
    const cleanup = trackExit?.clearDraft
      ? {
          module: trackExit.module, draftScope: trackExit.draftScope,
          expectedText: trackExit.expectedText, expectedAttachment: trackExit.expectedAttachment,
          prevNotice: store.state?.notice || '', accepted: false, reachedLobby: false, sawBusy: false,
        }
      : null;
    if (cleanup) store.pendingExitCleanup = cleanup;

    store.actionBusy = true; store.localError = ''; store.localNotice = '';
    onSoftSync();
    try {
      await postAction({ ...payload, ...(id ? { id } : {}) });
      if (trackDecision) pendingDecision = null;
      if (trackExit?.scoped && pendingClose?.id === id) pendingClose = null;
      if (cleanup && store.pendingExitCleanup === cleanup) {
        cleanup.accepted = true;
        if (!store.state?.module && cleanup.reachedLobby) {
          store.pendingExitCleanup = null;
          drafts.clearDraftIfMatching(cleanup.draftScope, cleanup.expectedText, cleanup.expectedAttachment);
        }
      }
      if (snapBottom) store.stickToBottom = true;
      return true;
    } catch (error) {
      if (cleanup && store.pendingExitCleanup === cleanup) store.pendingExitCleanup = null;
      const status = error?.status || 0;
      if (trackDecision && status >= 400 && status < 500) pendingDecision = null;
      if (trackExit?.scoped && status >= 400 && status < 500 && pendingClose?.id === id) pendingClose = null;
      if (error instanceof AuthError) conn.enterAuthRequired(error.message);
      else if (isTransientError(error)) conn.beginReconnect(error, { actionInterrupted: onError?.(error) !== true });
      else {
        if (status === 409) await conn.refreshStateNow();
        if (onError?.(error) !== true) {
          store.localError = error.message || (trackExit ? '操作失败，草稿已保留。' : '请求失败。');
          onSoftSync();
        }
      }
      return false;
    } finally {
      store.actionBusy = false;
      onSoftSync();
    }
  }

  async function enterModule(moduleId, afterEnter = null) {
    if (await runAction({ action: 'use', id: uid(), module: moduleId }, { snapBottom: true })) {
      await conn.refreshStateNow();
      afterEnter?.();
    }
  }

  async function exitModule(action, { targetModule, targetRevision, scoped, clearDraft, expectedText = '', expectedAttachment = null }) {
    if (closeGate().blocked) return false;
    const s = store.state;
    if (s?.module !== targetModule || (scoped && (!hasCloseSupport(s) || s.closeRevision !== targetRevision))) {
      store.localError = '当前模块已变化，请确认后再操作。';
      onSoftSync();
      return false;
    }
    const payload = scoped ? { action, module: targetModule, closeRevision: targetRevision } : { action };
    const ok = await runAction(payload, {
      trackExit: { module: targetModule, draftScope: draftScope(s), closeRevision: targetRevision, scoped, clearDraft, expectedText, expectedAttachment },
    });
    if (ok) void conn.refreshStateNow();
    return ok;
  }

  function leaveToLobby() {
    const s = store.state;
    if (closeGate().blocked || !s?.module) return;
    const scoped = hasCloseSupport(s);
    void exitModule('list', {
      targetModule: s.module,
      targetRevision: scoped ? s.closeRevision : undefined,
      scoped,
      clearDraft: false,
    });
  }

  function settleAndClose() {
    const s = store.state;
    if (closeGate().blocked || !s?.module) return;
    const supportsClose = hasCloseSupport(s);
    const rawText = els.messageInput.value, pendingAttachment = drafts.attached;
    void exitModule(supportsClose ? 'close' : 'list', {
      targetModule: s.module,
      targetRevision: supportsClose ? s.closeRevision : undefined,
      scoped: supportsClose,
      clearDraft: Boolean(rawText || pendingAttachment),
      expectedText: rawText,
      expectedAttachment: pendingAttachment,
    });
  }

  async function sendCommand(text) {
    const s = store.state;
    if (!s || store.actionBusy || s.busy || s.approval || store.connStatus !== 'connected') return;
    const ok = await runAction({
      action: 'send', id: uid(),
      module: s.module ?? null,
      ...(hasCloseSupport(s) ? { closeRevision: s.closeRevision } : {}),
      text,
    }, { snapBottom: Boolean(s.module) });
    if (ok) void conn.refreshStateNow();
  }

  async function sendCurrentDraft() {
    const s = store.state;
    if (store.actionBusy || s?.busy || s?.approval || store.connStatus !== 'connected' || !s?.module) return;
    const targetModule = s.module, targetRevision = s.closeRevision, targetScope = draftScope(s);
    const rawText = els.messageInput.value, text = rawText.trim(), pendingAttachment = drafts.attached;
    const pendingExcerpt = drafts.excerpt?.moduleId === targetModule ? drafts.excerpt : null;
    if (!text && !pendingAttachment && !pendingExcerpt) return;

    if (pendingAttachment && /^\/(?:close|list|quit)(?:\s|$)/iu.test(text)) {
      store.localError = '导航命令不能附带图片，请先移除图片。';
      onSoftSync(); return;
    }
    if (pendingExcerpt && text.startsWith('/')) {
      store.localError = '携带摘录时不能发送斜杠命令，请先移除摘录。';
      onSoftSync(); return;
    }
    if (!pendingAttachment && !pendingExcerpt && text === '/close') {
      if (!hasCloseSupport(s)) { store.localError = '此版本请点左上角返回书桌。'; onSoftSync(); return; }
      await exitModule('close', { targetModule, targetRevision, scoped: true, clearDraft: true, expectedText: rawText, expectedAttachment: null });
      return;
    }
    if (!pendingAttachment && !pendingExcerpt && text === '/list' && hasCloseSupport(s)) {
      await exitModule('list', { targetModule, targetRevision, scoped: true, clearDraft: true, expectedText: rawText, expectedAttachment: null });
      return;
    }

    const fp = draftFingerprint(targetModule, text, pendingAttachment, pendingExcerpt?.token || '');
    const actionId = drafts.pendingSend?.fingerprint === fp ? drafts.pendingSend.id : uid();
    drafts.pendingSend = { fingerprint: fp, id: actionId, module: targetModule, text, hadImage: Boolean(pendingAttachment) };

    store.actionBusy = true; store.localError = ''; store.localNotice = ''; onSoftSync();
    try {
      let imageId;
      if (pendingAttachment) {
        imageId = pendingAttachment.imageId || await uploadImage(pendingAttachment.file);
        pendingAttachment.imageId = imageId;
      }
      const payload = { id: actionId, action: 'send', module: targetModule, closeRevision: targetRevision, text };
      if (imageId) payload.imageId = imageId;
      if (pendingExcerpt?.token) payload.excerptToken = pendingExcerpt.token;
      await postAction(payload);
      drafts.clearDraftIfMatching(targetScope, rawText, pendingAttachment);
      if (pendingExcerpt) drafts.clearExcerpt();
      if (drafts.pendingSend?.id === actionId) drafts.pendingSend = null;
      store.stickToBottom = true;
      requestAnimationFrame(() => onScrollBottom());
    } catch (error) {
      const status = error?.status || 0;
      if (status >= 400 && status < 500) {
        if (drafts.pendingSend?.id === actionId) drafts.pendingSend = null;
        if (pendingAttachment && status === 400) pendingAttachment.imageId = null;
      }
      if (error instanceof AuthError) conn.enterAuthRequired(error.message);
      else if (isTransientError(error)) { if (pendingAttachment) pendingAttachment.imageId = null; conn.beginReconnect(error, { actionInterrupted: true }); }
      else {
        store.localError = error.message || '发送失败，草稿已保留。';
        onSoftSync();
        if (status === 409) void conn.refreshStateNow();
      }
    } finally {
      store.actionBusy = false; onSoftSync();
    }
  }

  function submitApproval(action, extra = {}, expectedKey = store.state?.approval?.key) {
    const currentKey = store.state?.approval?.key;
    if (!store.state?.approval || (expectedKey && currentKey !== expectedKey)) {
      store.localError = '审批提案已更新，请重新核对。';
      store.reviseOpen = false; store.reviseTargetKey = null; onSoftSync();
      return Promise.resolve(false);
    }
    return runAction({ action, ...(currentKey ? { approvalKey: currentKey } : {}), ...extra }, { trackDecision: true });
  }

  function resetTracking() { pendingDecision = null; pendingClose = null; }
  function clearCloseTracking() { pendingClose = null; }

  return { runAction, enterModule, leaveToLobby, settleAndClose, sendCommand, sendCurrentDraft, submitApproval, resetTracking, clearCloseTracking };
}
