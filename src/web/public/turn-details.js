const tag = (name, cls, text) => {
  const e = document.createElement(name);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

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
