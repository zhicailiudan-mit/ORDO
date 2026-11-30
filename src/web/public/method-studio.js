import { fetchLedger } from './api.js';
import { getAsset, getModuleDetail, listAssets, loadCodeMirror, putAsset, setMethodPolicy } from './api-v1.js';
import { drawMethods } from './change-record.js';
import { el } from './detail-ui.js';

const isDark = () => document.documentElement.dataset.theme !== 'light';

export function renderMethodStudio(root, {
  moduleId = null, state = null, compact = false, onReviewLedger = null, showToast,
}) {
  const ctl = new AbortController();
  const nonPrivModules = (state?.modules || []).filter(m => !m.locked);
  let activeModuleId = moduleId || state?.module || nonPrivModules[0]?.id || null;
  let scope = activeModuleId ? 'module' : 'global';
  let skills = [];
  let disabledSet = new Set();
  let moduleVersion = null;
  let selectedKey = '';
  let asset = null;
  let draft = '';
  let staleLatest = null;
  let showHistory = false;
  let ledgerData = null;
  let editorHandle = null;
  let mergeHandle = null;
  let staleMergeHandle = null;

  root.textContent = '';
  const container = el('div', compact ? 'field-stack' : 'studio-pad');
  root.append(container);

  function destroyEditors() {
    editorHandle?.destroy(); editorHandle = null;
    mergeHandle?.destroy(); mergeHandle = null;
    staleMergeHandle?.destroy(); staleMergeHandle = null;
  }

  async function loadList() {
    destroyEditors();
    container.textContent = '正在读取方法库…';
    try {
      if (scope === 'module' && activeModuleId) {
        const [assetsRes, detail] = await Promise.all([
          listAssets('module', activeModuleId, ctl.signal),
          getModuleDetail(activeModuleId, ctl.signal).catch(() => null),
        ]);
        skills = (assetsRes.items || []).filter(a => a.key.startsWith('skills/') && a.key.endsWith('.md'));
        moduleVersion = detail?.version ?? null;
        disabledSet = new Set();
        for (const s of skills) if (s.enabled === false) disabledSet.add(s.key);
      } else {
        const assetsRes = await listAssets('global', null, ctl.signal);
        skills = (assetsRes.items || []).filter(a => a.key.startsWith('skills/') && a.key.endsWith('.md'));
        disabledSet = new Set();
      }
      if (selectedKey && !skills.some(s => s.key === selectedKey)) { selectedKey = ''; asset = null; }
      draw();
    } catch (e) {
      if (e.name !== 'AbortError') container.replaceChildren(el('p', 'panel-error', e.message || '读取方法列表失败'));
    }
  }

  async function selectSkill(key) {
    selectedKey = key; staleLatest = null;
    try {
      asset = await getAsset(scope, key, scope === 'module' ? activeModuleId : null, ctl.signal);
      draft = asset.content || '';
      draw();
    } catch (e) { showToast?.(e.message || '读取方法失败'); }
  }

  async function toggleEnabled(key, currentlyDisabled) {
    if (!activeModuleId || scope !== 'module') return;
    try {
      const res = await setMethodPolicy(activeModuleId, {
        key, enabled: currentlyDisabled, expectedVersion: moduleVersion,
      });
      moduleVersion = res.version ?? moduleVersion;
      if (currentlyDisabled) disabledSet.delete(key);
      else disabledSet.add(key);
      showToast?.(currentlyDisabled ? `已启用方法 ${key}` : `已停用方法 ${key}`);
      draw();
    } catch (e) {
      showToast?.(e.message || '切换方法状态失败');
      if (e.status === 409) await loadList();
    }
  }

  async function saveSkill(expectedVersion) {
    try {
      const res = await putAsset(scope, selectedKey, {
        expectedVersion, mode: 'text', content: draft,
      }, scope === 'module' ? activeModuleId : null);
      asset = { ...asset, exists: true, version: res.version ?? asset?.version, content: draft };
      staleLatest = null;
      showToast?.(`已保存方法 ${selectedKey}`);
      draw();
    } catch (e) {
      if (e.status === 409) {
        staleLatest = await getAsset(scope, selectedKey, scope === 'module' ? activeModuleId : null, ctl.signal).catch(() => ({
          exists: true, version: e.currentVersion ?? null, content: '',
        }));
        draw();
      } else {
        showToast?.(e.message || '保存方法失败');
      }
    }
  }

  function mountMergePanel(parent, before, after, filename, assignHandle) {
    const defaultLayout = compact ? 'unified' : 'split';
    const bar = el('div', 'studio-bar');
    bar.style.justifyContent = 'space-between';
    bar.append(el('small', 'studio-sub', '保存前改动对比'));
    const tog = el('button', 'ghost-btn', defaultLayout === 'split' ? '切换单栏对照' : '切换并排对照');
    tog.type = 'button'; tog.dataset.mergeToggle = 'true';
    const host = el('div', 'cm-merge-host');
    host.dataset.cmMerge = filename;
    bar.append(tog);
    parent.append(bar, host);
    loadCodeMirror().then(({ createMergeViewer }) => {
      if (ctl.signal.aborted || !host.isConnected) return;
      const handle = createMergeViewer(host, { before, after, filename, dark: isDark(), layout: defaultLayout });
      assignHandle(handle);
      tog.onclick = () => {
        const next = handle.layout === 'split' ? 'unified' : 'split';
        handle.setLayout(next);
        tog.textContent = next === 'split' ? '切换单栏对照' : '切换并排对照';
      };
    }).catch(() => {});
  }

  function draw() {
    destroyEditors();
    container.textContent = '';

    if (!compact) {
      const head = el('div', 'studio-head');
      head.append(
        el('div').appendChild(el('h1', '', '方法库')).parentElement,
        el('span', 'studio-sub', '审阅、启用/停用或直接编辑模块与全局方法——只留经真实场景验证有效的做法'),
      );
      container.append(head);
    }

    const bar = el('div', 'studio-bar');
    if (!compact && nonPrivModules.length) {
      const sel = el('select', 'field-select');
      for (const m of nonPrivModules) {
        const opt = el('option', '', `模块：${m.name || m.id}`);
        opt.value = m.id; opt.selected = scope === 'module' && activeModuleId === m.id;
        sel.append(opt);
      }
      const gOpt = el('option', '', '全局共享方法（global/skills）');
      gOpt.value = '__global__'; gOpt.selected = scope === 'global';
      sel.append(gOpt);
      sel.onchange = () => {
        if (sel.value === '__global__') scope = 'global';
        else { scope = 'module'; activeModuleId = sel.value; }
        selectedKey = ''; asset = null; void loadList();
      };
      bar.append(sel);
    } else if (compact) {
      for (const [sc, lbl] of [['module', '本模块方法'], ['global', '全局方法']]) {
        const b = el('button', 'sub-pill', lbl); b.type = 'button';
        b.setAttribute('aria-pressed', String(scope === sc));
        b.onclick = () => { if (scope !== sc) { scope = sc; selectedKey = ''; asset = null; void loadList(); } };
        bar.append(b);
      }
    }
    container.append(bar);

    const addRow = el('div', 'pair-form');
    const nameIn = el('input', 'text-field');
    nameIn.placeholder = '新建方法文件名（如 explain-first）'; nameIn.dataset.methodInput = 'new-skill';
    const addBtn = el('button', 'btn btn-ghost', '＋ 新建方法'); addBtn.type = 'button'; addBtn.dataset.methodAction = 'create';
    addBtn.onclick = async () => {
      const slug = nameIn.value.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
      if (!slug) return;
      const key = `skills/${slug}.md`;
      try {
        await putAsset(scope, key, { expectedVersion: null, mode: 'text', content: `# ${slug}\n\n- 适用场景：\n- 执行原则：\n` }, scope === 'module' ? activeModuleId : null);
        selectedKey = key; showToast?.(`已新建方法 ${key}`);
        await loadList();
        await selectSkill(key);
      } catch (e) { showToast?.(e.message || '新建方法失败'); }
    };
    addRow.append(nameIn, addBtn);
    container.append(addRow);

    if (!skills.length) {
      container.append(el('p', 'basis-empty', '当前范围下暂无方法文件。'));
    } else {
      const list = el('div', 'field-stack');
      for (const s of skills) {
        const disabled = disabledSet.has(s.key);
        const card = el('div', 'studio-card');
        card.dataset.skillKey = s.key;
        const row = el('div', 'studio-head');
        const left = el('div');
        left.append(
          el('strong', '', s.key.replace(/^skills\//, '').replace(/\.md$/, '')),
          el('div', 'studio-sub', disabled ? `${s.key} · 已停用（含导入默认停用，启用前先逐条审阅）` : `${s.key} · 已启用`),
        );
        const acts = el('div', 'studio-bar');
        const editBtn = el('button', selectedKey === s.key ? 'btn btn-brass' : 'btn btn-ghost', selectedKey === s.key ? '正在编辑' : '查看 / 编辑');
        editBtn.type = 'button'; editBtn.style.height = '28px'; editBtn.style.fontSize = '12.5px';
        editBtn.onclick = () => void selectSkill(s.key);
        acts.append(editBtn);
        if (scope === 'module' && activeModuleId) {
          const tog = el('button', 'btn btn-ghost', disabled ? '启用' : '停用');
          tog.type = 'button'; tog.style.height = '28px'; tog.style.fontSize = '12.5px';
          tog.dataset.methodAction = disabled ? 'enable' : 'disable';
          tog.onclick = () => void toggleEnabled(s.key, disabled);
          acts.append(tog);
        }
        row.append(left, acts);
        card.append(row);
        list.append(card);
      }
      container.append(list);
    }

    if (selectedKey && asset) {
      const ed = el('section', 'studio-card');
      ed.dataset.skillEditor = selectedKey;
      ed.append(el('h3', '', `编辑 ${selectedKey}`));

      if (staleLatest) {
        const warn = el('div', 'stale-banner');
        warn.dataset.staleConflict = 'true';
        warn.append(el('div', '', '该方法已在磁盘变更（409 STALE），你的草稿已保留：'));
        mountMergePanel(warn, staleLatest.content || '', draft, selectedKey, h => { staleMergeHandle = h; });
        const sb = el('div', 'studio-bar');
        const force = el('button', 'btn btn-brass', '以草稿覆盖最新'); force.type = 'button';
        force.onclick = () => void saveSkill(staleLatest.exists ? staleLatest.version : null);
        const rl = el('button', 'btn btn-ghost', '重新加载最新'); rl.type = 'button';
        rl.onclick = () => void selectSkill(selectedKey);
        sb.append(force, rl); warn.append(sb); ed.append(warn);
      }

      const host = el('div', 'cm-editor-host');
      host.dataset.skillInput = selectedKey;
      const diffBox = el('div', 'field-stack');
      const saveBtn = el('button', 'btn btn-brass', '保存方法'); saveBtn.type = 'button';
      const diffBtn = el('button', 'btn btn-ghost', '查看差异对比'); diffBtn.type = 'button';
      diffBtn.dataset.methodAction = 'toggle-diff';
      saveBtn.disabled = draft === (asset.content || '');
      diffBtn.disabled = draft === (asset.content || '');

      let diffOpen = false;
      const syncMerge = () => {
        const changed = draft !== (asset.content || '');
        saveBtn.disabled = !changed;
        diffBtn.disabled = !changed;
        if (!changed && diffOpen) {
          diffOpen = false; mergeHandle?.destroy(); mergeHandle = null; diffBox.textContent = '';
          diffBtn.textContent = '查看差异对比';
        }
      };

      diffBtn.onclick = () => {
        if (diffOpen) {
          diffOpen = false; mergeHandle?.destroy(); mergeHandle = null; diffBox.textContent = '';
          diffBtn.textContent = '查看差异对比';
        } else {
          diffOpen = true; diffBtn.textContent = '收起差异对比';
          mountMergePanel(diffBox, asset.content || '', draft, selectedKey, h => { mergeHandle = h; });
        }
      };
      saveBtn.onclick = () => void saveSkill(asset.exists ? asset.version : null);

      const actRow = el('div', 'studio-bar');
      actRow.append(saveBtn, diffBtn);
      ed.append(host, actRow, diffBox);
      container.append(ed);

      loadCodeMirror().then(({ createCodeEditor }) => {
        if (ctl.signal.aborted || !host.isConnected) return;
        editorHandle?.destroy();
        editorHandle = createCodeEditor(host, {
          doc: draft, filename: selectedKey, dark: isDark(),
          onChange: val => { draft = val; syncMerge(); },
        });
      }).catch(() => {});
    }

    if (state?.module && activeModuleId === state.module && state.capabilities?.ledger) {
      const histWrap = el('div', 'field-stack');
      const hBtn = el('button', 'btn btn-ghost', showHistory ? '收起演化台账' : '查看最近方法演化台账');
      hBtn.type = 'button';
      hBtn.onclick = async () => {
        showHistory = !showHistory;
        if (showHistory && !ledgerData) {
          ledgerData = await fetchLedger(state.module, state.closeRevision, ctl.signal).catch(() => ({ methods: [] }));
        }
        draw();
      };
      histWrap.append(hBtn);
      if (showHistory && ledgerData) {
        const ledgerBox = el('div', 'field-stack');
        drawMethods(ledgerBox, ledgerData.methods || [], () => [], () => onReviewLedger?.());
        histWrap.append(ledgerBox);
      }
      container.append(histWrap);
    }
  }

  window.addEventListener('ordo:theme', () => {
    for(const handle of [editorHandle,mergeHandle,staleMergeHandle])handle?.setTheme(isDark());
  }, { signal: ctl.signal });

  void loadList();
  return () => { ctl.abort(); destroyEditors(); root.textContent = ''; };
}
