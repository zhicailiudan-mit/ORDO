import { hasLearningTarget } from './exam-sheet.js';

const tag = (name, cls, text) => {
  const e = document.createElement(name);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

const cleanPrefix = (v, re) => String(v || '').replace(re, '').trim();

export function drawLearningFocus(node, state) {
  const t = !state.exam && !state.examRequest && state.mode !== 'EXAM' && !state.approval && hasLearningTarget(state.learningTarget)
    ? state.learningTarget : null;
  node.hidden = !t;
  if (!t) {
    if (node.dataset.key) { node.replaceChildren(); node.dataset.key = ''; }
    return;
  }
  const key = JSON.stringify([state.module, t.ability, t.criterion, t.boundary]);
  if (key === node.dataset.key) return;
  node.dataset.key = key;
  node.open = true;
  node.replaceChildren();
  const summary = tag('summary', 'learning-focus-head');
  summary.append(tag('span', 'learning-focus-tag', '当前一步'), tag('span', 'learning-focus-brief', t.ability));
  const list = tag('dl', 'learning-focus-list');
  for (const [cls, label, value] of [
    ['is-ability', '接下来自己能做什么', t.ability],
    ['is-criterion', '怎样看结果', t.criterion],
    ['is-boundary', '哪些先放一放', t.boundary],
  ]) {
    const row = tag('div', 'learning-focus-row ' + cls);
    row.append(tag('dt', '', label), tag('dd', '', value));
    list.append(row);
  }
  node.append(summary, list);
}

export function drawBrief(section, state) {
  const brief = state.brief;
  section.hidden = !brief || state.exam || state.examRequest || state.mode === 'EXAM';
  if (section.hidden) { section.replaceChildren(); section.dataset.key = ''; return; }
  const nextAct = cleanPrefix(brief.nextAction || brief.checkpoint, /^(?:下一步|NEXT)\s*[:：]\s*/iu);
  const title = cleanPrefix(brief.title || brief.status, /^STATUS\s*:\s*/iu);
  const goal = cleanPrefix(brief.goalLabel || brief.goal, /^(?:方向|目标|GOAL)\s*[:：]\s*/iu);
  const key = JSON.stringify([state.module, nextAct, title, goal]);
  if (key === section.dataset.key) return;
  section.dataset.key = key;
  section.replaceChildren();
  const meta = tag('div', 'intro-meta');
  const seen = new Set();
  for (const [label, clean] of [['断点', nextAct], ['当前', title], ['目标', goal]]) {
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    const item = tag('span');
    item.append(tag('span', 'intro-label', label), document.createTextNode(clean));
    meta.append(item);
    if (seen.size >= 2) break;
  }
  section.hidden = !seen.size;
  if (seen.size) section.append(meta);
}

function questionPreview(node) {
  const text = (node.dataset.questionText || node.textContent || '').replace(/\s+/gu, ' ').trim();
  return text.length > 26 ? text.slice(0, 26) + '…' : text;
}

export function bindRuler(nav, main, tipEl) {
  const table = new Map();
  let scope, ids = '', queued = false;

  function hideTip() {
    if (tipEl) tipEl.classList.remove('is-on');
  }

  function showTip(btn, label, preview) {
    if (!tipEl) return;
    tipEl.textContent = '';
    tipEl.append(tag('span', 'ruler-tip-num', label), document.createTextNode(preview || `第 ${label} 轮`));
    const stageRect = nav.parentElement.getBoundingClientRect();
    const rect = btn.getBoundingClientRect();
    tipEl.style.top = `${Math.round(rect.top - stageRect.top + rect.height / 2)}px`;
    tipEl.classList.add('is-on');
  }

  function mark() {
    queued = false;
    const top = main.getBoundingClientRect().top + 88;
    let selected = null;
    for (const v of table.values()) {
      if (selected && v.node.getBoundingClientRect().top > top) break;
      selected = v;
    }
    if (main.scrollTop + main.clientHeight >= main.scrollHeight - 8 && table.size) {
      selected = [...table.values()].at(-1);
    }
    for (const v of table.values()) v.btn.setAttribute('aria-current', String(v === selected));
  }

  main.addEventListener('scroll', () => {
    if (!nav.hidden && !queued) { queued = true; requestAnimationFrame(mark); }
  }, { passive: true });
  nav.addEventListener('mouseleave', hideTip);

  return (state, visible = true) => {
    const turns = visible && state?.module ? [...main.querySelectorAll('.entry-user[data-turn-id]')] : [];
    nav.hidden = !turns.length;
    if (nav.hidden) hideTip();
    const signature = turns.map(n => n.dataset.turnId).join('|');
    if (scope !== state?.closeRevision || ids !== signature || (turns.length && table.values().next().value?.node !== turns[0])) {
      scope = state?.closeRevision;
      ids = signature;
      table.clear();
      nav.replaceChildren();
      turns.forEach((node, idx) => {
        const key = node.dataset.turnId;
        const label = node.dataset.turnLabel || String(idx + 1).padStart(2, '0');
        const preview = questionPreview(node);
        const btn = tag('button', (idx + 1) % 5 === 0 ? 'turn-tick is-major' : 'turn-tick', label);
        btn.type = 'button';
        btn.setAttribute('aria-label', `转到第 ${label} 轮：${preview}`);
        btn.onmouseenter = () => showTip(btn, label, preview);
        btn.onfocus = () => showTip(btn, label, preview);
        btn.onblur = hideTip;
        btn.onclick = () => { node.scrollIntoView({ block: 'start', behavior: 'smooth' }); node.focus({ preventScroll: true }); mark(); };
        table.set(key, { node, btn });
        nav.append(btn);
      });
    }
    if (turns.length && !queued) { queued = true; requestAnimationFrame(mark); }
  };
}
