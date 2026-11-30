import { getAsset, listAssets, loadCodeMirror, putAsset } from './api-v1.js';
import { el } from './detail-ui.js';
import { renderMemoryLens } from './memory-lens.js';

const isDark = () => document.documentElement.dataset.theme !== 'light';

export function renderMemoryEditor(root, { moduleId, onSaved, onReview, showToast, drafts = new Map() }) {
  const ctl = new AbortController();
  let layer = 'lens';
  let layerRun, cleanupLens = () => {};
  let topics = [];
  let activeTopic = '';
  let asset = null; // { exists, version, content, projection }
  let draftText = '';
  let stateDraft = { title: '', summary: '', nextAction: '' };
  let staleLatest = null; // { exists, version, content, projection }
  let dirty = false;
  let editorHandle = null;
  let mergeHandle = null;

  root.textContent = '';
  const wrap = el('div', 'field-stack');
  const tabsEl = el('div', 'sub-pills');
  const bodyEl = el('div', 'field-stack');
  wrap.append(tabsEl, bodyEl);
  root.append(wrap);

  function destroyEditors() {
    editorHandle?.destroy(); editorHandle = null;
    mergeHandle?.destroy(); mergeHandle = null;
  }

  function mountMerge(parent, before, after, filename, defaultLayout = 'unified') {
    mergeHandle?.destroy();
    const wrapBox = el('div', 'field-stack');
    const bar = el('div', 'studio-bar');
    bar.style.justifyContent = 'space-between';
    bar.append(el('small', 'studio-sub', '版本差异对照（左/红为磁盘当前，右/绿为你的草稿）'));
    const toggle = el('button', 'ghost-btn', defaultLayout === 'unified' ? '切换并排视图' : '切换单栏视图');
    toggle.type = 'button'; toggle.dataset.mergeToggle = 'true';
    const host = el('div', 'cm-merge-host');
    host.dataset.cmMerge = filename;
    bar.append(toggle);
    wrapBox.append(bar, host);
    parent.append(wrapBox);
    loadCodeMirror().then(({ createMergeViewer }) => {
      if (ctl.signal.aborted || !host.isConnected) return;
      mergeHandle?.destroy();
      mergeHandle = createMergeViewer(host, { before, after, filename, dark: isDark(), layout: defaultLayout });
      toggle.onclick = () => {
        if (!mergeHandle) return;
        const next = mergeHandle.layout === 'unified' ? 'split' : 'unified';
        mergeHandle.setLayout(next);
        toggle.textContent = next === 'unified' ? '切换并排视图' : '切换单栏视图';
      };
    }).catch(() => {});
  }

  function renderTabs() {
    tabsEl.textContent = '';
    for (const [id, label] of [
      ['lens', '工作集'],
      ['state', 'L0 断点'],
      ['memory', 'L1 热核'],
      ['topics', 'L3 专题'],
      ['global', '全局公理'],
    ]) {
      const b = el('button', 'sub-pill', label);
      b.type = 'button'; b.dataset.memLayer = id;
      b.setAttribute('aria-pressed', String(layer === id));
      b.onclick = () => {
        if (layer === id) return;
        rememberDraft();
        layer = id; staleLatest = null; dirty = false;
        renderTabs(); void loadLayer();
      };
      tabsEl.append(b);
    }
  }

  async function loadLayer() {
    layerRun?.abort(); const signal=(layerRun=new AbortController()).signal;
    cleanupLens(); cleanupLens=()=>{};
    destroyEditors();
    bodyEl.textContent = '正在读取记忆层…';
    staleLatest = null; dirty = false;
    try {
      if(layer==='lens') {
        asset=null;cleanupLens=renderMemoryLens(bodyEl,{moduleId,onReview,onLayer:id=>{layer=id;renderTabs();void loadLayer();}});return;
      }
      if (layer === 'state') {
        asset = await getAsset('module', 'state.md', moduleId, signal);
        const st = asset.projection || {};
        stateDraft = { title: st.title || '', summary: st.summary || '', nextAction: st.nextAction || '' };
        if (!stateDraft.title && asset.content) {
          const first = asset.content.split(/\r?\n/).find(l => l.trim()) || '';
          stateDraft.title = first.replace(/^STATUS\s*:\s*/iu, '').trim();
        }
        restoreDraft();drawStateForm();
      } else if (layer === 'memory') {
        asset = await getAsset('module', 'memory.md', moduleId, signal);
        draftText = asset.content || '';
        restoreDraft();
        drawMarkdownEditor('module', 'memory.md', 'L1 热核记忆（memory.md）', '注意：保留已有的闭卷盲区（EXAM_GAP）受保护区，问题未复验通过前不消红灯。');
      } else if (layer === 'global') {
        asset = await getAsset('global', 'memory.md', null, signal);
        draftText = asset.content || '';
        restoreDraft();
        drawMarkdownEditor('global', 'memory.md', '全局跨模块公理（global/memory.md）', '仅存放跨所有工程模块通用的第一性原则与约束；私域内容绝不入全局。');
      } else {
        const list = await listAssets('module', moduleId, signal);
        topics = (list.items || []).filter(a => a.key.startsWith('memory/') && a.key.endsWith('.md'));
        if (!activeTopic || !topics.some(t => t.key === activeTopic)) activeTopic = topics[0]?.key || '';
        if (activeTopic) {
          asset = await getAsset('module', activeTopic, moduleId, signal);
          draftText = asset.content || '';
          restoreDraft();
        } else {
          asset = null; draftText = '';
        }
        drawTopicsView();
      }
    } catch (e) {
      if (e.name !== 'AbortError') bodyEl.replaceChildren(el('p', 'panel-error', e.message || '读取记忆失败'));
    }
  }

  function rememberDraft() {
    if(asset && dirty)drafts.set(asset.scope+':'+asset.key,{asset,draftText,stateDraft:{...stateDraft},staleLatest});
  }
  function restoreDraft() {
    const saved=drafts.get(asset.scope+':'+asset.key);if(!saved)return;
    asset=saved.asset;draftText=saved.draftText;stateDraft={...saved.stateDraft};staleLatest=saved.staleLatest;dirty=true;
  }

  function drawStateForm() {
    destroyEditors();
    bodyEl.textContent = '';
    const card = el('div', 'studio-card');
    card.append(
      el('h3', '', 'L0 模块断点（state.md）'),
      el('p', 'studio-sub', '简洁的三字段结构会直接驱动书桌上的「接着上次」卡片，避免无头断点堆积。'),
    );
    if (staleLatest) card.append(buildStaleBanner('module', 'state.md', true));

    const f1 = el('div', 'field'); f1.append(el('label', '', '当前主题标题（一句话）'));
    const i1 = el('input', 'text-field'); i1.value = stateDraft.title; i1.dataset.memField = 'title';
    i1.oninput = () => { stateDraft.title = i1.value; dirty = true; saveBtn.disabled = false; };
    f1.append(i1);

    const f2 = el('div', 'field'); f2.append(el('label', '', '进展摘要（1–3 句）'));
    const i2 = el('textarea', 'field-textarea'); i2.style.minHeight = '80px'; i2.value = stateDraft.summary; i2.dataset.memField = 'summary';
    i2.oninput = () => { stateDraft.summary = i2.value; dirty = true; saveBtn.disabled = false; };
    f2.append(i2);

    const f3 = el('div', 'field'); f3.append(el('label', '', '下一步行动'));
    const i3 = el('input', 'text-field'); i3.value = stateDraft.nextAction; i3.dataset.memField = 'nextAction';
    i3.oninput = () => { stateDraft.nextAction = i3.value; dirty = true; saveBtn.disabled = false; };
    f3.append(i3);

    const saveBtn = el('button', 'btn btn-brass', '保存断点'); saveBtn.type = 'button'; saveBtn.disabled = !dirty;
    saveBtn.dataset.memAction = 'save-state';
    saveBtn.onclick = () => void commitSave('module', 'state.md', asset?.exists ? asset.version : null, {
      mode: 'state', title: stateDraft.title.trim(), summary: stateDraft.summary.trim(), nextAction: stateDraft.nextAction.trim() || null,
    });

    card.append(f1, f2, f3, saveBtn);
    bodyEl.append(card);
  }

  function drawMarkdownEditor(scope, key, heading, hint) {
    destroyEditors();
    bodyEl.textContent = '';
    const card = el('div', 'studio-card');
    card.append(el('h3', '', heading), el('p', 'studio-sub', hint));

    if (staleLatest) card.append(buildStaleBanner(scope, key, false));

    const host = el('div', 'cm-editor-host');
    host.dataset.memInput = key;
    const diffHost = el('div', 'field-stack');
    const saveBtn = el('button', 'btn btn-brass', '保存修改'); saveBtn.type = 'button'; saveBtn.disabled = !dirty;
    saveBtn.dataset.memAction = 'save-text';
    const diffBtn = el('button', 'btn btn-ghost', '预览差异'); diffBtn.type = 'button';
    diffBtn.onclick = () => {
      if (diffHost.childElementCount) { mergeHandle?.destroy(); mergeHandle = null; diffHost.textContent = ''; return; }
      mountMerge(diffHost, asset?.content || '', draftText, key, 'unified');
    };
    saveBtn.onclick = () => void commitSave(scope, key, asset?.exists ? asset.version : null, {
      mode: 'text', content: draftText,
    });

    const bar = el('div', 'studio-bar');
    bar.append(saveBtn, diffBtn);
    card.append(host, bar, diffHost);
    bodyEl.append(card);

    loadCodeMirror().then(({ createCodeEditor }) => {
      if (ctl.signal.aborted || !host.isConnected) return;
      editorHandle?.destroy();
      editorHandle = createCodeEditor(host, {
        doc: draftText,
        filename: key,
        dark: isDark(),
        placeholder: scope === 'global' ? '跨模块成立的原则：何时适用、为什么成立、何时不适用。'
          : key.startsWith('memory/') ? '围绕这个专题，记下可复用的机制、出处与反例。'
            : '本模块长期有效的经验；临时进度留在断点，原话留在对话。',
        onChange: val => {
          draftText = val;
          dirty = draftText !== (asset?.content || '');
          saveBtn.disabled = !dirty;
        },
      });
    }).catch(() => {});
  }

  function drawTopicsView() {
    destroyEditors();
    bodyEl.textContent = '';
    const createBar = el('div', 'pair-form');
    const slugIn = el('input', 'text-field');
    slugIn.placeholder = '新建专题文件名（如 virtio-bio）'; slugIn.dataset.memInput = 'new-topic';
    const addBtn = el('button', 'btn btn-ghost', '＋ 新建专题'); addBtn.type = 'button';
    addBtn.onclick = async () => {
      const slug = slugIn.value.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
      if (!slug) return;
      const key = `memory/${slug}.md`;
      try {
        await putAsset('module', key, { expectedVersion: null, mode: 'text', content: `# ${slug}\n\n` }, moduleId);
        activeTopic = key; showToast?.(`已创建专题 ${key}`);
        await loadLayer();
      } catch (e) { showToast?.(e.message || '创建专题失败'); }
    };
    createBar.append(slugIn, addBtn);
    bodyEl.append(createBar);

    if (topics.length) {
      const pills = el('div', 'sub-pills');
      for (const t of topics) {
        const b = el('button', 'sub-pill', t.key.replace(/^memory\//, '').replace(/\.md$/, ''));
        b.type = 'button'; b.setAttribute('aria-pressed', String(t.key === activeTopic));
        b.onclick = async () => {
          rememberDraft();activeTopic=t.key;await loadLayer();
        };
        pills.append(b);
      }
      bodyEl.append(pills);
    }

    if (!activeTopic) {
      bodyEl.append(el('p', 'basis-empty', '还没有 L3 专题档案。可在上方输入英文标识创建一个。'));
      return;
    }

    const card = el('div', 'studio-card');
    card.append(el('h3', '', activeTopic));
    if (staleLatest) card.append(buildStaleBanner('module', activeTopic, false));
    const host = el('div', 'cm-editor-host');
    host.dataset.memInput = activeTopic;
    const saveBtn = el('button', 'btn btn-brass', '保存专题'); saveBtn.type = 'button'; saveBtn.disabled = !dirty;
    saveBtn.onclick = () => void commitSave('module', activeTopic, asset?.exists ? asset.version : null, {
      mode: 'text', content: draftText,
    });
    card.append(host, saveBtn);
    bodyEl.append(card);
    loadCodeMirror().then(({ createCodeEditor }) => {
      if (ctl.signal.aborted || !host.isConnected) return;
      editorHandle?.destroy();
      editorHandle = createCodeEditor(host, {
        doc: draftText, filename: activeTopic, dark: isDark(),
        onChange: val => { draftText = val; dirty = draftText !== (asset?.content || ''); saveBtn.disabled = !dirty; },
      });
    }).catch(() => {});
  }

  function buildStaleBanner(scope, key, isState) {
    const warn = el('div', 'stale-banner');
    warn.dataset.staleConflict = 'true';
    warn.append(el('div', '', '文件已在后台更新（409 STALE），你的草稿已完整保留，未丢失任何字符：'));
    if (!isState && staleLatest.content != null) {
      mountMerge(warn, staleLatest.content, draftText, key, 'unified');
    }
    const bar = el('div', 'studio-bar');
    const force = el('button', 'btn btn-brass', '用我的草稿覆盖最新'); force.type = 'button'; force.dataset.staleAction = 'force';
    force.onclick = () => {
      const payload = isState
        ? { mode: 'state', title: stateDraft.title.trim(), summary: stateDraft.summary.trim(), nextAction: stateDraft.nextAction.trim() || null }
        : { mode: 'text', content: draftText };
      void commitSave(scope, key, staleLatest.exists ? staleLatest.version : null, payload);
    };
    const reload = el('button', 'btn btn-ghost', '放弃草稿并加载最新'); reload.type = 'button'; reload.dataset.staleAction = 'reload';
    reload.onclick = () => {drafts.delete(scope+':'+key);void loadLayer();};
    bar.append(force, reload);
    warn.append(bar);
    return warn;
  }

  function redrawCurrent() {
    if (layer === 'state') drawStateForm();
    else if (layer === 'topics') drawTopicsView();
    else drawMarkdownEditor(
      layer === 'global' ? 'global' : 'module',
      'memory.md',
      layer === 'global' ? '全局跨模块公理（global/memory.md）' : 'L1 热核记忆（memory.md）',
      layer === 'global' ? '仅存放跨所有工程模块通用的第一性原则与约束；私域内容绝不入全局。' : '注意：保留已有的闭卷盲区（EXAM_GAP）受保护区。',
    );
  }

  async function commitSave(scope, key, expectedVersion, payload) {
    const cacheKey=scope+':'+key;
    const isHere=()=>asset?.scope===scope && asset?.key===key && !ctl.signal.aborted;
    const unchanged=value=>payload.mode==='state'
      ? value.stateDraft.title.trim()===payload.title && value.stateDraft.summary.trim()===payload.summary && (value.stateDraft.nextAction.trim()||null)===payload.nextAction
      : value.draftText===payload.content;
    try {
      const res = await putAsset(scope, key, { expectedVersion, ...payload }, scope === 'module' ? moduleId : null);
      const saved=drafts.get(cacheKey);
      if(saved) {if(unchanged(saved))drafts.delete(cacheKey);else drafts.set(cacheKey,{...saved,asset:res,staleLatest:null});}
      showToast?.('记忆已保存');
      onSaved?.();
      if(isHere()) {
        const same=unchanged({stateDraft,draftText});asset=res;staleLatest=null;dirty=!same;
        if(same)await loadLayer();else {rememberDraft();redrawCurrent();}
      }
    } catch (e) {
      if (e.status === 409) {
        const latest = await getAsset(scope, key, scope === 'module' ? moduleId : null).catch(() => ({
          exists: true, version: e.currentVersion ?? null, content: '',
        }));
        if(isHere()){staleLatest=latest;rememberDraft();redrawCurrent();}
        else if(drafts.has(cacheKey))drafts.set(cacheKey,{...drafts.get(cacheKey),staleLatest:latest});
      } else {
        showToast?.(e.message || '保存失败');
      }
    }
  }

  window.addEventListener('ordo:theme', () => {
    editorHandle?.setTheme(isDark());mergeHandle?.setTheme(isDark());
  }, { signal: ctl.signal });

  renderTabs();
  void loadLayer();
  return () => { rememberDraft();ctl.abort();layerRun?.abort();cleanupLens();destroyEditors();root.textContent=''; };
}
