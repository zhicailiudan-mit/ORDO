import { isLocalDesktopOrigin } from './auth-ui.js';

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function draftScope(s) {
  if (!s?.module) return null;
  return s.exam || s.examRequest || s.mode === 'EXAM' ? `${s.module}\0${s.closeRevision}` : s.module;
}

export function draftFingerprint(moduleId, text, attachment, excerptToken = '') {
  const fileSig = attachment?.file
    ? `${attachment.file.name}:${attachment.file.size}:${attachment.file.lastModified}`
    : '';
  return `${moduleId || ''}\0${text}\0${fileSig}\0${excerptToken}`;
}

export function createDraftManager({ els, getState, onUpdate, onOpenExcerpt }) {
  const parkedDrafts = new Map();
  let attached = null; // { file, url, imageId }
  let excerpt = null; // { token, label, quote, moduleId }
  let pendingSend = null; // { fingerprint, id, module, text, hadImage }

  function updateComposerHeightVar() {
    const h = els.composerWrap.hidden ? 0 : els.composerWrap.offsetHeight;
    els.app.style.setProperty('--composer-height', `${h}px`);
  }

  function autoResizeTextarea(el) {
    el.style.height = 'auto';
    const next = Math.max(26, el.scrollHeight);
    el.style.height = `${Math.min(150, next)}px`;
    el.style.overflowY = next > 150 ? 'auto' : 'hidden';
    updateComposerHeightVar();
  }

  function showExcerpt(next) {
    excerpt = next;
    if (els.excerptBar) {
      els.excerptBar.hidden = !next;
      if (els.excerptSource) {
        els.excerptSource.textContent = next ? `摘录 · ${next.label || ''}` : '';
        els.excerptSource.disabled = !next?.anchor;
        els.excerptSource.onclick = () => { if (excerpt?.anchor) onOpenExcerpt?.(excerpt); };
      }
      if (els.excerptQuote) els.excerptQuote.textContent = next ? next.quote || '' : '';
    }
    onUpdate?.();
  }

  function setExcerpt(next) {
    if (next) clearAttachment();
    showExcerpt(next || null);
  }

  function clearExcerpt() {
    pendingSend = null;
    showExcerpt(null);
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
    onUpdate?.();
  }

  function clearAttachment() {
    if (attached) URL.revokeObjectURL(attached.url);
    pendingSend = null;
    showAttachment(null);
  }

  function setAttachment(file) {
    clearAttachment();
    if (file) {
      showExcerpt(null);
      showAttachment({ file, url: URL.createObjectURL(file), imageId: null });
    }
  }

  function switchDraft(from, to) {
    const text = els.messageInput.value;
    if (from?.includes('\0')) {
      if (attached) URL.revokeObjectURL(attached.url);
    } else if (from && (text || attached || pendingSend)) {
      parkedDrafts.set(from, { text, attached, pendingSend });
    }
    const saved = parkedDrafts.get(to);
    parkedDrafts.delete(to);
    els.messageInput.value = saved?.text ?? '';
    pendingSend = saved?.pendingSend ?? null;
    if (excerpt && excerpt.moduleId !== to) showExcerpt(null);
    showAttachment(saved?.attached ?? null);
    autoResizeTextarea(els.messageInput);
  }

  function clearDraftIfMatching(scope, expectedText, expectedAttachment) {
    if (draftScope(getState()) !== scope) {
      const saved = parkedDrafts.get(scope);
      if (!saved || saved.text !== expectedText || saved.attached !== expectedAttachment) return;
      if (saved.attached) URL.revokeObjectURL(saved.attached.url);
      parkedDrafts.delete(scope);
      return;
    }
    if (els.messageInput.value !== expectedText || attached !== expectedAttachment) return;
    els.messageInput.value = '';
    autoResizeTextarea(els.messageInput);
    if (expectedAttachment) clearAttachment();
    if (excerpt) clearExcerpt();
  }

  function clearUploadedImageIds() {
    if (attached) attached.imageId = null;
    for (const saved of parkedDrafts.values()) if (saved.attached) saved.attached.imageId = null;
  }

  function handleAuthRequired(scope) {
    pendingSend = null;
    showExcerpt(null);
    if (isLocalDesktopOrigin()) {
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
  }

  return {
    autoResizeTextarea,
    updateComposerHeightVar,
    showAttachment,
    clearAttachment,
    setAttachment,
    setExcerpt,
    clearExcerpt,
    switchDraft,
    clearDraftIfMatching,
    clearUploadedImageIds,
    handleAuthRequired,
    get attached() { return attached; },
    get excerpt() { return excerpt; },
    get pendingSend() { return pendingSend; },
    set pendingSend(v) { pendingSend = v; },
  };
}
