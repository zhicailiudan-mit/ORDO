import { growthPanel } from './growth-panel.js';
import { el } from './detail-ui.js';
import { drawCloseChanges } from './change-record.js';
import { buildHomeFocus, getHomeFocus } from './home-focus.js';
import { buildModuleQuick } from './module-quick.js';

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

export function renderDeskHome(container, {
  state, busy, onSelectModule, onBrowseRead, onOpenRoute, onOpenExam,
  onNewModule, onImportModule, onBrowseModule, onHygiene, onFocusChange,
}) {
  const receiptText = typeof state.receipt === 'string' ? state.receipt.trim() : '';
  const changeKey = JSON.stringify([state.receiptChange, state.receiptUpdates, state.receiptPendingMemory ?? null]);
  const prevDetails = container.querySelector('details.receipt-card');
  const savedDetails = prevDetails?.dataset.receiptKey === receiptText ? prevDetails : null;
  const prevChanges = container.querySelector('.close-changes');
  const savedChanges = prevChanges?.dataset.key === changeKey ? prevChanges : null;

  const previousGrowth = container.querySelector('.growth-panel');
  const previousDirectory = container.querySelector('.module-directory');
  const prevFocus = container.querySelector('.resume-card');
  const active = document.activeElement;
  const resumeFilterFocus = previousDirectory?.querySelector('input') === active;
  const resumePickerFocus = prevFocus?.querySelector('select') === active;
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

  const followup = document.createDocumentFragment();
  const changes = savedChanges || drawCloseChanges(state);
  if (changes) {
    changes.dataset.key = changeKey;
    followup.append(changes);
  }

  if (receiptText) {
    if (savedDetails) {
      followup.append(savedDetails);
    } else {
      const details = el('details', 'receipt-card');
      details.dataset.receiptKey = receiptText;
      const summary = el('summary', 'receipt-summary');
      summary.append(el('span', 'receipt-headline', receiptSummaryLine(receiptText)), el('span', 'receipt-hint', '回执'));
      details.append(summary, el('pre', 'receipt-pre', receiptText));
      followup.append(details);
    }
  }

  const modules = state.modules ?? [];
  const focus = getHomeFocus(state);
  const desktop = state.clientRole === 'desktop';
  const quick = buildModuleQuick(modules, {
    desktop, focusId: focus?.moduleId, busy, previous: previousDirectory,
    onOpen: desktop && onBrowseModule ? onBrowseModule : onSelectModule,
  });
  const hero = el('div', 'home-hero-grid');
  if (desktop || focus) {
    hero.append(buildHomeFocus(state, focus, {
      busy, onSelectModule, onBrowseModule, onBrowseRead, onOpenRoute, onOpenExam, onFocusChange,
    }, prevFocus?.dataset.resumeModule === focus?.moduleId && prevFocus?.querySelector('.focus-checkpoint')?.dataset.summaryExpanded === 'true'));
  }
  hero.append(quick);
  hero.classList.toggle('is-single', hero.children.length === 1);
  wrap.append(hero, followup);
  if (desktop && state.capabilities?.readResources) {
    const key = state.workspaceRevision + ':' + formatToday();
    wrap.append(previousGrowth?.dataset.growthKey === key ? previousGrowth : growthPanel(key, onHygiene));
  }
  if (!modules.length && state.capabilities?.manage) {
    const grid = el('div', 'onboard-grid');
    for (const r of ONBOARD_RECIPES) {
      const card = el('button', 'onboard-card');
      card.type = 'button'; card.dataset.recipe = r.recipe;
      card.append(el('b', '', r.title), el('span', '', r.desc));
      card.onclick = () => onNewModule?.(r.recipe);
      grid.append(card);
    }
    wrap.append(grid);
  }
  container.append(wrap);
  if (resumePickerFocus) hero.querySelector('.focus-select')?.focus({ preventScroll: true });
  if (resumeFilterFocus) quick.querySelector('.module-search')?.focus({ preventScroll: true });
}
