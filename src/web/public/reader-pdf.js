import { uid } from './api.js';
import { createNote, listNotes, pdfResourceUrl, previewExcerpt } from './api-v1.js';
import { button, el } from './detail-ui.js';
import { mountPdfViewer } from './pdf-viewer.js';
import { createReaderSelection } from './reader-selection.js';

const pageNumber = value => Math.max(1, Math.trunc(Number(value)) || 1);

export function renderPdfDoc(root, {
  moduleId, res, entry, targetName, page, signal, isCurrent,
  getCloseRevision, onSendExcerpt, onPinSource, onNoteCreated, showToast, state = {}, onState,
}) {
  const local = new AbortController();
  const cleanup = () => local.abort(); signal.addEventListener('abort', cleanup, { once: true });
  const currentDocument = () => !local.signal.aborted && isCurrent();
  let currentPage = pageNumber(page ?? state.page), version = null, loadedVersion = null, pending = false;
  if (page !== undefined && currentPage !== state.page) { state.topPage = currentPage; state.pageOffset = 0; }
  let quote = '', judgment = '', selectionIssue = '';
  const bar = el('div', 'reader-doc-bar reader-pdf-bar');
  const path = el('span', 'reader-doc-path', targetName); path.title = targetName;
  const index = el('input', 'text-field reader-pdf-page');
  index.type = 'number'; index.min = '1'; index.value = String(currentPage); index.setAttribute('aria-label', 'PDF 页码');
  const jump = el('form', 'reader-pdf-jump'); jump.append(index);
  const prev = button('上一页', () => changePage(currentPage - 1), 'ghost-btn reader-pdf-prev');
  const next = button('下一页', () => changePage(currentPage + 1), 'ghost-btn reader-pdf-next');
  const frame = el('div', 'pdf-stage reader-pdf-frame');
  const tray = el('div', 'excerpt-tray reader-pdf-tray');
  const dock = createReaderSelection(tray, { editable: true, onAsk: () => submit(true), onNote: () => submit(false),
    onEdit: text => { quote = text; version = loadedVersion; selectionIssue = ''; remember(); sync(); } });
  const manual = button('摘录', () => dock.open(), 'ghost-btn'); manual.title = '手动输入扫描件摘录';
  bar.append(path, prev, jump, next, manual);
  const pin = onPinSource && button('边读边聊', () => onPinSource(source()), 'btn btn-ghost is-sm');
  root.replaceChildren(bar, frame, tray);
  function source() { return { moduleId, resourceId: res.id, label: targetName, kind: 'pdf', entry, page: currentPage }; }
  function remember() {
    state.pages ??= {}; state.pages[currentPage] = { quote, judgment, sourceVersion: version };
    state.page = currentPage; onState?.({ page: currentPage });
  }
  function showPage() {
    selectionIssue = '';
    index.value = String(currentPage);
    const draft = state.pages?.[currentPage]; quote = draft?.quote || ''; judgment = draft?.judgment || '';
    version = draft?.quote ? draft.sourceVersion || loadedVersion : loadedVersion;
    dock.quote.placeholder = `第 ${currentPage} 页原句`; prev.disabled = currentPage === 1; onState?.({ page: currentPage }); sync();
  }
  function changePage(value) {
    const target = Math.min(Number(index.max) || Infinity, pageNumber(value));
    if (target === currentPage) return;
    remember(); currentPage = target; showPage(); viewer.goToPage(target);
  }
  jump.onsubmit = e => { e.preventDefault(); changePage(index.value); };
  function sync() {
    const changed = version && loadedVersion && version !== loadedVersion;
    dock.update({ text: quote, sourceLabel: `第 ${currentPage} 页`, busy: pending, disabled: !version || !loadedVersion || changed || Boolean(selectionIssue),
      hint: changed ? '原文件已变化，草稿保留；请重新选择或核对原句。' : selectionIssue });
  }
  showPage();
  const viewer = mountPdfViewer(frame, { url: pdfResourceUrl(moduleId, res.id, entry, 0), page: currentPage, signal: local.signal, state, toolbar: bar,
    onPage: (number, total) => {
      if (number !== currentPage) { remember(); currentPage = number; showPage(); }
      index.max = String(total); next.disabled = currentPage >= total; prev.disabled = currentPage <= 1;
      frame.dataset.page = String(currentPage);
    },
    onSelection: (text, number, issue) => {
      if (issue) { selectionIssue = '跨页选区请分段摘录，避免来源页码错位。'; sync(); return; }
      if (text && number === currentPage) { quote = text; version = loadedVersion; selectionIssue = ''; remember(); sync(); }
    },
    onError: () => {
      if (frame.querySelector('[data-pdf-native]')) return;
      const native = button('改用系统阅读器', () => {
        viewer.destroy(); const fallback = el('iframe', 'pdf-frame'); fallback.title = targetName;
        fallback.src = pdfResourceUrl(moduleId, res.id, entry, currentPage); frame.replaceChildren(fallback);
        dock.status.textContent = '系统阅读器不回传页码，请按上方页码手动摘录。'; tray.hidden = false;
      }, 'ghost-btn'); native.dataset.pdfNative = 'true'; frame.prepend(native);
    },
  });
  if (pin) bar.append(pin);
  async function readVersion() {
    try {
      const resp = await fetch(pdfResourceUrl(moduleId, res.id, entry, 0), { headers: { Range: 'bytes=0-0' }, signal: local.signal });
      const etag = resp.headers.get('etag'); void resp.body?.cancel().catch(() => {});
      if (!currentDocument()) return;
      if (!resp.ok || !etag) throw Error('无法读取 PDF 版本');
      loadedVersion = etag.replaceAll('"', ''); version = state.pages?.[currentPage]?.sourceVersion || loadedVersion; sync();
    } catch {
      if (!currentDocument()) return;
      tray.hidden = false; dock.status.replaceChildren(el('span', 'studio-sub', '暂不能保存摘录'), button('重试', readVersion, 'ghost-btn'));
    }
  }
  async function submit(asking) {
    if (!version || pending || !quote.trim() || version !== loadedVersion || selectionIssue) return;
    const selected = quote.trim(), own = judgment;
    const anchor = { kind: 'pdf', resourceId: res.id, entry, sourceVersion: version, page: currentPage };
    pending = true; sync();
    try {
      if (asking) {
        const closeRevision = await getCloseRevision?.(moduleId);
        const p = await previewExcerpt(moduleId, { closeRevision, anchor, quote: selected });
        if (currentDocument()) onSendExcerpt?.({ token: p.excerptToken, label: p.sourceLabel || targetName, quote: p.quote || selected, moduleId, anchor });
      } else {
        const cur = await listNotes(moduleId, local.signal);
        const result = await createNote(moduleId, { expectedVersion: cur.version, id: uid(), anchor, quote: selected, judgment: own });
        if (!currentDocument()) return;
        if (anchor.page === currentPage && selected === quote.trim() && own === judgment) { quote = ''; judgment = ''; remember(); }
        showToast?.('已摘录到「我的笔记」'); onNoteCreated?.({ ...result.item, sourceLabel: targetName });
      }
    } catch (error) { if (currentDocument()) showToast?.(error.message || '摘录未保存，草稿仍在'); }
    finally { pending = false; sync(); }
  }
  void readVersion();
  return () => { remember(); signal.removeEventListener('abort', cleanup); cleanup(); };
}
