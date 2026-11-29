import { extractFragmentCode } from './connection.js';

export function bindAppEvents({
  els, store, drafts, actions, conn, overlays, inputDrawer, modelPicker, workbench,
  distBottom, scrollToBottom, updateJump, updateComposerControls, renderAll, softSync, stickThreshold,
}) {
  els.backBtn.addEventListener('click', () => actions.leaveToLobby());
  els.closeBtn.addEventListener('click', () => overlays.openCloseDialog());
  els.paletteBtn.addEventListener('click', () => overlays.openPalette());
  els.moreBtn.addEventListener('click', () => overlays.openMobileSheet());
  els.hygienePill.addEventListener('click', () => actions.sendCommand('/incident list'));
  els.modelBtn.addEventListener('click', () => modelPicker.open());
  els.jumpBottom.addEventListener('click', scrollToBottom);

  els.main.addEventListener('scroll', () => {
    store.stickToBottom = distBottom() <= stickThreshold;
    updateJump();
  }, { passive: true });

  els.content.addEventListener('click', e => {
    const ref = e.target.closest('button[data-source-ref]');
    if (!ref || !store.state?.module || store.authRequired || store.state.approval || store.state.mode === 'EXAM' || store.state.examRequest) return;
    const inp = els.messageInput, st = inp.selectionStart ?? inp.value.length, en = inp.selectionEnd ?? st;
    const q = (st && !/\s$/u.test(inp.value.slice(0, st)) ? ' ' : '') + ref.dataset.sourceRef + ' ';
    inp.setRangeText(q, st, en, 'end');
    inp.dispatchEvent(new Event('input'));
    inp.focus({ preventScroll: true });
  });

  els.pickImageBtn.addEventListener('click', () => els.imageInput.click());
  els.imageInput.addEventListener('change', () => {
    const f = els.imageInput.files?.[0];
    if (f && !store.state?.exam && !store.state?.examRequest && store.state?.mode !== 'EXAM') drafts.setAttachment(f);
  });
  els.attachmentThumb.addEventListener('error', () => { els.attachmentThumb.hidden = true; });
  els.attachmentRemove.addEventListener('click', () => drafts.clearAttachment());

  els.messageInput.addEventListener('compositionstart', () => { store.composing = true; });
  els.messageInput.addEventListener('compositionend', () => { store.composing = false; updateComposerControls(); });
  els.messageInput.addEventListener('input', () => {
    if (drafts.pendingSend && els.messageInput.value.trim() !== drafts.pendingSend.text) drafts.pendingSend = null;
    if (store.pendingExitCleanup && els.messageInput.value !== store.pendingExitCleanup.expectedText) store.pendingExitCleanup = null;
    drafts.autoResizeTextarea(els.messageInput);
    updateComposerControls();
  });
  els.messageInput.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !store.composing && !window.matchMedia?.('(pointer: coarse)').matches) {
      e.preventDefault();
      void actions.sendCurrentDraft();
    }
  });
  els.composerForm.addEventListener('submit', e => { e.preventDefault(); void actions.sendCurrentDraft(); });

  const cancelTarget = () => store.state?.canCancel && {
    action: 'cancel', module: store.state.module, closeRevision: store.state.closeRevision,
    ...(store.state.cancelKey && { cancelKey: store.state.cancelKey }),
  };
  let aimedCancel;
  els.cancelBtn.addEventListener('pointerdown', () => { aimedCancel = cancelTarget(); });
  els.cancelBtn.addEventListener('pointercancel', () => { aimedCancel = null; });
  els.cancelBtn.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') aimedCancel = cancelTarget(); });
  els.cancelBtn.addEventListener('click', () => { const t = aimedCancel || cancelTarget(); aimedCancel = null; if (t) void actions.runAction(t); });

  els.approveBtn.addEventListener('click', () => void actions.submitApproval('approve'));
  els.rejectBtn.addEventListener('click', () => void actions.submitApproval('reject'));
  els.reviseBtn.addEventListener('click', () => {
    store.reviseOpen = true;
    store.reviseTargetKey = store.state?.approval?.key ?? null;
    updateComposerControls();
    els.reviseInput.focus();
  });
  els.reviseCancel.addEventListener('click', () => {
    store.reviseOpen = false; store.reviseTargetKey = null; els.reviseInput.value = ''; updateComposerControls();
  });
  els.reviseInput.addEventListener('input', () => { drafts.autoResizeTextarea(els.reviseInput); updateComposerControls(); });
  els.reviseSubmit.addEventListener('click', async () => {
    const text = els.reviseInput.value.trim();
    if (text && await actions.submitApproval('revise', { text }, store.reviseTargetKey)) {
      store.reviseOpen = false; store.reviseTargetKey = null; els.reviseInput.value = ''; updateComposerControls();
    }
  });

  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (store.state && !store.authRequired) overlays.openPalette();
      return;
    }
    if (e.key === 'Escape') {
      if (inputDrawer.isOpen) { e.preventDefault(); inputDrawer.close({ restoreFocus: true }); return; }
      if (overlays.active) { e.preventDefault(); overlays.closeAll(); return; }
      return;
    }
    if (!store.state || store.state.module || store.authRequired || overlays.active || e.target.matches('input,textarea,button,summary')) return;
    const cards = [...els.content.querySelectorAll('.module-card')];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      store.lobbyIndex = e.key === 'ArrowDown' ? Math.min(store.lobbyIndex + 1, cards.length - 1) : Math.max(store.lobbyIndex - 1, -1);
      cards.forEach((c, i) => c.classList.toggle('is-kbd-selected', i === store.lobbyIndex));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (store.lobbyIndex >= 0 && cards[store.lobbyIndex]) cards[store.lobbyIndex].click();
      else if (store.state.resumeCard?.moduleId) actions.enterModule(store.state.resumeCard.moduleId);
    }
  });

  const syncViewport = () => {
    const vv = window.visualViewport; if (!vv) return;
    const h = Math.round(vv.height), top = Math.round(vv.offsetTop);
    if (h < window.innerHeight - 2 || top > 0) {
      els.app.style.setProperty('--vv-height', `${Math.min(h, window.innerHeight)}px`);
      els.app.style.setProperty('--vv-top', `${Math.max(0, top)}px`);
    } else {
      els.app.style.removeProperty('--vv-height');
      els.app.style.removeProperty('--vv-top');
    }
    els.app.classList.toggle('kbd-open', window.innerHeight - h > 120);
    drafts.updateComposerHeightVar();
    if (!workbench.reviewing && store.stickToBottom && store.state?.module) requestAnimationFrame(scrollToBottom);
  };
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncViewport);
    window.visualViewport.addEventListener('scroll', syncViewport);
    syncViewport();
  }
  window.addEventListener('resize', syncViewport);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !store.authRequired) void conn.syncAndReconnect({ quiet: store.connStatus === 'connected' });
  });
  window.addEventListener('pageshow', e => {
    if (e.persisted && !store.authRequired) void conn.syncAndReconnect({ quiet: store.connStatus === 'connected' });
  });
  window.addEventListener('online', () => {
    if (!store.authRequired) { store.reconnectFailures = 0; store.reconnectAttempts = 0; void conn.syncAndReconnect(); }
  });
  window.addEventListener('offline', () => {
    if (store.authRequired) return;
    conn.stopStream(); store.connStatus = 'offline'; store.reconnectRestarting = false;
    if (!store.state) { store.loadError = '网络已断开，恢复后将自动重连。'; renderAll(); } else softSync();
  });
  window.addEventListener('hashchange', () => {
    const c = extractFragmentCode();
    if (c) { store.authRequired = true; store.desktopFallbackPair = true; void conn.submitPairCode(c); }
  });
}
