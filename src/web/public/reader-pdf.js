import { uid } from './api.js';
import { createNote, listNotes, pdfResourceUrl, previewExcerpt } from './api-v1.js';
import { button, el } from './detail-ui.js';

const pageNumber = value => Math.max(1, Math.trunc(Number(value)) || 1);

export function renderPdfDoc(root, {
  moduleId, res, entry, targetName, page, signal, isCurrent,
  getCloseRevision, onSendExcerpt, onPinSource, onNoteCreated, showToast,
}) {
  let currentPage = pageNumber(page);
  let version = null;
  let pending = false;
  const bar = el('div', 'reader-doc-bar');
  const path = el('span', 'reader-doc-path', targetName); path.title = targetName;
  const index = el('input', 'text-field reader-pdf-page');
  index.type = 'number'; index.min = '1'; index.value = String(currentPage);
  index.setAttribute('aria-label', 'PDF 页码');
  const jump = el('form', 'reader-pdf-jump');
  const go = el('button', 'ghost-btn', '跳页'); go.type = 'submit';
  jump.append(index, go);
  const pin = button('钉到右栏对照', () => {
    onPinSource?.({ moduleId, resourceId: res.id, label: targetName, kind: 'pdf', entry, page: currentPage });
  }, 'ghost-btn');
  bar.append(path, jump, pin);

  const frame = el('iframe', 'pdf-frame reader-pdf-frame');
  frame.title = targetName;
  const tray = el('div', 'excerpt-tray reader-pdf-tray');
  const quote = el('input', 'text-field'); quote.setAttribute('aria-label', '摘录原文');
  const judgment = el('input', 'text-field');
  judgment.setAttribute('aria-label', '我的判断'); judgment.placeholder = '我的判断';
  const row = el('div', 'excerpt-tray-row');
  const ask = button('用这段问', () => submit(true), 'btn btn-brass is-sm');
  const save = button('摘到笔记', () => submit(false), 'btn btn-ghost is-sm');
  const status = el('div', 'reader-pdf-status'); status.setAttribute('role', 'status');
  row.append(quote, judgment, ask, save);
  tray.append(row, status);
  root.replaceChildren(bar, frame, tray);

  function showPage() {
    index.value = String(currentPage);
    frame.src = pdfResourceUrl(moduleId, res.id, entry, currentPage);
    quote.placeholder = `第 ${currentPage} 页原句`;
  }
  jump.onsubmit = e => {
    e.preventDefault();
    const target = pageNumber(index.value);
    if (target === currentPage) return;
    currentPage = target;
    quote.value = '';
    showPage(); sync();
  };
  function sync() {
    ask.disabled = save.disabled = !version || pending || !quote.value.trim();
  }
  quote.oninput = sync;
  showPage(); sync();

  async function readVersion() {
    status.replaceChildren();
    try {
      const resp = await fetch(pdfResourceUrl(moduleId, res.id, entry, 0), { headers: { Range: 'bytes=0-0' }, signal });
      const etag = resp.headers.get('etag');
      void resp.body?.cancel().catch(() => {});
      if (!isCurrent()) return;
      if (!resp.ok || !etag) throw Error('无法读取 PDF 版本');
      version = etag.replaceAll('"', '');
      sync();
    } catch {
      if (!isCurrent()) return;
      status.append(el('span', 'studio-sub', '暂不能保存摘录'), button('重试', readVersion, 'ghost-btn'));
    }
  }

  async function submit(asking) {
    if (!version || pending || !quote.value.trim()) return;
    const selected = quote.value.trim(), own = judgment.value.trim();
    const anchor = { kind: 'pdf', resourceId: res.id, entry, sourceVersion: version, page: currentPage };
    pending = true; sync();
    try {
      if (asking) {
        const closeRevision = await getCloseRevision?.(moduleId);
        const p = await previewExcerpt(moduleId, { closeRevision, anchor, quote: selected });
        if (isCurrent()) onSendExcerpt?.({ token: p.excerptToken, label: p.sourceLabel || `${targetName} p.${anchor.page}`, quote: p.quote || selected, moduleId });
      } else {
        const cur = await listNotes(moduleId, signal);
        await createNote(moduleId, { expectedVersion: cur.version, id: uid(), anchor, quote: selected, judgment: own });
        if (!isCurrent()) return;
        if (anchor.page === currentPage && selected === quote.value.trim() && own === judgment.value.trim()) {
          quote.value = ''; judgment.value = '';
        }
        showToast?.('已摘录到「我的笔记」'); onNoteCreated?.();
      }
    } catch (e) {
      if (isCurrent()) showToast?.(e.message || '未能保存摘录');
    } finally { pending = false; sync(); }
  }
  void readVersion();
}
