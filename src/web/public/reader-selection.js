import { button, el } from './detail-ui.js';

// Selection belongs to the document; writing and discussion belong to their full workspaces.
export function createReaderSelection(root, { onAsk, onNote, onEdit, editable = false }) {
  root.classList.add('reader-selection-dock');
  const row = el('div', 'reader-selection-row');
  const label = el('span', 'reader-selection-anchor');
  const preview = el('span', 'reader-selection-preview');
  const ask = button('讨论这段', onAsk, 'btn btn-brass is-sm'); ask.dataset.readerAction = 'ask-excerpt';
  const note = button('写笔记', onNote, 'btn btn-ghost is-sm'); note.dataset.readerAction = 'save-note';
  const details = el('details', 'reader-selection-edit');
  const quote = el('textarea', 'text-field reader-pdf-quote'); quote.rows = 3; quote.setAttribute('aria-label', '摘录原文'); quote.readOnly = !editable;
  quote.oninput = () => onEdit?.(quote.value);
  details.append(el('summary', '', editable ? '编辑摘录' : '查看摘录'), quote);
  const status = el('div', 'reader-pdf-status'); status.setAttribute('role', 'status');
  row.append(label, preview, ask, note); root.replaceChildren(row, details, status); root.hidden = true;
  return {
    quote, status, ask, note,
    open() { root.hidden = false; details.open = true; quote.focus(); },
    update({ text = '', sourceLabel = '', busy = false, disabled = false, hint = '' }) {
      if (quote.value !== text) quote.value = text;
      label.textContent = sourceLabel; preview.textContent = text; preview.title = text;
      ask.disabled = note.disabled = busy || disabled || !text.trim();
      status.textContent = hint;
      root.hidden = !text && !details.open && !hint;
      if (busy) root.setAttribute('aria-busy', 'true'); else root.removeAttribute('aria-busy');
    },
  };
}
