import { uid } from './api.js';
import {
  addResource, createNote, deleteResource, listEntries, listNotes, listResources,
  loadCodeMirror, previewExcerpt, readTextPage,
} from './api-v1.js';
import { button, confirmLocalAction, el, studioMenu } from './detail-ui.js';
import { renderPdfDoc } from './reader-pdf.js';

function isPdfPath(p) { return /\.pdf$/i.test(String(p || '')); }
function isDarkTheme() { return document.documentElement.dataset.theme !== 'light'; }

export function renderReaderStudio(root, {
  moduleId, canManage = true, getCloseRevision, initialTarget = null, onSendExcerpt, onPinSource, onNoteCreated, showToast,
}) {
  const ctl = new AbortController();
  let resources = [];
  let manifestVersion = null;
  let activeRes = null;
  let currentDir = '';
  let entries = [];
  let nextCursor = null;
  let activeEntry = '';
  let directoryRequest = 0;
  let fileRequest = 0;
  let textPage = null; // { lines: string[], startLine, totalLines, version, nextLine }
  let highlightLines = null; // [from, to] | null
  let selection = { text: '', fromLine: null, toLine: null };
  let viewerHandle = null;
  let retheme = null;
  let noteTrayOpen = false;
  let trayStatusEl = null;
  let askBtnRef = null;
  let noteBtnRef = null;

  root.textContent = '';
  const shell = el('div', 'reader-shell');
  const topBar = el('div', 'reader-top');
  const split = el('div', 'reader-split');
  const treeEl = el('aside', 'reader-tree');
  const mainEl = el('div', 'reader-main');
  split.append(treeEl, mainEl);
  shell.append(topBar, split);
  root.append(shell);

  function destroyViewer() {
    viewerHandle?.destroy();
    viewerHandle = null;
  }

  function activeSelectionRange() {
    if (selection.text && selection.fromLine != null) {
      return { startLine: selection.fromLine, endLine: selection.toLine ?? selection.fromLine, quote: selection.text.trim() };
    }
    if (Array.isArray(highlightLines) && textPage?.lines?.length) {
      const a = Math.max(highlightLines[0], textPage.startLine);
      const b = Math.min(highlightLines[1], textPage.startLine + textPage.lines.length - 1, textPage.totalLines);
      const picked = [];
      textPage.lines.forEach((txt, idx) => {
        const ln = textPage.startLine + idx;
        if (ln >= a && ln <= b) picked.push(txt);
      });
      const quote = picked.join('\n').trim();
      if (quote) return { startLine: a, endLine: b, quote };
    }
    return null;
  }

  function syncTrayControls() {
    const r = activeSelectionRange();
    if (trayStatusEl) {
      trayStatusEl.textContent = r
        ? `已选第 ${r.startLine}${r.endLine !== r.startLine ? '–' + r.endLine : ''} 行`
        : '选择正文中的文字';
    }
    if (askBtnRef) askBtnRef.disabled = !r;
    if (noteBtnRef) noteBtnRef.disabled = !r;
  }

  async function refreshResources(selectId = null) {
    topBar.textContent = '正在读取本地资料…';
    try {
      const data = await listResources(moduleId, ctl.signal);
      resources = Array.isArray(data.items) ? data.items : [];
      manifestVersion = data.version ?? null;
      const targetId = selectId || initialTarget?.resourceId || activeRes?.id || resources[0]?.id || null;
      activeRes = resources.find(r => r.id === targetId) || resources[0] || null;
      renderTop();
      if (activeRes) {
        const target = initialTarget?.resourceId === activeRes.id ? initialTarget : {};
        initialTarget = null;
        highlightLines = target.startLine ? [target.startLine, target.endLine || target.startLine] : null;
        await openResource(activeRes, {
          entry: target.entry, startLine: highlightLines ? Math.max(1, highlightLines[0] - 60) : 1, page: target.page,
        });
      } else {
        renderEmpty();
      }
    } catch (e) {
      if (e.name === 'AbortError') return;
      topBar.textContent = '';
      destroyViewer();
      const retry = el('div', 'studio-pad');
      retry.append(el('p', 'panel-error', e.message || '读取资料失败'), button('重试', () => refreshResources(), 'ghost-btn'));
      mainEl.replaceChildren(retry);
    }
  }

  function renderEmpty() {
    destroyViewer();
    split.classList.add('is-single');
    treeEl.hidden = true;
    mainEl.textContent = '';
    const pad = el('div', 'studio-pad reader-empty');
    pad.append(el('h2', '', '还没有绑定本地资料'));
    if (canManage) {
      const bar = el('div', 'studio-bar');
      if (window.ordoDesktop?.pickResource) {
        const bf = el('button', 'btn btn-brass', '＋ 绑定文件 / PDF'); bf.type = 'button';
        bf.onclick = () => void bindViaNative('file');
        const bd = el('button', 'btn btn-ghost', '＋ 绑定文件夹'); bd.type = 'button';
        bd.onclick = () => void bindViaNative('directory');
        bar.append(bf, bd);
      } else {
        bar.append(el('p', 'studio-sub', '在桌面应用中绑定资料'));
      }
      pad.append(bar);
    }
    mainEl.append(pad);
  }

  async function bindViaNative(kind, rebindId = null) {
    if (!window.ordoDesktop?.pickResource) return;
    try {
      const picked = await window.ordoDesktop.pickResource({ moduleId, kind });
      if (!picked?.pickToken) return;
      const res = await addResource(moduleId, {
        expectedVersion: manifestVersion,
        pickToken: picked.pickToken,
        label: picked.displayName || '本地资料',
        ...(rebindId ? { rebindId } : {}),
      });
      showToast?.(`已绑定资料「${picked.displayName || '本地资料'}」`);
      const newest = (res.items || []).at(-1);
      await refreshResources(rebindId || newest?.id);
    } catch (e) { showToast?.(e.message || '绑定资料失败'); }
  }

  function renderTop() {
    topBar.replaceChildren();
    if (!activeRes) return;
    const label = el('label', 'reader-resource');
    const select = el('select', 'field-select reader-resource-select');
    for (const r of resources) {
      const opt = el('option', '', (r.label || r.id) + (r.bound === false ? ' · 路径失效' : ''));
      opt.value = r.id; select.append(opt);
    }
    select.value = activeRes.id;
    select.onchange = () => {
      const resource = resources.find(r => r.id === select.value);
      if (!resource) return;
      activeRes = resource; highlightLines = null;
      renderTop(); topBar.querySelector('select')?.focus();
      void openResource(resource);
    };
    label.append(el('span', 'studio-sub', '资料'), select);
    topBar.append(label);
    if (!canManage) return;
    const target = activeRes, expectedVersion = manifestVersion;
    const options = el('div', 'studio-menu-items');
    const manage = studioMenu('管理资料', options, 'reader-manage');
    const addAction = (text, run, cls) => options.append(button(text, () => {
      manage.querySelector('summary').focus(); manage.open = false; return run();
    }, cls));
    if (window.ordoDesktop?.pickResource) {
      addAction('绑定文件…', () => bindViaNative('file'));
      addAction('绑定文件夹…', () => bindViaNative('directory'));
      if (target.bound === false) addAction('重新绑定…', () => bindViaNative(target.kind, target.id));
    }
    addAction('解绑当前资料…', () => {
      confirmLocalAction(shell, {
        title: `解绑「${target.label || target.id}」？`, description: '保留原文件与已有笔记。',
        label: '解绑资料', run: async () => {
          await deleteResource(moduleId, target.id, { expectedVersion });
          if (ctl.signal.aborted) return;
          showToast?.('资料已解绑'); activeRes = null;
          await refreshResources();
        },
      });
    }, 'is-danger');
    topBar.append(manage);
  }

  async function openResource(res, { entry = '', startLine = 1, page = 1 } = {}) {
    const request = ++fileRequest;
    ++directoryRequest;
    activeEntry = ''; entries = []; textPage = null; retheme = null;
    destroyViewer();
    if (res.bound === false) {
      split.classList.add('is-single'); treeEl.hidden = true;
      const missing = el('div', 'studio-pad reader-empty');
      missing.append(el('h2', '', '资料路径失效'));
      if (canManage && window.ordoDesktop?.pickResource) missing.append(button('重新绑定…', () => bindViaNative(res.kind, res.id), 'btn btn-brass'));
      mainEl.replaceChildren(missing);
      return;
    }
    if (res.kind === 'directory') {
      split.classList.remove('is-single'); treeEl.hidden = false;
      mainEl.replaceChildren(el('div', 'studio-pad reader-empty', '选择目录中的文件'));
      const dir = entry && entry.includes('/') ? entry.slice(0, entry.lastIndexOf('/')) : '';
      const loaded = await loadDirectory(res, dir, false);
      if (!loaded || request !== fileRequest) return;
      if (entry) await loadFile(res, entry, { startLine, page });
      else {
        const firstFile = entries.find(e => e.type !== 'directory' && e.type !== 'unsupported');
        if (firstFile) await loadFile(res, firstFile.entry);
      }
    } else {
      split.classList.add('is-single'); treeEl.hidden = true;
      await loadFile(res, entry || '', { startLine, page });
    }
  }

  async function loadDirectory(res, dir = '', append = false) {
    const request = ++directoryRequest;
    currentDir = dir;
    if (!append) { entries = []; nextCursor = null; treeEl.textContent = '读取目录…'; }
    try {
      const data = await listEntries(moduleId, res.id, dir, append ? nextCursor : null, ctl.signal);
      if (ctl.signal.aborted || request !== directoryRequest) return false;
      entries = append ? [...entries, ...(data.items || [])] : (data.items || []);
      nextCursor = data.nextCursor || null;
      renderTree(res);
      return true;
    } catch (e) {
      if (e.name !== 'AbortError' && request === directoryRequest) {
        treeEl.replaceChildren(el('span', 'studio-sub', e.message || '读取目录失败'),
          button('重试', () => loadDirectory(res, dir, append), 'tree-row'));
      }
      return false;
    }
  }

  function renderTree(res) {
    treeEl.replaceChildren(el('div', 'reader-tree-heading', currentDir || '目录'));
    if (currentDir) {
      const up = el('button', 'tree-row', '← 返回上一级'); up.type = 'button';
      const parent = currentDir.includes('/') ? currentDir.slice(0, currentDir.lastIndexOf('/')) : '';
      up.onclick = () => void loadDirectory(res, parent, false);
      treeEl.append(up);
    }
    for (const item of entries) {
      const isDir = item.type === 'directory';
      const b = el('button', item.entry === activeEntry ? 'tree-row is-active' : 'tree-row');
      b.type = 'button'; b.dataset.entry = item.entry;
      b.title = item.label;
      if (!isDir && item.entry === activeEntry) b.setAttribute('aria-current', 'true');
      if (item.type === 'unsupported') b.disabled = true;
      b.append(
        el('span', '', item.label),
        el('span', 'tree-type', isDir ? '›' : item.type === 'unsupported' ? '不支持' : item.type.toUpperCase()),
      );
      b.onclick = () => {
        if (isDir) void loadDirectory(res, item.entry, false);
        else {
          highlightLines = null;
          void loadFile(res, item.entry, { startLine: 1, page: 1 });
        }
      };
      treeEl.append(b);
    }
    if (nextCursor) {
      const more = el('button', 'tree-row', '加载更多…'); more.type = 'button';
      more.onclick = () => void loadDirectory(res, currentDir, true);
      treeEl.append(more);
    }
  }

  async function loadFile(res, entry = '', { startLine = 1, page = 1 } = {}) {
    const request = ++fileRequest;
    const isCurrent = () => !ctl.signal.aborted && request === fileRequest;
    activeEntry = entry;
    selection = { text: '', fromLine: null, toLine: null };
    textPage = null; retheme = null; noteTrayOpen = false;
    for (const row of treeEl.querySelectorAll('button[data-entry]')) {
      const active = row.dataset.entry === entry;
      row.classList.toggle('is-active', active);
      if (active) row.setAttribute('aria-current', 'true');
      else row.removeAttribute('aria-current');
    }
    const targetName = entry || res.label || res.id;
    const matchedEntry = entries.find(e => e.entry === entry);
    const isPdf = matchedEntry?.type === 'pdf' || isPdfPath(entry || res.label);
    destroyViewer();
    const showPdf = () => renderPdfDoc(mainEl, {
      moduleId, res, entry, targetName, page, signal: ctl.signal, isCurrent,
      getCloseRevision, onSendExcerpt, onPinSource, onNoteCreated, showToast,
    });
    if (isPdf) return showPdf();
    mainEl.replaceChildren(el('div', 'studio-pad', '正在读取文件…'));
    try {
      const data = await readTextPage(moduleId, res.id, { entry, startLine: Math.max(1, startLine), limit: 240 }, ctl.signal);
      if (!isCurrent()) return;
      textPage = data;
      renderTextDoc(res, entry, targetName);
    } catch (e) {
      if (!isCurrent() || e.name === 'AbortError') return;
      if (e.status === 415) return showPdf();
      const retry = el('div', 'studio-pad reader-empty');
      retry.append(el('p', 'panel-error', e.message || '读取文件失败'), button('重试', () => loadFile(res, entry, { startLine, page }), 'ghost-btn'));
      mainEl.replaceChildren(retry);
    }
  }

  function renderTextDoc(res, entry, targetName) {
    destroyViewer();
    mainEl.textContent = '';
    const source = textPage;

    const bar = el('div', 'reader-doc-bar');
    const path = el('span', 'reader-doc-path', targetName);
    path.title = targetName;
    bar.append(path);
    if (source.startLine > 1) {
      const prev = el('button', 'ghost-btn', '上一页'); prev.type = 'button';
      prev.onclick = () => { highlightLines = null; void loadFile(res, entry, { startLine: Math.max(1, source.startLine - 240) }); };
      bar.append(prev);
    }
    if (source.nextLine) {
      const next = el('button', 'ghost-btn', '下一页'); next.type = 'button';
      next.onclick = () => { highlightLines = null; void loadFile(res, entry, { startLine: source.nextLine }); };
      bar.append(next);
    }
    const pinBtn = el('button', 'ghost-btn', '钉到右栏对照'); pinBtn.type = 'button';
    pinBtn.dataset.readerAction = 'pin-source';
    pinBtn.onclick = () => {
      const r = activeSelectionRange();
      onPinSource?.({
        moduleId, resourceId: res.id, label: targetName, kind: 'text', entry,
        filename: entry || res.label || 'source.txt',
        doc: source.lines.join('\n'),
        startLine: source.startLine,
        highlightLines: r ? [r.startLine, r.endLine] : (highlightLines || undefined),
      });
    };
    bar.append(pinBtn);
    mainEl.append(bar);

    const canvas = el('div', 'reader-canvas');
    const cmHost = el('div', 'cm-viewer-host');
    cmHost.dataset.readerViewer = 'cm6';
    canvas.append(cmHost);
    mainEl.append(canvas);

    loadCodeMirror().then(({ createCodeViewer }) => {
      if (ctl.signal.aborted || !cmHost.isConnected) return;
      const mount = (restore = false) => {
        const old = restore && viewerHandle?.view;
        const state = old && { selection: old.state.selection, top: old.scrollDOM.scrollTop, left: old.scrollDOM.scrollLeft };
        destroyViewer();
        viewerHandle = createCodeViewer(cmHost, {
          doc: source.lines.join('\n'), filename: entry || res.label || '', startLine: source.startLine,
          highlightLines: highlightLines || undefined, dark: isDarkTheme(),
          onSelection: sel => {
            selection = { text: sel.text || '', fromLine: sel.fromLine, toLine: sel.toLine };
            syncTrayControls();
          },
        });
        if (state) {
          const view = viewerHandle.view;
          view.dispatch({ selection: state.selection });
          requestAnimationFrame(() => { view.scrollDOM.scrollTop = state.top; view.scrollDOM.scrollLeft = state.left; });
        }
      };
      mount();
      // Keep the running excerpt form and the reader position when only the palette changes.
      retheme = () => mount(true);
    }).catch(() => {
      if (cmHost.isConnected) cmHost.append(el('p', 'studio-pad panel-error', '无法打开阅读器'));
    });

    const tray = el('div', 'excerpt-tray');
    const row = el('div', 'excerpt-tray-row');
    trayStatusEl = el('span', 'studio-sub reader-selection');
    trayStatusEl.setAttribute('role', 'status');
    askBtnRef = el('button', 'btn btn-brass', '用这段问'); askBtnRef.type = 'button';
    askBtnRef.style.height = '30px'; askBtnRef.dataset.readerAction = 'ask-excerpt';
    askBtnRef.onclick = async () => {
      const r = activeSelectionRange();
      if (!r || !r.quote) return;
      askBtnRef.disabled = true;
      try {
        const rev = await getCloseRevision?.(moduleId);
        const anchor = { kind: 'text', resourceId: res.id, entry, sourceVersion: source.version, startLine: r.startLine, endLine: r.endLine };
        const p = await previewExcerpt(moduleId, { closeRevision: rev, anchor, quote: r.quote });
        if (!cmHost.isConnected) return;
        onSendExcerpt?.({ token: p.excerptToken, label: p.sourceLabel || `${targetName}:${r.startLine}-${r.endLine}`, quote: p.quote || r.quote, moduleId });
      } catch (e) { showToast?.(e.message || '生成摘录失败'); }
      finally { syncTrayControls(); }
    };
    noteBtnRef = el('button', 'btn btn-ghost', noteTrayOpen ? '收起笔记' : '摘到笔记'); noteBtnRef.type = 'button';
    noteBtnRef.style.height = '30px'; noteBtnRef.dataset.readerAction = 'open-note-tray';
    noteBtnRef.onclick = () => {
      noteTrayOpen = !noteTrayOpen;
      noteBtnRef.textContent = noteTrayOpen ? '收起笔记' : '摘到笔记';
      notePanel.hidden = !noteTrayOpen;
      if (noteTrayOpen) jIn.focus();
    };
    row.append(trayStatusEl, askBtnRef, noteBtnRef);
    tray.append(row);

    const notePanel = el('div', 'pair-form');
    notePanel.hidden = !noteTrayOpen;
    const jIn = el('input', 'text-field');
    jIn.placeholder = '我的判断、反例或质疑';
    jIn.setAttribute('aria-label', '我的判断');
    jIn.dataset.readerInput = 'note-judgment';
    const save = el('button', 'btn btn-brass', '保存摘录笔记'); save.type = 'button'; save.dataset.readerAction = 'save-note';
    save.onclick = async () => {
      const r = activeSelectionRange();
      if (!r || !r.quote) return;
      const judgment = jIn.value.trim();
      save.disabled = true;
      try {
        const curNotes = await listNotes(moduleId, ctl.signal);
        await createNote(moduleId, {
          expectedVersion: curNotes.version ?? null, id: uid(),
          anchor: { kind: 'text', resourceId: res.id, entry, sourceVersion: source.version, startLine: r.startLine, endLine: r.endLine },
          quote: r.quote, judgment,
        });
        if (cmHost.isConnected && judgment === jIn.value.trim()) {
          jIn.value = ''; noteTrayOpen = false; notePanel.hidden = true; noteBtnRef.textContent = '摘到笔记';
        }
        showToast?.('已摘录到「我的笔记」'); onNoteCreated?.();
      } catch (e) { showToast?.(e.message || '保存笔记失败'); }
      finally { save.disabled = false; }
    };
    notePanel.append(jIn, save);
    tray.append(notePanel);
    mainEl.append(tray);
    syncTrayControls();
  }

  window.addEventListener('ordo:theme', () => retheme?.(), { signal: ctl.signal });
  void refreshResources();
  return () => { ctl.abort(); destroyViewer(); root.replaceChildren(); };
}
