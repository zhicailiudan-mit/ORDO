import { getModuleDetail } from './api-v1.js';
import { button, el, locked } from './detail-ui.js';

const key = 'ordo.home.focusModule';
let pinnedId = '';
let detailRequest;
try { pinnedId = localStorage.getItem(key) || ''; } catch {}

export const cleanPrefix = (text, pattern) => String(text || '').replace(/^\*+\s*/u, '').replace(pattern, '')
  .replace(/^(?:阶段目标|最终目标)\s*[:：]\s*/iu, '').replace(/^\*+\s*/u, '').trim();

export function getHomeFocus(state) {
  if (locked(state)) return null;
  const pinned = state?.clientRole === 'desktop' && state.modules?.find(mod => mod.id === pinnedId && !mod.locked);
  const resume = state?.resumeCard;
  if (!pinned) return resume ? { ...resume, pinned: false } : null;
  if (resume?.moduleId === pinned.id) return { ...resume, pinned: true };
  return { moduleId: pinned.id, name: pinned.name, status: pinned.status, pinned: true, live: pinned.live, needsDetail: true };
}

function pickFocus(state, current, onFocusChange) {
  const mods = state.modules?.filter(mod => !mod.locked) ?? [];
  if (state.clientRole !== 'desktop' || !mods.length) return null;
  const select = el('select', 'focus-select');
  select.dataset.focusSelect = '';
  select.setAttribute('aria-label', '更换焦点');
  select.title = '总览焦点 · 不切换对话';
  const automatic = el('option', '', '自动跟随');
  automatic.value = '';
  select.append(automatic);
  for (const mod of mods) {
    const option = el('option', '', mod.name || mod.id);
    option.value = mod.id;
    select.append(option);
  }
  select.value = current?.pinned ? current.moduleId : '';
  select.onchange = () => {
    pinnedId = select.value;
    try { if (pinnedId) localStorage.setItem(key, pinnedId); else localStorage.removeItem(key); } catch {}
    onFocusChange?.();
  };
  return select;
}

function showCheckpoint(root, focus) {
  const title = cleanPrefix(focus.title || focus.status, /^STATUS\s*:\s*/iu);
  const summary = String(focus.summary || '').trim();
  root.replaceChildren();
  if (title && title !== focus.name) root.append(el('p', 'focus-checkpoint-title', title));
  if (summary && summary !== title) {
    const expanded = root.dataset.summaryExpanded === 'true';
    const note = el('p', 'resume-summary' + (expanded ? ' is-expanded' : ''), summary);
    root.append(note);
    if (summary.length > 96) {
      const more = button(expanded ? '收起摘要' : '展开摘要', () => {
        const open = note.classList.toggle('is-expanded');
        root.dataset.summaryExpanded = String(open);
        more.setAttribute('aria-expanded', String(open));
        more.textContent = open ? '收起摘要' : '展开摘要';
      }, 'resume-more');
      more.setAttribute('aria-expanded', String(expanded));
      root.append(more);
    }
  }
  const next = cleanPrefix(focus.nextAction || focus.checkpoint, /^(?:下一步|NEXT)\s*[:：]\s*/iu);
  const goal = cleanPrefix(focus.goalLabel || focus.goal, /^(?:方向|目标|GOAL)\s*[:：]\s*/iu);
  const rows = [];
  if (next && next !== title) rows.push(['下一步', next]);
  if (goal && goal !== title && goal !== next) rows.push(['目标', goal]);
  if (rows.length) {
    const facts = el('dl', 'resume-meta');
    for (const [label, value] of rows) facts.append(el('dt', '', label), el('dd', '', value));
    root.append(facts);
  } else if (!root.childElementCount) {
    root.append(el('p', 'studio-sub', '尚未记录下一步'));
  }
}

export function buildHomeFocus(state, focus, opts, expanded) {
  const card = el('section', 'resume-card');
  const header = el('div', 'focus-header');
  header.append(el('h2', '', '当前焦点'));
  const select = pickFocus(state, focus, opts.onFocusChange);
  if (select) header.append(select);
  card.append(header);
  if (!focus) {
    card.append(el('p', 'studio-sub focus-empty', '没有可续接的模块'));
    return card;
  }
  card.dataset.resumeModule = focus.moduleId;
  const identity = el('div', 'focus-identity');
  identity.append(el('h3', 'resume-title', focus.name || focus.moduleId));
  const status = focus.live
    ? focus.unsettledTurns > 0 ? `保活中 · ${focus.unsettledTurns} 轮未收尾` : '保活中'
    : focus.pinned ? '本人指定' : '上次断点';
  identity.append(el('span', focus.live ? 'focus-state is-live' : 'focus-state', status));
  card.append(identity);
  const checkpoint = el('div', 'focus-checkpoint');
  checkpoint.dataset.summaryExpanded = String(expanded);
  showCheckpoint(checkpoint, focus);
  card.append(checkpoint);

  const { busy, onSelectModule, onBrowseModule, onBrowseRead, onOpenRoute, onOpenExam } = opts;
  const actions = el('div', 'resume-actions');
  const browseFirst = Boolean(focus.pinned && !focus.live && onBrowseModule);
  const go = button(browseFirst ? '打开模块' : '继续讨论', () =>
    browseFirst ? onBrowseModule(focus.moduleId) : onSelectModule(focus.moduleId), 'btn btn-brass');
  go.disabled = busy;
  go.dataset.resumeAction = 'continue';
  go.append(el('kbd', 'kbd', '↵'));
  actions.append(go);
  function action(label, actionId, run, disabled = false) {
    const b = button(label, () => run(focus.moduleId), 'ghost-btn');
    b.disabled = disabled;
    b.dataset.resumeAction = actionId;
    actions.append(b);
    return b;
  }
  if (onBrowseRead) action('阅读资料', 'read', onBrowseRead);
  if (onOpenRoute && (focus.hasGoal || focus.needsDetail)) {
    const route = action('看路线', 'route', onOpenRoute, busy);
    route.hidden = !focus.hasGoal;
  }
  if (focus.canExam && onOpenExam) action('闭卷自测', 'exam', onOpenExam, busy);
  card.append(actions);
  if (focus.pinned && state.resumeCard?.live && state.resumeCard.moduleId !== focus.moduleId) {
    const parked = state.resumeCard;
    const resume = button('返回保活会话 · ' + parked.name, () => onSelectModule(parked.moduleId), 'focus-parked');
    resume.disabled = busy;
    card.append(resume);
  }

  if (focus.needsDetail && state.capabilities?.readResources) {
    const scope = state.workspaceRevision + ':' + focus.moduleId;
    if (detailRequest?.scope !== scope) {
      const pending = { scope, promise: getModuleDetail(focus.moduleId) };
      detailRequest = pending;
      pending.promise.catch(() => { if (detailRequest === pending) detailRequest = null; });
    }
    detailRequest.promise.then(detail => {
      if (!card.isConnected || detail.locked || detail.archivedAt || detail.id !== focus.moduleId) return;
      showCheckpoint(checkpoint, { ...focus, ...detail.checkpoint });
      const route = actions.querySelector('[data-resume-action="route"]');
      if (route) route.hidden = !detail.checkpoint?.goalRef;
    }).catch(() => {});
  }
  return card;
}
