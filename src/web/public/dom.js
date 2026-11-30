const $ = id => document.getElementById(id);

export function queryEls() {
  return {
    app: $('app'), navToggle: $('nav-toggle'), backBtn: $('back-btn'), brandMark: $('brand-mark'),
    scopeLabel: $('scope-label'), connPill: $('conn-pill'), hygienePill: $('hygiene-pill'),
    closeBtn: $('close-btn'), inspectorToggle: $('inspector-toggle'), paletteBtn: $('palette-btn'),
    moreBtn: $('more-btn'), banner: $('banner'), deskGrid: $('desk-grid'), deskNav: $('desk-nav'),
    deskCenter: $('desk-center'), moduleBar: $('module-bar'), stageTabs: $('stage-tabs'),
    moduleEnginePill: $('module-engine-pill'), moduleSettingsBtn: $('module-settings-btn'),
    main: $('main'), content: $('content'), studioView: $('studio-view'),
    inspectorResizer: $('inspector-resizer'), deskInspector: $('desk-inspector'),
    inspectorTabs: $('inspector-tabs'), inspectorBody: $('inspector-body'), inspectorClose: $('inspector-close'),
    jumpBottom: $('jump-bottom'), composerWrap: $('composer-wrap'),
    excerptBar: $('excerpt-bar'), excerptSource: $('excerpt-source'), excerptQuote: $('excerpt-quote'),
    excerptRemove: $('excerpt-remove'), attachmentBar: $('attachment-bar'), attachmentThumb: $('attachment-thumb'),
    attachmentName: $('attachment-name'), attachmentSize: $('attachment-size'), attachmentRemove: $('attachment-remove'),
    approvalBar: $('approval-bar'), approvalActions: $('approval-actions'), approveBtn: $('approve-btn'),
    reviseBtn: $('revise-btn'), rejectBtn: $('reject-btn'), revisePanel: $('revise-panel'),
    reviseInput: $('revise-input'), reviseCancel: $('revise-cancel'), reviseSubmit: $('revise-submit'),
    composerForm: $('composer-form'), imageInput: $('image-input'), pickImageBtn: $('pick-image-btn'),
    messageInput: $('message-input'), cancelBtn: $('cancel-btn'), sendBtn: $('send-btn'),
    modelBtn: $('model-btn'), modelLabel: $('model-label'), modelHint: $('model-hint'),
    modelDialog: $('model-dialog'), modelBody: $('model-body'), modelFootNote: $('model-foot-note'),
    modelClose: $('model-close'), modelCancel: $('model-cancel'), modelApply: $('model-apply'),
    modalDialog: $('modal-dialog'), modalTitle: $('modal-title'), modalBody: $('modal-body'), modalClose: $('modal-close'),
    scrim: $('scrim'), paletteDialog: $('palette-dialog'), paletteInput: $('palette-input'),
    paletteList: $('palette-list'), mobileSheet: $('mobile-sheet'), mobileSheetBody: $('mobile-sheet-body'),
    closeDialog: $('close-dialog'), closeDialogDesc: $('close-dialog-desc'), closeCancel: $('close-cancel'),
    closeLeave: $('close-leave'), closeConfirm: $('close-confirm'), inputDrawer: $('input-drawer'),
    inputDrawerTitle: $('input-drawer-title'), inputDrawerBody: $('input-drawer-body'),
    inputDrawerClose: $('input-drawer-close'), toast: $('toast'),
  };
}

export function renderBanner(banner, store, { onReconnect, onClearError, onClearNotice }) {
  const show = (text, kind = 'info', actionLabel = '', onAction = null) => {
    banner.hidden = !text;
    banner.textContent = '';
    if (!text) return;
    banner.className = `banner ${kind === 'error' ? 'is-error' : kind === 'warn' ? 'is-warn' : ''}`;
    const inner = document.createElement('div');
    inner.className = 'banner-inner';
    const span = document.createElement('span');
    span.textContent = text;
    inner.append(span);
    if (actionLabel && onAction) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'banner-action';
      b.textContent = actionLabel;
      b.onclick = onAction;
      inner.append(b);
    }
    banner.append(inner);
  };

  if (store.authRequired || !store.state) return show('');
  if (store.connStatus === 'offline') {
    return show('连接已断开，重连后将自动同步最新状态（草稿已保留，不会重发消息）。', 'error', '重连', onReconnect);
  }
  if (store.connStatus === 'reconnecting') {
    const msg = store.reconnectReason || (store.reconnectRestarting
      ? 'ORDO 正在安全重启，正在重连并同步最新状态（草稿已保留，不会重发消息）…'
      : '连接暂时中断，正在重连并同步最新状态（草稿已保留，不会重发消息）…');
    return show(msg, 'warn', store.syncing ? '重连中…' : '立即重试', () => { if (!store.syncing) onReconnect(); });
  }
  if (store.localError) return show(store.localError, 'error', '关闭', onClearError);
  if (store.localNotice) return show(store.localNotice, 'info', '关闭', onClearNotice);
  if (store.state.notice && store.state.notice !== store.state.brief?.checkpoint) {
    return show(store.state.notice, /错误|失败|超时/u.test(store.state.notice) ? 'warn' : 'info');
  }
  show('');
}
