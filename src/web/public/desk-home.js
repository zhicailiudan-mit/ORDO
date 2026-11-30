import { growthPanel } from './growth-panel.js';
import { el } from './detail-ui.js';
import { drawCloseChanges } from './change-record.js';

const LOCK_SVG = '<svg class="module-lock" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>';

const RECIPE_LABELS = {
  study: '学习主题',
  reading: '精读书/论文',
  project: '推进项目',
  'private-life': '私域生活',
};

const ONBOARD_RECIPES = [
  { recipe: 'study', title: '学习一个主题', desc: '拆清路线、挂参考书与代码仓，随时闭卷检验掌握度。' },
  { recipe: 'reading', title: '精读一本书 / 论文', desc: '本地 PDF 与 Markdown 边读边摘录，用段落直接发问。' },
  { recipe: 'project', title: '推进一个项目', desc: '绑定代码目录、持续沉淀排障记忆与可复用工作方法。' },
  { recipe: 'private-life', title: '私人记录与复盘', desc: '仅限本机访问的私域空间，内容绝不在大厅或跨端外泄。' },
];

function formatToday() {
  const d = new Date();
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 · 周${'日一二三四五六'[d.getDay()]}`;
}

function receiptSummaryLine(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map(l => l.trim()).filter(Boolean);
  const status = lines.find(l => /^STATUS\s*:/iu.test(l));
  if (status && status.replace(/^STATUS\s*:\s*/iu, '').trim()) return status;
  return lines[0] || text.trim();
}

function cleanPrefix(text, pattern) {
  return String(text || '').replace(pattern, '').replace(/^(?:阶段目标|最终目标)\s*[:：]\s*/iu, '').replace(/^\*+\s*/u, '').trim();
}

function buildResumeCard(rc, { busy, onSelectModule, onBrowseRead, onOpenRoute, onOpenExam }) {
  const card = el('section', 'resume-card');
  card.dataset.resumeModule = rc.moduleId;

  const name = rc.name || rc.moduleId;
  const titleText = cleanPrefix(rc.title || rc.status, /^STATUS\s*:\s*/iu) || name;
  const eyebrow = el('div', 'resume-eyebrow');
  eyebrow.append(el('span', '', name === titleText ? '当前断点' : name));
  if (rc.live) {
    eyebrow.append(
      el('span', 'resume-sep', '/'),
      el('span', 'resume-live', rc.unsettledTurns > 0 ? `保活中 · ${rc.unsettledTurns} 轮未收尾` : '保活中'),
    );
  }
  card.append(eyebrow);

  card.append(el('h2', 'resume-title', titleText));

  const summaryText = String(rc.summary || '').trim();
  if (summaryText && summaryText !== titleText) {
    const p = el('p', 'resume-summary', summaryText);
    card.append(p);
    if (summaryText.length > 96) {
      const more = el('button', 'resume-more', '展开摘要');
      more.type = 'button';
      more.onclick = () => {
        const exp = p.classList.toggle('is-expanded');
        more.textContent = exp ? '收起摘要' : '展开摘要';
      };
      card.append(more);
    }
  }

  const nextAction = cleanPrefix(rc.nextAction || rc.checkpoint, /^(?:下一步|NEXT)\s*[:：]\s*/iu);
  const goalLabel = cleanPrefix(rc.goalLabel || rc.goal, /^(?:方向|目标|GOAL)\s*[:：]\s*/iu);
  const rows = [];
  if (nextAction && nextAction !== titleText) rows.push(['下一步', nextAction]);
  if (goalLabel && goalLabel !== titleText && goalLabel !== nextAction) rows.push(['目标', goalLabel]);
  if (rows.length) {
    const dl = el('dl', 'resume-meta');
    for (const [k, v] of rows) dl.append(el('dt', '', k), el('dd', '', v));
    card.append(dl);
  }

  const actions = el('div', 'resume-actions');
  const goBtn = el('button', 'btn btn-brass');
  goBtn.type = 'button';
  goBtn.disabled = busy;
  goBtn.dataset.resumeAction = 'continue';
  goBtn.append(document.createTextNode('继续讨论'), el('span', 'kbd', '↵'));
  goBtn.onclick = () => onSelectModule(rc.moduleId);
  actions.append(goBtn);

  if (onBrowseRead) {
    const readBtn = el('button', 'ghost-btn', '阅读资料');
    readBtn.type = 'button';
    readBtn.dataset.resumeAction = 'read';
    readBtn.onclick = () => onBrowseRead(rc.moduleId);
    actions.append(readBtn);
  }
  if (rc.hasGoal && onOpenRoute) {
    const routeBtn = el('button', 'ghost-btn', '看路线');
    routeBtn.type = 'button';
    routeBtn.disabled = busy;
    routeBtn.dataset.resumeAction = 'route';
    routeBtn.onclick = () => onOpenRoute(rc.moduleId);
    actions.append(routeBtn);
  }
  if (rc.canExam && onOpenExam) {
    const examBtn = el('button', 'ghost-btn', '闭卷自测');
    examBtn.type = 'button';
    examBtn.disabled = busy;
    examBtn.dataset.resumeAction = 'exam';
    examBtn.onclick = () => onOpenExam(rc.moduleId);
    actions.append(examBtn);
  }
  card.append(actions);
  return card;
}

export function renderDeskHome(container, {
  state, busy, onSelectModule, onBrowseRead, onOpenRoute, onOpenExam,
  onNewModule, onImportModule, onBrowseModule, onHygiene,
}) {
  const receiptText = typeof state.receipt === 'string' ? state.receipt.trim() : '';
  const changeKey = JSON.stringify([state.receiptChange, state.receiptUpdates, state.receiptPendingMemory ?? null]);
  const prevDetails = container.querySelector('details.receipt-card');
  const savedDetails = prevDetails?.dataset.receiptKey === receiptText ? prevDetails : null;
  const prevChanges = container.querySelector('.close-changes');
  const savedChanges = prevChanges?.dataset.key === changeKey ? prevChanges : null;

  const previousGrowth = container.querySelector('.growth-panel');
  const previousDirectory = container.querySelector('.module-directory');
  const query = previousDirectory?.querySelector('input')?.value || '';
  const openGroups = new Map([...previousDirectory?.querySelectorAll('.module-group') ?? []].map(g => [g.dataset.group, g.open]));
  const resumeFilterFocus = previousDirectory?.querySelector('input') === document.activeElement;
  container.textContent = '';
  const wrap = el('div', 'lobby-wrap');

  // Top Header Row
  const headRow = el('div', 'home-head');
  const headLeft = el('div');
  headLeft.append(el('h1', 'home-title', '总览'), el('p', 'home-date', formatToday()));
  headRow.append(headLeft);
  if (state.capabilities?.manage) {
    const acts = el('div', 'home-head-actions desktop-only');
    const newBtn = el('button', 'btn btn-brass', '＋ 新建模块');
    newBtn.type = 'button'; newBtn.dataset.homeAction = 'new-module';
    newBtn.onclick = () => onNewModule?.();
    const impBtn = el('button', 'btn btn-ghost', '导入模块包');
    impBtn.type = 'button'; impBtn.dataset.homeAction = 'import-module';
    impBtn.onclick = () => onImportModule?.();
    acts.append(newBtn, impBtn);
    headRow.append(acts);
  }
  wrap.append(headRow);

  const changes = savedChanges || drawCloseChanges(state);
  if (changes) {
    changes.dataset.key = changeKey;
    wrap.append(changes);
  }

  if (receiptText) {
    if (savedDetails) {
      wrap.append(savedDetails);
    } else {
      const details = el('details', 'receipt-card');
      details.dataset.receiptKey = receiptText;
      const summary = el('summary', 'receipt-summary');
      summary.append(el('span', 'receipt-headline', receiptSummaryLine(receiptText)), el('span', 'receipt-hint', '回执'));
      details.append(summary, el('pre', 'receipt-pre', receiptText));
      wrap.append(details);
    }
  }

  const modules = Array.isArray(state.modules) ? state.modules : [];
  const hero = el('div', 'home-hero-grid');
  if (state.resumeCard?.moduleId) {
    hero.append(buildResumeCard(state.resumeCard, { busy, onSelectModule, onBrowseRead, onOpenRoute, onOpenExam }));
  }
  if (state.clientRole === 'desktop' && state.capabilities?.readResources) {
    const key = state.workspaceRevision + ':' + formatToday();
    hero.append(previousGrowth?.dataset.growthKey === key ? previousGrowth : growthPanel(key, onHygiene));
  }
  if (hero.children.length) {
    hero.classList.toggle('is-single', hero.children.length === 1);
    wrap.append(hero);
  }

  const directory = el('section', 'module-directory');
  const secHead = el('div', 'lobby-section-label');
  const title = el('h2', '', '全部模块');
  title.append(el('span', '', String(modules.length)));
  secHead.append(title);
  directory.append(secHead);
  wrap.append(directory);

  if (!modules.length) {
    directory.append(el('p', 'studio-sub', '还没有模块'));
    const grid = el('div', 'onboard-grid');
    for (const r of ONBOARD_RECIPES) {
      const card = el('button', 'onboard-card');
      card.type = 'button'; card.dataset.recipe = r.recipe;
      card.append(el('b', '', r.title), el('span', '', r.desc));
      card.onclick = () => onNewModule?.(r.recipe);
      grid.append(card);
    }
    directory.append(grid);
    container.append(wrap);
    return;
  }

  const search = el('input', 'module-search');
  search.type = 'search';
  search.placeholder = '筛选模块';
  search.setAttribute('aria-label', '筛选模块');
  search.value = query;
  secHead.append(search);
  const list = el('div', 'module-list');
  const grouped = (mod) => mod.locked ? 'private-life' : mod.recipe || 'project';
  function draw() {
    list.replaceChildren();
    const q = search.value.trim().toLowerCase();
    for (const [recipe, label] of Object.entries(RECIPE_LABELS)) {
      const matches = modules.filter(m => grouped(m) === recipe &&
        (!q || (m.name + ' ' + m.id + ' ' + m.status).toLowerCase().includes(q)));
      if (!matches.length) continue;
      const group = el('details', 'module-group');
      group.dataset.group = recipe;
      group.open = Boolean(q) || (openGroups.get(recipe) ?? modules.length <= 4);
      const header = el('summary');
      header.append(el('strong', '', label), el('span', 'module-group-count', matches.length),
        el('span', 'module-group-preview', matches.slice(0, 3).map(m => m.name).join(' / ')));
      header.onclick = () => { if (!q) openGroups.set(recipe, !group.open); };
      group.append(header);
      for (const mod of matches) {
        const card = el('button', 'module-card');
        card.type = 'button';
        card.disabled = busy;
        card.dataset.moduleId = mod.id;
        if (mod.locked) card.dataset.locked = 'true';
        if (mod.live) card.dataset.live = 'true';
        const name = el('span', 'module-name', mod.name || mod.id);
        if (mod.locked) name.insertAdjacentHTML('beforeend', LOCK_SVG);
        const status = cleanPrefix(mod.status, /^STATUS\s*:\s*/iu);
        card.append(name, el('span', 'module-status', !mod.locked && status !== mod.name ? status : ''),
          el('span', 'module-meta', mod.live ? '保活中' : mod.evolvePaused ? '复盘已暂停' : '›'));
        card.onclick = () => state.clientRole === 'desktop' && onBrowseModule ? onBrowseModule(mod.id) : onSelectModule(mod.id);
        group.append(card);
      }
      list.append(group);
    }
    if (!list.childElementCount) list.append(el('p', 'studio-sub', '没有匹配的模块'));
  }
  search.oninput = draw;
  draw();
  directory.append(list);

  container.append(wrap);
  if (resumeFilterFocus) search.focus({ preventScroll: true });
}
