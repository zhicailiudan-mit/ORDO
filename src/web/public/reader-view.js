import {
  addResource, deleteResource, listEntries, listResources,
} from './api-v1.js';
import { button, confirmLocalAction, el, studioMenu } from './detail-ui.js';
import { renderPdfDoc } from './reader-pdf.js';
import { renderTextDocument } from './reader-text.js';

function isPdfPath(p) { return /\.pdf$/i.test(String(p || '')); }

export function renderReaderStudio(root, {
  moduleId, canManage = true, getCloseRevision, initialTarget = null, readingState = {}, onSendExcerpt, onPinSource, onNoteCreated, showToast,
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
  let highlightLines = null;
  let cleanupDocument = () => {};
  const documents = readingState.documents ??= {};
  initialTarget ??= readingState.target;

  root.textContent = '';
  const shell = el('div', 'reader-shell');
  const topBar = el('div', 'reader-top');
  const split = el('div', 'reader-split');
  const treeEl = el('aside', 'reader-tree');
  const mainEl = el('div', 'reader-main');
  split.append(treeEl, mainEl);
  shell.append(topBar, split);
  root.append(shell);

  function destroyViewer() { cleanupDocument(); cleanupDocument = () => {}; }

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
        highlightLines = target.highlightLines || (target.startLine && !target.mode ? [target.startLine, target.endLine || target.startLine] : null);
        await openResource(activeRes, {
          entry: target.entry, startLine: target.mode ? target.startLine : highlightLines ? Math.max(1, highlightLines[0] - 60) : 1, page: target.page,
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

  async function openResource(res, { entry = '', startLine, page } = {}) {
    const request = ++fileRequest;
    ++directoryRequest;
    activeEntry = ''; entries = [];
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

  async function loadFile(res, entry = '', { startLine, page } = {}) {
    const request = ++fileRequest;
    const isCurrent = () => !ctl.signal.aborted && request === fileRequest;
    activeEntry = entry;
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
    const key = res.id + ':' + entry;
    const state = documents[key] ??= {};
    const showPdf = () => { cleanupDocument=renderPdfDoc(mainEl, {
      moduleId, res, entry, targetName, page: page ?? state.page ?? 1, signal: ctl.signal, isCurrent,
      getCloseRevision, onSendExcerpt, onPinSource, onNoteCreated, showToast,
      state, onState: position => { readingState.target = {resourceId:res.id,entry,...position}; },
    });return cleanupDocument;};
    if (isPdf) return showPdf();
    cleanupDocument = renderTextDocument(mainEl, {
      moduleId, resourceId:res.id, entry, filename:targetName, startLine: startLine ?? state.startLine ?? 1, highlightLines, state,
      getCloseRevision, onSendExcerpt, onPinSource, onNoteCreated, showToast, onPdf:showPdf,
      onState:position=>{readingState.target={resourceId:res.id,entry,...position};},
    });
  }

  void refreshResources();
  return () => { ctl.abort(); destroyViewer(); root.replaceChildren(); };
}
