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

  function renderCheckpoint(detail) {
    const c = detail?.checkpoint;
    const title = c?.title || meta?.status;
    checkpoint.replaceChildren(el('p', 'studio-sub', meta?.live ? '保活中' : '当前断点'),
      el('h2', '', title && title !== heading.firstChild.textContent ? title : '继续模块工作'));
    if (c?.summary && c.summary !== title) checkpoint.append(el('p', 'module-summary', c.summary));
    if (c?.nextAction && c.nextAction !== title) {
      const next = el('div', 'module-next');
      next.append(el('strong', '', '下一步'), el('span', '', c.nextAction));
      checkpoint.append(next);
    }
    goal.replaceChildren(el('h2', '', meta?.locked ? '访问范围' : '目标'));
    const target = c?.goalLabel?.replace(/^\**\s*(?:阶段目标|最终目标|方向|目标)\s*[:：]\s*\**\s*/u, '');
    goal.append(el('p', 'studio-sub', meta?.locked ? '仅本机' : target || '尚未记录目标'));
    if (!meta?.locked && canRead) goal.append(button('学习路线', onRoute, 'btn btn-ghost is-sm'));
  }

  function holding(section, { title, stage, empty, values }) {
    const top = el('div', 'studio-head');
    top.append(el('h2', '', title), button('打开', () => onStage(stage), 'ghost-btn'));
    section.replaceChildren(top);
    if (!values.length) section.append(el('p', 'studio-sub', empty));
    else {
      const list = el('ul');
      for (const value of values) {
        const item = el('li');
        if (typeof value === 'string') item.textContent = value;
        else item.append(button(value.label, () => onStage(stage, { resourceId: value.id }), 'module-resource'));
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

  renderCheckpoint(null);
  const read = { title: '资料', stage: 'read', empty: '未登记资料' };
  const write = { title: meta?.recipe === 'private-life' ? '生活时间线' : '最近笔记', stage: 'notes', empty: '还没有笔记' };
  holding(resources, { ...read, values: [] });
  holding(notes, { ...write, values: [] });
  if (canRead) {
    getModuleDetail(moduleId, ctl.signal).then(data => { if (!ctl.signal.aborted) renderCheckpoint(data); }).catch(() => {});
    listResources(moduleId, ctl.signal).then(data => {
      if (!ctl.signal.aborted) holding(resources, { ...read, values: (data.items ?? []).slice(0, 3) });
    }).catch(() => { if (!ctl.signal.aborted) holding(resources, { ...read, empty: '暂无法读取资料', values: [] }); });
    listNotes(moduleId, ctl.signal).then(data => {
      if (!ctl.signal.aborted) holding(notes, { ...write, values: (data.items ?? []).toReversed().slice(0, 3).map(n => n.judgment || n.quote) });
    }).catch(() => { if (!ctl.signal.aborted) holding(notes, { ...write, empty: '暂无法读取笔记', values: [] }); });
    if (!meta?.locked) void loadGaps().catch(() => {});
  }
  return () => { ctl.abort(); root.replaceChildren(); };
}
