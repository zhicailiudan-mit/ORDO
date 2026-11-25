const tag = (name, cls, text) => {
  const e = document.createElement(name);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

export function makeBasis(basis) {
  const box = tag('div', 'basis-box'), toggle = tag('button', 'basis-toggle'), panel = tag('div', 'basis-panel');
  toggle.type = 'button'; toggle.setAttribute('aria-expanded', 'false');
  panel.hidden = true;
  const delivered = [...basis.skills.map(s => s.id + (s.version ? ' · ' + s.version : '')),
    ...basis.attachments.map(a => '随问附件 · ' + a)];
  toggle.textContent = '▸ 核对依据 · 已交付 ' + delivered.length + (basis.indexed ? ' / 仅登记 ' + basis.indexed.length : '');
  let anchor;
  function close() {
    if (panel.hidden) return;
    panel.hidden = true;
    toggle.textContent = toggle.textContent.replace('▾', '▸'); toggle.setAttribute('aria-expanded','false');
    toggle.focus({preventScroll:true});
    const main = box.closest('main');
    if (main && anchor != null) main.scrollTop += toggle.getBoundingClientRect().top - anchor;
    box.dispatchEvent(new CustomEvent('ordo-details',{bubbles:true,detail:false}));
  }
  const list = (heading, values, empty) => {
    const section = tag('section', 'basis-group'); section.append(tag('h3', '', heading));
    if (values?.length) values.forEach(s => section.append(tag('div','basis-row',s)));
    else section.append(tag('p', 'basis-empty', empty));
    return section;
  };
  toggle.onclick = () => {
    if (!panel.hidden) return close();
    anchor = toggle.getBoundingClientRect().top;
    if (!panel.childNodes.length) {
      if(basis.context?.length)panel.append(list('本轮会话挂载',basis.context,''));
      panel.append(list('本轮已交付', delivered, '没有已记录的 Skill 或附件。'),
        list('仅登记 · 没有读取回执', basis.indexed, basis.indexed ? '没有其他登记项。' : '这一轮没有保存索引快照。'));
      const back = tag('button','basis-close','收起依据 ↑'); back.type='button'; back.onclick=close; panel.append(back);
    }
    box.dispatchEvent(new CustomEvent('ordo-details',{bubbles:true,detail:true}));
    panel.hidden = false; toggle.textContent = toggle.textContent.replace('▸', '▾'); toggle.setAttribute('aria-expanded','true');
  };
  box.onkeydown = e => {if (e.key==='Escape' && !panel.hidden){e.stopPropagation();close();}};
  box.append(toggle,panel); return box;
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

export function renderLedger(root, data, findTurns) {
  root.replaceChildren(tag('span','intro-kicker','REVIEW'), tag('h1','ledger-title','回看'));
  const section=(heading,items,build,empty) => {
    const box=tag('section','ledger-section'); box.append(tag('h2','',heading));
    if(items.length) items.forEach(item=>box.append(build(item))); else box.append(tag('p','basis-empty',empty));
    root.append(box);
  };
  function entry(title,state,detail,source) {
    const record=tag('details','ledger-record'), summary=tag('summary');
    summary.append(tag('span','ledger-name',title),tag('span','ledger-state',state)); record.append(summary);
    if(detail) record.append(tag('p','ledger-detail',detail));
    if(source) record.append(tag('small','ledger-source',source));
    return record;
  }
  section('本人的验证',data.evidence,e=>entry(e.topic,e.kind,e.detail,[e.at,e.source].filter(Boolean).join(' · ')),'还没有闭卷通过或缺口记录。');
  section('方法变化',data.methods,m=>{
    const r=entry(m.file,m.status,m.reason,m.at);
    for(const [label,v] of [['改前',m.before],['改后',m.after]]) if(v) r.append(tag('h3','',label),tag('pre','ledger-diff',v));
    if(m.expected) r.append(tag('h3','','下次要观察什么'),tag('p','ledger-detail',m.expected));
    if(m.observation) r.append(tag('h3','','后续观察'),tag('p','ledger-detail',m.observation));
    for(const t of findTurns(m.turnIds || [])) {const b=tag('button','source-ref','↳ 回到第 '+t.label+' 轮');b.type='button';b.onclick=t.go;r.append(b);}
    return r;
  },'还没有已记录的方法变化。');
}
