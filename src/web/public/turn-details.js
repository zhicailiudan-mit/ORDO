import { hasLearningTarget } from './exam-sheet.js';

const tag = (name, cls, text) => {
  const e = document.createElement(name);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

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
  const name = state.modules?.find(m => m.id === state.module)?.name;
  const brief = state.brief;
  section.hidden = !brief || state.exam || state.examRequest || state.mode === 'EXAM';
  if (section.hidden) {section.replaceChildren(); section.dataset.key=''; return;}
  const key = JSON.stringify([state.module,name,brief]);
  if (key===section.dataset.key) return;
  section.dataset.key=key; section.replaceChildren();
  section.append(tag('span','intro-kicker','MODULE / ' + state.module),tag('h1','',name || state.module));
  const seen = new Set();
  for (const [label,value] of [['断点', brief.checkpoint],['状态', brief.status],['目标', brief.goal]]) {
    if (!value || seen.has(value)) continue;
    const row = tag('div','intro-row'); row.append(tag('span','intro-label',label),tag('span','',value)); section.append(row); seen.add(value);
  }
}

export function bindRuler(nav,main) {
  const table = new Map(); let scope, ids='', queued=false;
  function mark() {
    queued=false;
    const top=main.getBoundingClientRect().top+72; let selected;
    for (const v of table.values()) { if (selected && v.node.getBoundingClientRect().top>top) break; selected=v; }
    for(const v of table.values()) v.btn.setAttribute('aria-current',String(v===selected));
    if (selected) {
      const b=selected.btn,n=nav.getBoundingClientRect(), r=b.getBoundingClientRect();
      if(r.left<n.left+10 || r.right>n.right-10) nav.scrollLeft += r.left-n.left-nav.clientWidth/3;
    }
  }
  main.addEventListener('scroll',()=>{if(!nav.hidden&&!queued){queued=true;requestAnimationFrame(mark);}},{passive:true});
  return (state, visible=true) => {
    const turns=visible && state?.module ? [...main.querySelectorAll('.entry-user[data-turn-id]')] : [];
    nav.hidden=!turns.length;
    const signature=turns.map(n=>n.dataset.turnId).join('|');
    if(scope!==state?.closeRevision || ids!==signature || (turns.length && table.values().next().value?.node!==turns[0])) {
      scope=state?.closeRevision;ids=signature;table.clear();nav.replaceChildren();
      for(const node of turns) {
        const key=node.dataset.turnId, label=node.dataset.turnLabel;
        const btn=tag('button','turn-tick',label);btn.type='button';btn.setAttribute('aria-label','转到第 '+label+' 轮');
        btn.onclick=()=>{node.scrollIntoView({block:'start'});node.focus({preventScroll:true});mark();};
        table.set(key,{node,btn});nav.append(btn);
      }
    }
    if(turns.length && !queued){queued=true;requestAnimationFrame(mark);}
  };
}
