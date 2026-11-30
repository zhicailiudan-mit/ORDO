import { loadCodeMirror, pdfResourceUrl } from './api-v1.js';
import { isLocalDesktopOrigin } from './auth-ui.js';
import { el } from './detail-ui.js';

export function renderPinnedSource(container, pin, { onClear, onJumpReader, onInsertDraft, onExternalOpen } = {}) {
  container.textContent = '';
  if (!pin) {
    container.append(el('p', 'basis-empty', '还没有固定的对照资料'));
    return () => {};
  }
  const ctl = new AbortController();
  let viewer = null;

  const head = el('div', 'studio-head');
  const titleWrap = el('div');
  titleWrap.append(el('h2', '', pin.label || '对照资料'));
  const rangeText = pin.kind === 'pdf'
    ? `PDF · 第 ${pin.page || 1} 页`
    : (Array.isArray(pin.highlightLines)
      ? `定位第 ${pin.highlightLines[0]}${pin.highlightLines[1] !== pin.highlightLines[0] ? '–' + pin.highlightLines[1] : ''} 行`
      : (pin.startLine ? `第 ${pin.startLine} 行起` : '文本节选'));
  titleWrap.append(el('p', 'studio-sub', rangeText));
  head.append(titleWrap);

  const bar = el('div', 'studio-bar');
  if (onJumpReader) {
    const jb = el('button', 'ghost-btn', '转到主阅读区'); jb.type = 'button'; jb.dataset.pinAction = 'jump-reader';
    jb.onclick = () => onJumpReader(pin);
    bar.append(jb);
  }
  if (pin.rawRef && onInsertDraft) {
    const ib = el('button', 'ghost-btn', '插入草稿'); ib.type = 'button'; ib.dataset.pinAction = 'insert-draft';
    ib.onclick = () => onInsertDraft(pin.rawRef);
    bar.append(ib);
  }
  if (pin.rawRef && isLocalDesktopOrigin() && onExternalOpen) {
    const eb = el('button', 'ghost-btn', '外部打开'); eb.type = 'button'; eb.dataset.pinAction = 'external-open';
    eb.onclick = () => onExternalOpen(pin.rawRef);
    bar.append(eb);
  }
  const cb = el('button', 'ghost-btn', '取消固定'); cb.type = 'button';
  cb.onclick = () => onClear?.();
  bar.append(cb);
  container.append(head, bar);

  if (pin.kind === 'pdf') {
    const frame = document.createElement('iframe');
    frame.className = 'pdf-frame pinned-pdf-frame';
    frame.title = pin.label || '对照 PDF';
    frame.style.minHeight = '440px';
    frame.src = pdfResourceUrl(pin.moduleId, pin.resourceId, pin.entry || '', pin.page || 1);
    container.append(frame);
    return () => { ctl.abort(); };
  }

  const host = el('div', 'cm-inspector-viewer');
  host.dataset.pinnedViewer = 'cm6';
  container.append(host);

  const mountViewer = () => {
    loadCodeMirror().then(({ createCodeViewer }) => {
      if (ctl.signal.aborted || !host.isConnected) return;
      viewer?.destroy();
      viewer = createCodeViewer(host, {
        doc: pin.doc ?? pin.quote ?? '',
        filename: pin.filename || pin.entry || pin.label || '',
        startLine: pin.startLine || 1,
        highlightLines: pin.highlightLines || undefined,
        dark: document.documentElement.dataset.theme !== 'light',
      });
    }).catch(() => {});
  };
  mountViewer();
  window.addEventListener('ordo:theme', mountViewer, { signal: ctl.signal });
  return () => { ctl.abort(); viewer?.destroy(); viewer = null; };
}
