import { el } from './detail-ui.js';
import { drawCloseChanges } from './change-record.js';

const LOCK_SVG = '<svg class="module-lock" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>';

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

function buildResumeCard(rc, { busy, onSelectModule, onOpenRoute, onOpenExam }) {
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

  const titleText = String(rc.status || '').replace(/^STATUS\s*:\s*/iu, '').trim() || rc.name || rc.moduleId;
  card.append(el('h2', 'resume-title', titleText));

  const rows = [];
  if (rc.checkpoint && rc.checkpoint !== titleText) rows.push(['下一步', rc.checkpoint]);
  if (rc.goal && rc.goal !== titleText && rc.goal !== rc.checkpoint) rows.push(['目标', rc.goal]);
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

export function renderLobby(container, { state, busy, onSelectModule, onOpenRoute, onOpenExam }) {
  const receiptText = typeof state.receipt === 'string' ? state.receipt.trim() : '';
  const changeKey = JSON.stringify([state.receiptChange, state.receiptUpdates, state.receiptPendingMemory ?? null]);
  const prevDetails = container.querySelector('details.receipt-card');
  const savedDetails = prevDetails?.dataset.receiptKey === receiptText ? prevDetails : null;
  const prevChanges = container.querySelector('.close-changes');
  const savedChanges = prevChanges?.dataset.key === changeKey ? prevChanges : null;

  container.textContent = '';
  const wrap = el('div', 'lobby-wrap');
  wrap.append(el('p', 'lobby-date', formatToday()));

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

  if (state.resumeCard && typeof state.resumeCard === 'object' && state.resumeCard.moduleId) {
    wrap.append(buildResumeCard(state.resumeCard, { busy, onSelectModule, onOpenRoute, onOpenExam }));
  }

  const modules = Array.isArray(state.modules) ? state.modules : [];
  const head = el('div', 'lobby-section-label');
  head.append(el('span', '', '全部模块'), el('span', '', String(modules.length)));
  wrap.append(head);

  if (!modules.length) {
    wrap.append(el('div', 'empty-state', '当前工作区暂无可用模块。'));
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

    const nameEl = el('span', 'module-name');
    if (mod.live) nameEl.append(el('span', 'module-live-dot'));
    nameEl.append(document.createTextNode(mod.name || mod.id));
    if (mod.locked) nameEl.insertAdjacentHTML('beforeend', LOCK_SVG);

    const metaText = mod.live ? '保活中' : mod.locked ? '私域' : '›';
    const metaEl = el('span', mod.live ? 'module-meta is-live' : 'module-meta', metaText);

    const statusText = mod.locked
      ? '私人谈话 · 内容不在大厅显示'
      : String(mod.status || '').replace(/^STATUS\s*:\s*/iu, '').trim() || '点击进入开始';
    const statusEl = el('span', 'module-status', statusText);

    card.append(nameEl, metaEl, statusEl);
    card.addEventListener('click', () => onSelectModule(mod.id));
    list.append(card);
  }
  wrap.append(list);

  const hint = el('div', 'lobby-foothint');
  for (const [k, label] of [['↵', '继续上次'], ['↑↓', '选模块'], ['Ctrl K', '所有命令']]) {
    const item = el('span');
    item.append(el('span', 'kbd', k), document.createTextNode(label));
    hint.append(item);
  }
  wrap.append(hint);
  container.append(wrap);
}
