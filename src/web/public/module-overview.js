import { getModuleDetail, listResources, listNotes, fetchModuleGaps, updateGapReminder } from './api-v1.js';
import { el, button } from './detail-ui.js';

const recipes = { study: '学习', reading: '精读', project: '项目', 'private-life': '私域' };

export function renderModuleOverview(root, { moduleId, meta, canRead, enter, onStage, onExam, onRoute }) {
  const ctl = new AbortController();
  const pad = el('div', 'studio-pad module-overview');
  const heading = el('div', 'module-overview-head');
  heading.append(el('h1', '', meta?.name || moduleId), el('span', 'studio-sub', recipes[meta?.recipe] || '模块'));
  const lead = el('div', 'module-overview-lead');
  const status = el('section', 'module-focus-panel');
  const goal = el('section', 'module-goal-panel');
  const enterBtn = button(meta?.live ? '继续讨论' : '进入讨论', enter, 'btn btn-brass');
  enterBtn.dataset.browseAction = 'enter-discuss';
  const actions = el('div', 'panel-actions');
  actions.append(enterBtn, button('阅读资料', () => onStage('read'), 'btn btn-ghost'));
  const checkpoint = el('div', 'module-checkpoint');
  status.append(checkpoint, actions);
  lead.append(status, goal);
  const holdings = el('div', 'module-holdings');
  const resources = el('section'), notes = el('section');
  holdings.append(resources, notes);
  const gapRoot = el('section', 'module-gap-list');
  gapRoot.hidden = true;
  pad.append(heading, lead, holdings, gapRoot);
  root.replaceChildren(pad);

  function renderCheckpoint(detail, loading = false) {
    const c = detail?.checkpoint;
    const title = c?.title || meta?.status;
    const namedCheckpoint = title && title !== heading.firstChild.textContent ? title : '';
    const next = c?.nextAction || '';
    const context = el('div', 'module-focus-label');
    context.append(el('span', '', next ? '下一步' : '当前断点'));
    if (meta?.live) context.append(el('span', 'module-live', '会话保活'));
    const action = el('p', 'module-next-action', next || namedCheckpoint ||
      (loading ? '读取断点中…' : '尚未记录下一步'));
    checkpoint.replaceChildren(context, action);
    if (c?.summary || namedCheckpoint && next && namedCheckpoint !== next) {
      const detail = el('details', 'module-context');
      detail.append(el('summary', '', '查看断点详情'));
      if (namedCheckpoint && namedCheckpoint !== (next || title)) detail.append(el('strong', '', namedCheckpoint));
      if (c?.summary && c.summary !== title && c.summary !== next) detail.append(el('p', 'module-summary', c.summary));
      if (detail.children.length > 1) checkpoint.append(detail);
    }
    goal.replaceChildren(el('h2', '', meta?.locked ? '访问范围' : '目标'));
    const target = c?.goalLabel?.replace(/^\**\s*(?:阶段目标|最终目标|方向|目标)\s*[:：]\s*\**\s*/u, '');
    goal.append(el('p', 'module-target', meta?.locked ? '仅本机' : target || (loading ? '读取中…' : '尚未记录目标')));
    if (!meta?.locked) goal.append(button(c?.goalRef ? '查看路线' : '规划路线', onRoute, 'btn btn-ghost is-sm'));
  }

  function holding(section, { title, stage, empty, values, retry = null }) {
    const top = el('div', 'studio-head');
    top.append(el('h2', '', title), button(stage === 'read' ? '打开资料' : '查看笔记', () => onStage(stage), 'ghost-btn'));
    section.replaceChildren(top);
    if (!values.length) {
      section.append(el('p', 'studio-sub', empty));
      if (retry) section.append(button('重试', retry, 'ghost-btn'));
    }
    else {
      const list = el('ul');
      for (const value of values) {
        const item = el('li');
        const target = stage === 'read' ? { resourceId: value.id } : { noteId: value.id };
        const shortcut = button('', () => onStage(stage, target), 'module-holding-link');
        const text = el('span', '', stage === 'read' ? value.label || value.id : value.judgment || value.quote || '无正文');
        const type = stage === 'read' ? value.bound === false ? '路径失效' : value.kind === 'directory' ? '目录' : '文件' : value.anchor ? '摘录' : '速记';
        shortcut.append(text, el('span', 'studio-sub', type));
        item.append(shortcut);
        list.append(item);
      }
      section.append(list);
    }
  }

  async function loadGaps() {
    const { gaps } = await fetchModuleGaps(moduleId, ctl.signal);
    if (ctl.signal.aborted) return;
    gapRoot.hidden = !gaps.length;
    gapRoot.replaceChildren(el('h2', '', '待复验'));
    for (const g of gaps) {
      const row = el('div', 'module-gap');
      const label = el('details');
      label.append(el('summary', '', g.topic), el('p', 'studio-sub', g.detail));
      const error = el('p', 'panel-error');
      const options = el('div', 'studio-bar');
      const mutate = async (action, btn) => {
        btn.disabled = true;
        const next = new Date();
        next.setDate(next.getDate() + 7);
        const dueOn = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`;
        try {
          await updateGapReminder(moduleId, g.id, { expectedVersion: g.version, action, ...(action === 'snooze' && { dueOn }) });
          if (!ctl.signal.aborted) await loadGaps();
        } catch (e) { error.textContent = e.message; btn.disabled = false; }
      };
      const later = button('延后 7 天', () => mutate('snooze', later), 'ghost-btn');
      const hide = button('忽略提醒', () => mutate('dismiss', hide), 'ghost-btn');
      options.append(button('复验', () => onExam(g.topic), 'btn btn-ghost is-sm'), later, hide);
      row.append(label, options, error);
      gapRoot.append(row);
    }
  }

  renderCheckpoint(null, canRead && !meta?.locked);
  const read = { title: '资料', stage: 'read', empty: '未登记资料' };
  const write = { title: meta?.recipe === 'private-life' ? '生活时间线' : '最近笔记', stage: 'notes', empty: '还没有笔记' };
  async function loadHolding(section, model, fetch) {
    holding(section, { ...model, empty: '读取中…', values: [] });
    try {
      const data = await fetch(moduleId, ctl.signal);
      if (ctl.signal.aborted) return;
      const items = data.items ?? [];
      const latest = model.stage === 'notes'
        ? items.toSorted((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''))
        : items;
      holding(section, { ...model, values: latest.slice(0, 3) });
    } catch {
      if (!ctl.signal.aborted) holding(section, { ...model, empty: '读取失败', values: [], retry: () => loadHolding(section, model, fetch) });
    }
  }
  if (canRead) {
    getModuleDetail(moduleId, ctl.signal).then(data => { if (!ctl.signal.aborted) renderCheckpoint(data); })
      .catch(() => { if (!ctl.signal.aborted) renderCheckpoint(null); });
    void loadHolding(resources, read, listResources);
    void loadHolding(notes, write, listNotes);
    if (!meta?.locked) void loadGaps().catch(() => {});
  } else {
    holding(resources, { ...read, empty: '当前不可读取', values: [] });
    holding(notes, { ...write, empty: '当前不可读取', values: [] });
  }
  return () => { ctl.abort(); root.replaceChildren(); };
}
