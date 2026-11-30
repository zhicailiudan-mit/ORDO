import { uid } from './api.js';
import {
  addResource, createNote, deleteResource, listEntries, listNotes, listResources,
  loadCodeMirror, pdfResourceUrl, previewExcerpt, readTextPage,
} from './api-v1.js';
import { isLocalDesktopOrigin } from './auth-ui.js';
import { el } from './detail-ui.js';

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
  let textPage = null; // { lines: string[], startLine, totalLines, version, nextLine }
  let highlightLines = null; // [from, to] | null
  let selection = { text: '', fromLine: null, toLine: null };
  let viewerHandle = null;
  let pdfPage = 1;
  let pdfVersion = '';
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
      const [a, b] = highlightLines;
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
        ? `已选第 ${r.startLine}${r.endLine !== r.startLine ? '–' + r.endLine : ''} 行 · 只看不写等于零推进`
        : '在正文中拖选段落（支持 Ctrl+F 页内搜索），即可摘录笔记或直接发问';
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
        const entry = initialTarget && activeRes.id === initialTarget.resourceId ? (initialTarget.entry || '') : '';
        const targetStart = initialTarget && activeRes.id === initialTarget.resourceId ? (initialTarget.startLine || 1) : 1;
        const page = initialTarget && activeRes.id === initialTarget.resourceId ? (initialTarget.page || 1) : 1;
        if (initialTarget && activeRes.id === initialTarget.resourceId && initialTarget.startLine) {
          highlightLines = [initialTarget.startLine, initialTarget.endLine || initialTarget.startLine];
          initialTarget = null;
        } else {
          highlightLines = null;
        }
        const fetchStart = highlightLines ? Math.max(1, highlightLines[0] - 60) : targetStart;
        await openResource(activeRes, { entry, startLine: fetchStart, page });
      } else {
        renderEmpty();
      }
    } catch (e) {
      if (e.name === 'AbortError') return;
      topBar.textContent = '';
      destroyViewer();
      mainEl.replaceChildren(el('div', 'studio-pad', e.message || '读取资料失败'));
    }
  }

  function renderEmpty() {
    destroyViewer();
    split.classList.add('is-single');
    treeEl.hidden = true;
    mainEl.textContent = '';
    const pad = el('div', 'studio-pad');
    pad.append(
      el('h2', '', '还没有绑定本地资料'),
      el('p', 'studio-sub', '绑定本机源码、PDF 或 Markdown 教材后，可在此零模型离线阅读、检索与摘录；只看不写等于零推进，随时把自己的判断落成笔记。'),
    );
    if (canManage) {
      const bar = el('div', 'studio-bar');
      if (window.ordoDesktop?.pickResource) {
        const bf = el('button', 'btn btn-brass', '＋ 绑定文件 / PDF'); bf.type = 'button';
        bf.onclick = () => void bindViaNative('file');
        const bd = el('button', 'btn btn-ghost', '＋ 绑定文件夹'); bd.type = 'button';
        bd.onclick = () => void bindViaNative('directory');
        bar.append(bf, bd);
      } else {
        bar.append(el('p', 'studio-sub', '在 ORDO 桌面客户端中点击即可打开系统文件选择器绑定本机文件或文件夹。'));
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
    topBar.textContent = '';
    for (const r of resources) {
      const isAct = activeRes?.id === r.id;
      const broken = r.bound === false;
      const pill = el('button', `res-pill${isAct ? ' is-active' : ''}${broken ? ' is-unbound' : ''}`);
      pill.type = 'button'; pill.dataset.resourceId = r.id;
      pill.textContent = `${r.label || r.id}${broken ? ' · 路径失效' : ''}`;
      pill.onclick = () => {
        activeRes = r; activeEntry = ''; currentDir = ''; highlightLines = null;
        selection = { text: '', fromLine: null, toLine: null }; noteTrayOpen = false;
        renderTop(); void openResource(r);
      };
      topBar.append(pill);
    }
    if (canManage) {
      if (window.ordoDesktop?.pickResource) {
        const bf = el('button', 'ghost-btn', '＋ 文件'); bf.type = 'button';
        bf.onclick = () => void bindViaNative('file');
        const bd = el('button', 'ghost-btn', '＋ 文件夹'); bd.type = 'button';
        bd.onclick = () => void bindViaNative('directory');
        topBar.append(bf, bd);
      }
      if (activeRes) {
        if (activeRes.bound === false && window.ordoDesktop?.pickResource) {
          const re = el('button', 'ghost-btn', '重新绑定'); re.type = 'button';
          re.onclick = () => void bindViaNative(activeRes.kind === 'directory' ? 'directory' : 'file', activeRes.id);
          topBar.append(re);
        }
        const rm = el('button', 'ghost-btn', '解绑当前'); rm.type = 'button';
        rm.style.marginLeft = 'auto';
        rm.onclick = async () => {
          try {
            await deleteResource(moduleId, activeRes.id, { expectedVersion: manifestVersion });
            showToast?.('已解绑该资料');
            activeRes = null;
            await refreshResources();
          } catch (e) { showToast?.(e.message || '解绑失败'); }
        };
        topBar.append(rm);
      }
    }
  }

  async function openResource(res, { entry = '', startLine = 1, page = 1 } = {}) {
    if (res.bound === false) {
      destroyViewer();
      split.classList.add('is-single'); treeEl.hidden = true;
      mainEl.replaceChildren(el('div', 'studio-pad', `资料「${res.label || res.id}」原路径已移动或解绑，请重新选择位置绑定。`));
      return;
    }
    if (res.kind === 'directory') {
      split.classList.remove('is-single'); treeEl.hidden = false;
      const dir = entry && entry.includes('/') ? entry.slice(0, entry.lastIndexOf('/')) : '';
      await loadDirectory(res, dir, false);
      if (entry) await loadFile(res, entry, { startLine, page });
      else {
        const firstFile = entries.find(e => e.type !== 'directory' && e.type !== 'unsupported');
        if (firstFile) await loadFile(res, firstFile.entry, { startLine: 1, page: 1 });
        else { destroyViewer(); mainEl.replaceChildren(el('div', 'studio-pad', '在左侧目录中选择要阅读的文件。')); }
      }
    } else {
      split.classList.add('is-single'); treeEl.hidden = true;
      await loadFile(res, entry || '', { startLine, page });
    }
  }

  async function loadDirectory(res, dir = '', append = false) {
    currentDir = dir;
    if (!append) { entries = []; nextCursor = null; treeEl.textContent = '读取目录…'; }
    try {
      const data = await listEntries(moduleId, res.id, dir, append ? nextCursor : null, ctl.signal);
      entries = append ? [...entries, ...(data.items || [])] : (data.items || []);
      nextCursor = data.nextCursor || null;
      renderTree(res);
    } catch (e) {
      if (e.name !== 'AbortError') treeEl.textContent = e.message || '读取目录失败';
    }
  }

  function renderTree(res) {
    treeEl.textContent = '';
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
      b.append(
        el('span', '', isDir ? `📁 ${item.label}` : item.label),
        el('span', 'tree-type', isDir ? '目录' : item.type),
      );
      b.onclick = () => {
        if (isDir) void loadDirectory(res, item.entry, false);
        else {
          highlightLines = null; selection = { text: '', fromLine: null, toLine: null }; noteTrayOpen = false;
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
    activeEntry = entry;
    if (res.kind === 'directory') renderTree(res);
    const targetName = entry || res.label || res.id;
    const matchedEntry = entries.find(e => e.entry === entry);
    const isPdf = matchedEntry?.type === 'pdf' || isPdfPath(entry || res.label);
    if (isPdf) {
      destroyViewer();
      textPage = null; pdfPage = Math.max(1, Number(page) || 1); pdfVersion = '';
      renderPdfDoc(res, entry, targetName);
      fetch(pdfResourceUrl(moduleId, res.id, entry, 0), { headers: { Range: 'bytes=0-0' }, signal: ctl.signal })
        .then(r => { const et = r.headers.get('etag'); if (et) pdfVersion = et.replaceAll('"', ''); })
        .catch(() => {});
      return;
    }
    destroyViewer();
    mainEl.replaceChildren(el('div', 'studio-pad', '正在读取文件…'));
    try {
      textPage = await readTextPage(moduleId, res.id, { entry, startLine: Math.max(1, startLine), limit: 240 }, ctl.signal);
      renderTextDoc(res, entry, targetName);
    } catch (e) {
      if (e.name === 'AbortError') return;
      if (e.status === 415) {
        textPage = null; pdfPage = Math.max(1, Number(page) || 1);
        renderPdfDoc(res, entry, targetName);
        return;
      }
      mainEl.replaceChildren(el('div', 'studio-pad', e.message || '读取文件失败'));
    }
  }

  function renderTextDoc(res, entry, targetName) {
    destroyViewer();
    mainEl.textContent = '';

    const bar = el('div', 'reader-doc-bar');
    bar.append(el('span', 'reader-doc-path', `${res.label || res.id}${entry ? ' / ' + entry : ''}`));
    if (textPage.startLine > 1) {
      const prev = el('button', 'ghost-btn', '上一页'); prev.type = 'button';
      prev.onclick = () => { highlightLines = null; void loadFile(res, entry, { startLine: Math.max(1, textPage.startLine - 240) }); };
      bar.append(prev);
    }
    if (textPage.nextLine) {
      const next = el('button', 'ghost-btn', '下一页'); next.type = 'button';
      next.onclick = () => { highlightLines = null; void loadFile(res, entry, { startLine: textPage.nextLine }); };
      bar.append(next);
    }
    const pinBtn = el('button', 'ghost-btn', '钉到右栏对照'); pinBtn.type = 'button';
    pinBtn.dataset.readerAction = 'pin-source';
    pinBtn.onclick = () => {
      const r = activeSelectionRange();
      onPinSource?.({
        moduleId, resourceId: res.id, label: targetName, kind: 'text', entry,
        filename: entry || res.label || 'source.txt',
        doc: (textPage.lines || []).join('\n'),
        startLine: textPage.startLine,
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
      destroyViewer();
      viewerHandle = createCodeViewer(cmHost, {
        doc: (textPage.lines || []).join('\n'),
        filename: entry || res.label || '',
        startLine: textPage.startLine,
        highlightLines: highlightLines || undefined,
        dark: isDarkTheme(),
        onSelection: sel => {
          selection = { text: sel.text || '', fromLine: sel.fromLine, toLine: sel.toLine };
          syncTrayControls();
        },
      });
    }).catch(() => {});

    const tray = el('div', 'excerpt-tray');
    const row = el('div', 'excerpt-tray-row');
    trayStatusEl = el('span', 'studio-sub', '');
    askBtnRef = el('button', 'btn btn-brass', '用这段问'); askBtnRef.type = 'button';
    askBtnRef.style.height = '30px'; askBtnRef.dataset.readerAction = 'ask-excerpt';
    askBtnRef.onclick = async () => {
      const r = activeSelectionRange();
      if (!r || !r.quote) return;
      askBtnRef.disabled = true;
      try {
        const rev = await getCloseRevision?.(moduleId);
        const anchor = { kind: 'text', resourceId: res.id, entry, sourceVersion: textPage.version, startLine: r.startLine, endLine: r.endLine };
        const p = await previewExcerpt(moduleId, { closeRevision: rev, anchor, quote: r.quote });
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
    jIn.placeholder = '只看不写等于零推进——写下你自己的判断、反例或质疑';
    jIn.dataset.readerInput = 'note-judgment';
    const save = el('button', 'btn btn-brass', '保存摘录笔记'); save.type = 'button'; save.dataset.readerAction = 'save-note';
    save.onclick = async () => {
      const r = activeSelectionRange();
      if (!r || !r.quote) return;
      save.disabled = true;
      try {
        const curNotes = await listNotes(moduleId, ctl.signal);
        await createNote(moduleId, {
          expectedVersion: curNotes.version ?? null, id: uid(),
          anchor: { kind: 'text', resourceId: res.id, entry, sourceVersion: textPage.version, startLine: r.startLine, endLine: r.endLine },
          quote: r.quote, judgment: jIn.value.trim(),
        });
        jIn.value = ''; noteTrayOpen = false; notePanel.hidden = true; noteBtnRef.textContent = '摘到笔记';
        showToast?.('已摘录到「我的笔记」'); onNoteCreated?.();
      } catch (e) { showToast?.(e.message || '保存笔记失败'); }
      finally { save.disabled = false; }
    };
    notePanel.append(jIn, save);
    tray.append(notePanel);
    mainEl.append(tray);
    syncTrayControls();
  }

  function renderPdfDoc(res, entry, targetName) {
    destroyViewer();
    mainEl.textContent = '';
    const bar = el('div', 'reader-doc-bar');
    bar.append(el('span', 'reader-doc-path', `${targetName} · PDF`));
    const pIn = el('input', 'text-field');
    pIn.type = 'number'; pIn.min = '1'; pIn.value = String(pdfPage); pIn.style.maxWidth = '78px'; pIn.style.height = '28px';
    const go = el('button', 'ghost-btn', '跳页'); go.type = 'button';
    go.onclick = () => { pdfPage = Math.max(1, Number(pIn.value) || 1); renderPdfDoc(res, entry, targetName); };
    const pin = el('button', 'ghost-btn', '钉到右栏对照'); pin.type = 'button';
    pin.onclick = () => onPinSource?.({ moduleId, resourceId: res.id, label: targetName, kind: 'pdf', entry, page: pdfPage });
    bar.append(el('span', '', '第'), pIn, el('span', '', '页'), go, pin);
    mainEl.append(bar);

    const frame = document.createElement('iframe');
    frame.className = 'pdf-frame';
    frame.title = targetName;
    frame.src = pdfResourceUrl(moduleId, res.id, entry, pdfPage);
    mainEl.append(frame);

    const tray = el('div', 'excerpt-tray');
    const qIn = el('input', 'text-field'); qIn.placeholder = `粘贴或记下第 ${pdfPage} 页摘录原文…`;
    const jIn = el('input', 'text-field'); jIn.placeholder = '只看不写等于零推进——写下你的判断或质疑';
    const row = el('div', 'excerpt-tray-row');
    const ask = el('button', 'btn btn-brass', '用这段问'); ask.type = 'button'; ask.style.height = '30px';
    ask.onclick = async () => {
      const quote = qIn.value.trim();
      if (!quote) { showToast?.('请先粘贴或输入摘录句'); return; }
      try {
        const rev = await getCloseRevision?.(moduleId);
        const anchor = { kind: 'pdf', resourceId: res.id, entry, sourceVersion: pdfVersion || 'pdf', page: pdfPage };
        const p = await previewExcerpt(moduleId, { closeRevision: rev, anchor, quote });
        onSendExcerpt?.({ token: p.excerptToken, label: p.sourceLabel || `${targetName} p.${pdfPage}`, quote: p.quote || quote, moduleId });
      } catch (e) { showToast?.(e.message || '生成摘录失败'); }
    };
    const save = el('button', 'btn btn-ghost', '摘到笔记'); save.type = 'button'; save.style.height = '30px';
    save.onclick = async () => {
      const quote = qIn.value.trim();
      if (!quote) { showToast?.('请先粘贴或输入摘录句'); return; }
      try {
        const cur = await listNotes(moduleId, ctl.signal);
        await createNote(moduleId, {
          expectedVersion: cur.version ?? null, id: uid(),
          anchor: { kind: 'pdf', resourceId: res.id, entry, sourceVersion: pdfVersion || 'pdf', page: pdfPage },
          quote, judgment: jIn.value.trim(),
        });
        qIn.value = ''; jIn.value = '';
        showToast?.('已摘录到「我的笔记」'); onNoteCreated?.();
      } catch (e) { showToast?.(e.message || '保存失败'); }
    };
    row.append(qIn, jIn, ask, save);
    tray.append(row);
    mainEl.append(tray);
  }

  window.addEventListener('ordo:theme', () => {
    if (activeRes && textPage && viewerHandle) renderTextDoc(activeRes, activeEntry, activeEntry || activeRes.label || activeRes.id);
  }, { signal: ctl.signal });

  void refreshResources();
  return () => { ctl.abort(); destroyViewer(); root.textContent = ''; };
}

export function renderPinnedSource(container, pin, { onClear, onJumpReader, onInsertDraft, onExternalOpen } = {}) {
  container.textContent = '';
  if (!pin) {
    container.append(el('p', 'basis-empty', '尚未固定对照资料。点击回答中的源码/页码引用，或在「阅读」页点击「钉到右栏对照」，即可在此并排核对原文与高亮目标行。'));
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
    frame.className = 'pdf-frame';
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
        dark: isDarkTheme(),
      });
    }).catch(() => {});
  };
  mountViewer();
  window.addEventListener('ordo:theme', mountViewer, { signal: ctl.signal });
  return () => { ctl.abort(); viewer?.destroy(); viewer = null; };
}
