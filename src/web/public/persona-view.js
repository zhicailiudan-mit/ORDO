import { getAsset, putAsset } from './api-v1.js';
import { el } from './detail-ui.js';

const KINDS = [
  { id: 'cognition', label: '认知习惯', hint: '例如：理解新机制时，先给整体模型，再用一个反例说明边界。', guide: '你希望怎样理解、讨论或获得反馈？' },
  { id: 'focus', label: '当前重点', hint: '例如：这个月优先完成网络实验，讨论时先帮助我排清阻塞与下一步。', guide: '近期优先推进什么？可以设置截止日期。' },
  { id: 'role', label: '角色背景', hint: '例如：我是计算机专业本科生，熟悉 C，但还没有大型内核项目经验。', guide: '哪些经历与知识基础会影响这次协作？' },
];

export function renderPersonaStudio(root, { state, showToast }) {
  const ctl = new AbortController();
  let version = null;
  let entries = [];
  let dirty = false;
  let staleMsg = '';

  const publicModules = (state?.modules || []).filter(m => !m.locked);
  const engineOpts = [
    { id: 'codex', label: 'Codex' },
    { id: 'claude', label: 'Claude Code' },
  ];

  root.textContent = '';
  const pad = el('div', 'studio-pad persona-studio');
  root.append(pad);

  async function load() {
    pad.textContent = '正在读取个人画像…';
    try {
      const data = await getAsset('global', 'persona.md', null, ctl.signal);
      version = data.exists ? (data.version ?? null) : null;
      const list = Array.isArray(data.persona) ? data.persona : [];
      entries = list.map(e => ({
        id: e.id || `p-${Math.random().toString(36).slice(2, 7)}`,
        kind: KINDS.some(k => k.id === e.kind) ? e.kind : 'cognition',
        text: e.text || '',
        moduleIds: Array.isArray(e.moduleIds) ? [...e.moduleIds] : [],
        engines: Array.isArray(e.engines) ? [...e.engines] : ['codex', 'claude'],
        validFrom: e.validFrom || '',
        validUntil: e.validUntil || '',
      }));
      dirty = false; staleMsg = '';
      draw();
    } catch (e) {
      if (e.name !== 'AbortError') pad.replaceChildren(el('p', 'panel-error', e.message || '读取画像失败'));
    }
  }

  function draw() {
    pad.textContent = '';
    const head = el('div', 'studio-head');
    const hl = el('div');
    hl.append(
      el('h1', '', '我的画像'),
    );
    const help = el('details', 'persona-help');
    help.append(el('summary', '', '画像如何生效'), el('p', 'studio-sub', '仅用于你允许的非私域模块和 Agent，从下一轮对话生效。修改不会追溯历史；私人模块不接收这些条目。'));
    hl.append(help);
    const bar = el('div', 'studio-bar');
    const addBtn = el('button', 'btn btn-ghost', '＋ 添加条目'); addBtn.type = 'button'; addBtn.dataset.personaAction = 'add';
    addBtn.onclick = () => {
      entries.push({
        id: `p-${Date.now().toString(36)}`,
        kind: 'cognition',
        text: '',
        moduleIds: publicModules.map(m => m.id),
        engines: ['codex', 'claude'],
        validFrom: '',
        validUntil: '',
      });
      dirty = true; draw();
    };
    const saveBtn = el('button', 'btn btn-brass', '保存画像'); saveBtn.type = 'button'; saveBtn.dataset.personaAction = 'save';
    saveBtn.disabled = !dirty;
    saveBtn.onclick = () => void save(version);
    bar.append(addBtn, saveBtn);
    head.append(hl, bar);
    pad.append(head);

    if (staleMsg) {
      const warn = el('div', 'stale-banner');
      warn.append(el('div', '', staleMsg));
      const row = el('div', 'studio-bar');
      const force = el('button', 'btn btn-brass', '以当前修改覆盖最新版'); force.type = 'button';
      force.onclick = async () => {
        const latest = await getAsset('global', 'persona.md', null, ctl.signal);
        await save(latest.exists ? latest.version : null);
      };
      const reload = el('button', 'btn btn-ghost', '放弃修改并重载'); reload.type = 'button';
      reload.onclick = () => void load();
      row.append(force, reload);
      warn.append(row);
      pad.append(warn);
    }

    if (!entries.length) {
      pad.append(el('div', 'empty-state', '尚未设置画像条目。点击右上角「＋ 添加条目」声明你的学习背景、表达偏好或硬约束。'));
      return;
    }

    const list = el('div', 'field-stack persona-list');
    entries.forEach((item, idx) => {
      const card = el('section', 'studio-card');
      card.dataset.personaId = item.id;

      const top = el('div', 'studio-head');
      const sel = el('select', 'field-select');
      sel.setAttribute('aria-label', '画像类型');
      for (const k of KINDS) {
        const opt = el('option', '', k.label); opt.value = k.id; opt.selected = item.kind === k.id;
        sel.append(opt);
      }
      const guide = el('p', 'persona-guide');
      const syncKind = () => {
        const kind = KINDS.find(k => k.id === item.kind);
        ta.placeholder = kind.hint; guide.textContent = kind.guide;
      };
      sel.onchange = () => { item.kind = sel.value; syncKind(); dirty = true; saveBtn.disabled = false; };
      const rm = el('button', 'btn btn-danger-ghost', '撤回删除'); rm.type = 'button'; rm.style.height = '30px';
      rm.onclick = () => { entries.splice(idx, 1); dirty = true; draw(); };
      top.append(sel, rm);
      card.append(top);

      const ta = el('textarea', 'field-textarea');
      ta.rows = 3; ta.maxLength = 600; ta.setAttribute('aria-label', '画像内容');
      ta.value = item.text;
      ta.oninput = () => { item.text = ta.value; dirty = true; saveBtn.disabled = false; };
      syncKind();
      card.append(guide, ta);
      const scope = el('details', 'persona-scope');
      const scopeSummary = el('summary');
      const summarize = () => {
        const modules = item.moduleIds.length ? item.moduleIds.length + ' 个模块' : '未选择模块 · 不生效';
        const engines = item.engines.map(id => id === 'codex' ? 'Codex' : 'Claude Code').join('、') || '未选择 Agent';
        scopeSummary.textContent = modules + ' · ' + engines + (item.validUntil ? ' · 至 ' + item.validUntil : '');
      };
      scope.append(scopeSummary);

      // Module scope (non-private only)
      const modField = el('div', 'field');
      modField.append(el('label', '', '适用模块'));
      const modRow = el('div', 'check-row');
      for (const m of publicModules) {
        const lbl = document.createElement('label');
        const cb = document.createElement('input'); cb.type = 'checkbox';
        cb.checked = item.moduleIds.includes(m.id);
        cb.onchange = () => {
          if (cb.checked) { if (!item.moduleIds.includes(m.id)) item.moduleIds.push(m.id); }
          else item.moduleIds = item.moduleIds.filter(x => x !== m.id);
          dirty = true; saveBtn.disabled = false; summarize();
        };
        lbl.append(cb, document.createTextNode(m.name || m.id));
        modRow.append(lbl);
      }
      modField.append(modRow);
      scope.append(modField);

      // Engine scope
      const engField = el('div', 'field');
      engField.append(el('label', '', '允许接收的 Agent'));
      const engRow = el('div', 'check-row');
      for (const eng of engineOpts) {
        const lbl = document.createElement('label');
        const cb = document.createElement('input'); cb.type = 'checkbox';
        cb.checked = item.engines.includes(eng.id);
        cb.onchange = () => {
          if (cb.checked) { if (!item.engines.includes(eng.id)) item.engines.push(eng.id); }
          else item.engines = item.engines.filter(x => x !== eng.id);
          dirty = true; saveBtn.disabled = false; summarize();
        };
        lbl.append(cb, document.createTextNode(eng.label));
        engRow.append(lbl);
      }
      engField.append(engRow);
      scope.append(engField);

      // Validity dates
      const dateRow = el('div', 'persona-dates');
      const fIn = el('input', 'text-field'); fIn.type = 'date'; fIn.value = item.validFrom || ''; fIn.title = '生效日期（可选）';
      fIn.setAttribute('aria-label', '生效日期');
      fIn.onchange = () => { item.validFrom = fIn.value; dirty = true; saveBtn.disabled = false; summarize(); };
      const uIn = el('input', 'text-field'); uIn.type = 'date'; uIn.value = item.validUntil || ''; uIn.title = '截止日期（可选）';
      uIn.setAttribute('aria-label', '截止日期');
      uIn.onchange = () => { item.validUntil = uIn.value; dirty = true; saveBtn.disabled = false; summarize(); };
      dateRow.append(el('span', 'studio-sub', '有效期：'), fIn, el('span', 'studio-sub', '至'), uIn);
      scope.append(dateRow);
      summarize(); card.append(scope);

      list.append(card);
    });
    pad.append(list);
  }

  async function save(expectedVersion) {
    const invalid = entries.find(item => !item.text.trim() || !item.engines.length || item.validFrom && item.validUntil && item.validFrom > item.validUntil);
    if (invalid) {
      showToast?.(!invalid.text.trim() ? '请填写条目内容，或删除空条目' : !invalid.engines.length ? '请至少选择一个可接收的 Agent' : '截止日期不能早于生效日期');
      return;
    }
    const cleaned = entries
      .filter(e => e.text.trim())
      .map(e => ({
        id: e.id,
        kind: e.kind,
        text: e.text.trim(),
        moduleIds: e.moduleIds,
        engines: e.engines,
        validFrom: e.validFrom || null,
        validUntil: e.validUntil || null,
      }));
    try {
      const res = await putAsset('global', 'persona.md', {
        expectedVersion, mode: 'persona', entries: cleaned,
      });
      version = res.version ?? version;
      dirty = false; staleMsg = '';
      showToast?.('个人画像已保存（下轮对话生效）');
      await load();
    } catch (e) {
      if (e.status === 409) {
        staleMsg = '画像文件已被外部修改（409 STALE），你的编辑草稿已完整保留。';
        draw();
      } else {
        showToast?.(e.message || '保存画像失败');
      }
    }
  }

  void load();
  return () => { ctl.abort(); root.textContent = ''; };
}
