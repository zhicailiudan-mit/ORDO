import { updateGapReminder } from './api-v1.js';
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

  const eyebrow = el('div', 'resume-eyebrow');
  eyebrow.append(
    el('span', '', '接着上次'),
    el('span', 'resume-sep', '/'),
    el('span', '', rc.name || rc.moduleId),
  );
  if (rc.live) {
    eyebrow.append(
      el('span', 'resume-sep', '/'),
      el('span', 'resume-live', rc.unsettledTurns > 0 ? `保活中 · ${rc.unsettledTurns} 轮未收尾` : '会话保活中 · 0 秒接回'),
    );
  }
  card.append(eyebrow);

  const titleText = cleanPrefix(rc.title || rc.status, /^STATUS\s*:\s*/iu) || rc.name || rc.moduleId;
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
  goBtn.append(document.createTextNode('继续'), el('span', 'kbd', '↵'));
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

function buildSideCard(state, { onOpenExam, onOpenWeekly, onRefresh, onToast }) {
  const side = el('aside', 'desk-side-card');
  const gaps = Array.isArray(state.gapReminders) ? state.gapReminders : [];

  if (gaps.length) {
    const head = el('h3', 'desk-side-title');
    head.append(el('span', '', '待复验盲区'), el('span', '', `${gaps.length} 项到期`));
    side.append(head);
    for (const g of gaps.slice(0, 3)) {
      const item = el('div', 'gap-item');
      item.dataset.gapId = g.id;
      item.append(
        el('div', 'gap-topic', g.topic || '知识点复验'),
        el('div', 'gap-detail', g.detail || ''),
        el('div', 'gap-meta', `${g.moduleId} · 计划复验 ${g.dueOn || ''}`),
      );
      const acts = el('div', 'gap-actions');
      const go = el('button', 'btn btn-brass', '去自测');
      go.type = 'button'; go.style.height = '28px'; go.style.fontSize = '12.5px';
      go.onclick = () => onOpenExam?.(g.moduleId, g.topic);
      const snooze = el('button', 'btn btn-ghost', '延后 7 天');
      snooze.type = 'button'; snooze.style.height = '28px'; snooze.style.fontSize = '12.5px';
      snooze.onclick = async () => {
        snooze.disabled = true;
        try {
          const nextDue = new Date(Date.now() + 7 * 86400_000);
          const dueOn = `${nextDue.getFullYear()}-${String(nextDue.getMonth() + 1).padStart(2, '0')}-${String(nextDue.getDate()).padStart(2, '0')}`;
          await updateGapReminder(g.moduleId, g.id, { expectedVersion: g.version, action: 'snooze', dueOn });
          onToast?.('已延后 7 天提醒');
          onRefresh?.();
        } catch (e) { onToast?.(e.message || '操作失败'); snooze.disabled = false; }
      };
      const dismiss = el('button', 'btn btn-ghost', '忽略');
      dismiss.type = 'button'; dismiss.style.height = '28px'; dismiss.style.fontSize = '12.5px';
      dismiss.onclick = async () => {
        dismiss.disabled = true;
        try {
          await updateGapReminder(g.moduleId, g.id, { expectedVersion: g.version, action: 'dismiss' });
          onToast?.('已忽略该复验提醒');
          onRefresh?.();
        } catch (e) { onToast?.(e.message || '操作失败'); dismiss.disabled = false; }
      };
      acts.append(go, snooze, dismiss);
      item.append(acts);
      side.append(item);
    }
  }

  const engHead = el('h3', 'desk-side-title');
  engHead.append(el('span', '', '本地推理引擎'));
  if (onOpenWeekly) {
    const wLink = el('button', 'resume-more', '本周回顾 ›');
    wLink.type = 'button'; wLink.style.marginTop = '0';
    wLink.onclick = onOpenWeekly;
    engHead.append(wLink);
  }
  side.append(engHead);

  const ENGINE_NAMES = { codex: 'Codex', claude: 'Claude Code', agy: 'AGY（私域）' };
  const engines = Array.isArray(state.engines) && state.engines.length
    ? state.engines
    : [{ id: state.provider || 'codex', label: ENGINE_NAMES[state.provider] || 'Codex', installed: true, auth: 'ready' }];

  for (const eng of engines) {
    const row = el('div', 'engine-row');
    row.append(el('span', '', ENGINE_NAMES[eng.id] || eng.label || eng.id));
    const ok = eng.installed && eng.auth === 'ready';
    const label = !eng.installed ? '未安装' : eng.auth === 'ready' ? '就绪' : eng.auth === 'unauthenticated' ? '未登录' : '待验证';
    const tag = el('span', ok ? 'engine-tag is-ok' : 'engine-tag is-warn', label);
    if (eng.reason) tag.title = eng.reason;
    row.append(tag);
    side.append(row);
  }
  return side;
}

export function renderDeskHome(container, {
  state, busy, onSelectModule, onBrowseRead, onOpenRoute, onOpenExam,
  onNewModule, onImportModule, onOpenWeekly, onRefresh, onToast,
}) {
  const receiptText = typeof state.receipt === 'string' ? state.receipt.trim() : '';
  const changeKey = JSON.stringify([state.receiptChange, state.receiptUpdates, state.receiptPendingMemory ?? null]);
  const prevDetails = container.querySelector('details.receipt-card');
  const savedDetails = prevDetails?.dataset.receiptKey === receiptText ? prevDetails : null;
  const prevChanges = container.querySelector('.close-changes');
  const savedChanges = prevChanges?.dataset.key === changeKey ? prevChanges : null;

  container.textContent = '';
  const wrap = el('div', 'lobby-wrap');

  // Top Header Row
  const headRow = el('div', 'home-head');
  const headLeft = el('div');
  headLeft.append(el('h1', 'home-title', '我的书桌'), el('p', 'home-date', formatToday()));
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
  if (state.resumeCard && typeof state.resumeCard === 'object' && state.resumeCard.moduleId) {
    const heroGrid = el('div', 'home-hero-grid');
    heroGrid.append(
      buildResumeCard(state.resumeCard, { busy, onSelectModule, onBrowseRead, onOpenRoute, onOpenExam }),
      buildSideCard(state, { onOpenExam, onOpenWeekly, onRefresh, onToast }),
    );
    wrap.append(heroGrid);
  } else if (modules.length) {
    wrap.append(buildSideCard(state, { onOpenExam, onOpenWeekly, onRefresh, onToast }));
  }

  const secHead = el('div', 'lobby-section-label');
  secHead.append(el('span', '', '全部模块'), el('span', '', String(modules.length)));
  wrap.append(secHead);

  if (!modules.length) {
    const empty = el('div', 'empty-state', '书桌还是空的。先立一条清晰主线，不建无头收藏夹——选一个配方开始：');
    wrap.append(empty);
    const grid = el('div', 'onboard-grid');
    for (const r of ONBOARD_RECIPES) {
      const card = el('button', 'onboard-card');
      card.type = 'button'; card.dataset.recipe = r.recipe;
      card.append(el('b', '', r.title), el('span', '', r.desc));
      card.onclick = () => onNewModule?.(r.recipe);
      grid.append(card);
    }
    wrap.append(grid);
    container.append(wrap);
    return;
  }

  const list = el('div', 'module-list');
  for (const mod of modules) {
    const card = el('button', 'module-card');
    card.type = 'button';
    card.disabled = busy;
    card.dataset.moduleId = mod.id;
    if (mod.locked) card.dataset.locked = 'true';
    if (mod.live) card.dataset.live = 'true';

    const top = el('div', 'module-card-top');
    const nameEl = el('span', 'module-name');
    if (mod.live) nameEl.append(el('span', 'module-live-dot'));
    nameEl.append(document.createTextNode(mod.name || mod.id));
    if (mod.locked) nameEl.insertAdjacentHTML('beforeend', LOCK_SVG);

    const metaText = mod.live ? '保活中' : mod.locked ? '私域' : '›';
    const metaEl = el('span', mod.live ? 'module-meta is-live' : 'module-meta', metaText);
    top.append(nameEl, metaEl);

    const statusText = mod.locked
      ? '私人谈话 · 内容不在大厅显示'
      : cleanPrefix(mod.status, /^STATUS\s*:\s*/iu) || '点击进入开始';
    const statusEl = el('span', 'module-status', statusText);

    const foot = el('div', 'module-foot');
    if (mod.recipe && RECIPE_LABELS[mod.recipe]) foot.append(el('span', 'recipe-pill', RECIPE_LABELS[mod.recipe]));
    if (mod.engine) foot.append(el('span', 'recipe-pill', mod.engine === 'claude' ? 'Claude Code' : 'Codex'));
    if (mod.evolvePaused) foot.append(el('span', 'recipe-pill', '自动复盘已暂停'));

    card.append(top, statusEl);
    if (foot.childElementCount) card.append(foot);
    card.addEventListener('click', () => onSelectModule(mod.id));
    list.append(card);
  }
  wrap.append(list);

  const hint = el('div', 'lobby-foothint');
  for (const [k, label] of [['↵', '继续上次'], ['↑↓', '选模块'], ['Ctrl K', '命令与文件']]) {
    const item = el('span');
    item.append(el('span', 'kbd', k), document.createTextNode(label));
    hint.append(item);
  }
  wrap.append(hint);
  container.append(wrap);
}
