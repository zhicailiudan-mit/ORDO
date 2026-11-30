import { uid } from './api.js';
import { createNote, listNotes, loadCodeMirror, previewExcerpt, readTextPage } from './api-v1.js';
import { button, el } from './detail-ui.js';
import { renderMarkdown } from './markdown.js';

// One document reader is shared by the main stage and the adjacent source pane.
export function renderTextDocument(root, {
  moduleId, resourceId, entry = '', filename, startLine = 1, highlightLines, compact = false,
  state = {}, onPinSource, onState, onPdf, getCloseRevision, onSendExcerpt, onNoteCreated, showToast,
}) {
  const ctl = new AbortController();
  let viewer, source, request = 0, selection = null, drawing = 0;
  let mode = state.mode || (/\.(md|markdown)$/iu.test(filename) && !highlightLines ? 'reading' : 'source');
  let noteOpen = Boolean(state.judgment), judgment = state.judgment || '';
  const markdown = /\.(md|markdown)$/iu.test(filename);
  root.classList.add('text-document');
  const bar = el('div', 'reader-doc-bar');
  const canvas = el('div', 'reader-canvas');
  const tray = el('div', 'excerpt-tray');
  root.replaceChildren(bar, canvas, tray);

  function remember() {
    if(!source)return;
    const position = { startLine: source?.startLine || startLine, scrollTop: viewer?.view.scrollDOM.scrollTop || canvas.scrollTop,
      mode, judgment, highlightLines, selection: selection && { ...selection }, version: source?.version };
    Object.assign(state, position);
    onState?.(position);
  }
  function destroy() { viewer?.destroy(); viewer = null; }
  async function load(line, target = null) {
    remember(); highlightLines = target;
    if(source && line!==source.startLine)state.scrollTop=0;
    const seq = ++request;
    destroy(); canvas.replaceChildren(el('p', 'studio-pad', '读取文件…'));
    for (const input of bar.querySelectorAll('button,input')) input.disabled = true;
    try {
      const result = await readTextPage(moduleId, resourceId, { entry, startLine: Math.max(1, line), limit: 240 }, ctl.signal);
      if (ctl.signal.aborted || seq !== request) return;
      source = result;
      selection = state.version === result.version && state.startLine === result.startLine ? state.selection : null;
      drawBar(); void drawContent(); drawTray(); remember();
    } catch (error) {
      if (ctl.signal.aborted || seq !== request) return;
      if (error.status === 415 && onPdf) { onPdf(); return; }
      canvas.replaceChildren(el('p', 'panel-error', error.message), button('重新读取', () => load(line, target), 'btn btn-ghost'));
    }
  }
  function drawBar() {
    bar.replaceChildren();
    if (!compact) { const path = el('span', 'reader-doc-path', filename); path.title = filename; bar.append(path); }
    const prev = button('上一页', () => { state.scrollTop = 0; void load(Math.max(1, source.startLine - 240)); }, 'ghost-btn');
    prev.disabled = source.startLine === 1;
    const next = button('下一页', () => { state.scrollTop = 0; void load(source.nextLine); }, 'ghost-btn');
    next.disabled = !source.nextLine;
    const jump = el('form', 'reader-line-jump');
    const line = el('input', 'text-field'); line.type = 'number'; line.min = '1'; line.max = String(source.totalLines); line.value = String(highlightLines?.[0] || source.startLine);
    line.setAttribute('aria-label', '跳到行');
    const go = el('button', 'ghost-btn', '/ ' + source.totalLines + ' 行'); go.type = 'submit';
    jump.append(line, go); jump.onsubmit = e => {
      e.preventDefault(); const target = Math.min(source.totalLines, Math.max(1, Math.trunc(Number(line.value)) || 1));
      state.scrollTop = 0; mode = 'source'; void load(Math.max(1, target - 60), [target, target]);
    };
    bar.append(prev, next, jump);
    if (markdown) for (const [key, label] of [['reading', '阅读'], ['source', '源文']]) {
      const toggle = button(label, () => { remember(); mode = key; state.scrollTop = 0; drawBar(); void drawContent(); }, 'ghost-btn');
      toggle.dataset.readerMode = key; toggle.setAttribute('aria-pressed', String(mode === key)); bar.append(toggle);
    }
    if (onPinSource) {
      const pin = button('钉到右栏对照', () => onPinSource({ moduleId, resourceId, entry, filename, label: filename, kind: 'text', startLine: source.startLine,
        doc: source.lines.join('\n'), highlightLines: range() ? [range().startLine, range().endLine] : highlightLines }), 'ghost-btn');
      pin.dataset.readerAction = 'pin-source'; bar.append(pin);
    }
  }
  async function drawContent() {
    const seq = ++drawing;
    destroy(); canvas.replaceChildren(); canvas.classList.toggle('is-markdown', mode === 'reading');
    if (mode === 'reading') {
      const article = el('article', 'md reader-markdown'); article.append(renderMarkdown(source.lines.join('\n')));
      canvas.append(article);
      // A rendered selection is usable only if its bytes identify one exact source span.
      article.addEventListener('mouseup', captureMarkdown);
      article.addEventListener('keyup', captureMarkdown);
      canvas.scrollTop = state.scrollTop || 0;
      canvas.onscroll = remember;
      return;
    }
    const host = el('div', compact ? 'cm-inspector-viewer' : 'cm-viewer-host');
    host.dataset[compact ? 'pinnedViewer' : 'readerViewer'] = 'cm6'; canvas.append(host);
    try {
      const { createCodeViewer } = await loadCodeMirror();
      if (ctl.signal.aborted || seq !== drawing || !host.isConnected) return;
      viewer = createCodeViewer(host, { doc: source.lines.join('\n'), filename, startLine: source.startLine, highlightLines,
        dark: document.documentElement.dataset.theme !== 'light', onSelection: sel => {
          selection = sel.text ? sel : null; syncSelection(); remember();
        } });
      if (!highlightLines && state.scrollTop) requestAnimationFrame(() => { if (viewer) viewer.view.scrollDOM.scrollTop = state.scrollTop; });
      viewer.view.scrollDOM.addEventListener('scroll', remember, { signal: ctl.signal });
    } catch (error) { if (!ctl.signal.aborted) canvas.append(el('p', 'panel-error', error.message || '阅读器未加载')); }
  }
  function captureMarkdown() {
    const selected = window.getSelection();
    if (!selected || !canvas.contains(selected.anchorNode) || !canvas.contains(selected.focusNode)) return;
    const text = selected.toString().trim(), doc = source.lines.join('\n'), offset = doc.indexOf(text);
    selection = null;
    if (text && offset >= 0 && doc.indexOf(text, offset + 1) < 0) selection = { text,
      fromLine: source.startLine + doc.slice(0, offset).split('\n').length - 1,
      toLine: source.startLine + doc.slice(0, offset + text.length).split('\n').length - 1 };
    syncSelection(text ? '此选区含格式或重复文字，切到「源文」可准确摘录' : undefined); remember();
  }
  function range() {
    if (selection?.text) return { startLine: selection.fromLine, endLine: selection.toLine, quote: selection.text.trim() };
    if (!highlightLines || !source) return null;
    const a = Math.max(source.startLine, highlightLines[0]);
    const b = Math.min(source.startLine + source.lines.length - 1, highlightLines[1]);
    const quote = source.lines.slice(a - source.startLine, b - source.startLine + 1).join('\n').trim();
    return quote ? { startLine: a, endLine: b, quote } : null;
  }
  let status, ask, note;
  function syncSelection(hint) {
    const selected = range();
    if (!status) return;
    status.textContent = selected ? `第 ${selected.startLine}${selected.startLine !== selected.endLine ? '–' + selected.endLine : ''} 行` : hint || '选择文字摘录 · Ctrl F 搜索当前页';
    ask.disabled = note.disabled = !selected;
  }
  function drawTray() {
    tray.replaceChildren();
    const row = el('div', 'excerpt-tray-row');
    status = el('span', 'studio-sub reader-selection'); status.setAttribute('role', 'status');
    ask = button('用这段问', () => submit(true), 'btn btn-brass is-sm'); ask.dataset.readerAction = 'ask-excerpt';
    note = button('摘到笔记', () => { noteOpen = !noteOpen; panel.hidden = !noteOpen; if (noteOpen) input.focus(); }, 'btn btn-ghost is-sm'); note.dataset.readerAction = 'open-note-tray';
    const panel = el('div', 'pair-form'); panel.hidden = !noteOpen;
    const input = el('textarea', 'text-field reader-judgment'); input.rows = 2; input.value = judgment;
    input.placeholder = '我的判断、反例或质疑'; input.setAttribute('aria-label', '我的判断'); input.dataset.readerInput = 'note-judgment';
    input.oninput = () => { judgment = input.value; remember(); };
    const save = button('保存摘录笔记', () => submit(false, input, panel), 'btn btn-brass is-sm'); save.dataset.readerAction = 'save-note';
    panel.append(input, save); row.append(status, ask, note); tray.append(row, panel); syncSelection();
  }
  async function submit(asking, input, panel) {
    const selected = range(); if (!selected) return;
    const version = source.version, own = judgment;
    const anchor = { kind: 'text', resourceId, entry, sourceVersion: version, startLine: selected.startLine, endLine: selected.endLine };
    for (const b of tray.querySelectorAll('button')) b.disabled = true;
    try {
      if (asking) {
        const closeRevision = await getCloseRevision?.(moduleId);
        const preview = await previewExcerpt(moduleId, { closeRevision, anchor, quote: selected.quote });
        if (!ctl.signal.aborted) onSendExcerpt?.({ moduleId, token: preview.excerptToken, quote: preview.quote, label: preview.sourceLabel });
      } else {
        const notes = await listNotes(moduleId, ctl.signal);
        await createNote(moduleId, { id: uid(), expectedVersion: notes.version, anchor, quote: selected.quote, judgment: own.trim() });
        if (own === judgment) { judgment = ''; state.judgment = ''; if (input) input.value = ''; noteOpen = false; if (panel) panel.hidden = true; }
        showToast?.('已摘录到「我的笔记」'); onNoteCreated?.();
      }
    } catch (error) { if (!ctl.signal.aborted) showToast?.(error.message || '摘录未保存，草稿仍保留'); }
    finally { for (const b of tray.querySelectorAll('button')) b.disabled = false; syncSelection(); remember(); }
  }
  window.addEventListener('ordo:theme', () => viewer?.setTheme(document.documentElement.dataset.theme!=='light'), { signal: ctl.signal });
  void load(startLine, highlightLines);
  return () => { remember(); ctl.abort(); drawing++; destroy(); root.classList.remove('text-document'); };
}
