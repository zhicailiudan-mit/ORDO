import {el,button,part} from './detail-ui.js';
const SVG='http://www.w3.org/2000/svg';
const svg=tag=>document.createElementNS(SVG,tag);
const named=(node,text)=>[node?.label,text||node?.title].filter(Boolean).join(' · ');
const source=ref=>el('small','route-src',ref);

// A branch is membership in the goal, never an invented prerequisite or a score.
function wire(surface,hub,nodes,links){
  let scheduled=0;
  function draw(){
    scheduled=0;if(!surface.isConnected)return;
    const box=surface.getBoundingClientRect(),h=hub.getBoundingClientRect();
    links.replaceChildren();links.setAttribute('viewBox',`0 0 ${box.width} ${box.height}`);
    const x0=h.x-box.x+h.width/2,y0=h.bottom-box.y;
    for(const b of nodes){
      const r=b.getBoundingClientRect(),x1=r.x-box.x+r.width/2,y1=r.y-box.y;
      const p=svg('path'), target=x1<x0?-1:1;
      // Connections run down the centre gutter, then into the node's inward edge.
      const edge=target<0?r.right-box.x:r.left-box.x,cy=y1+r.height/2;
      p.setAttribute('d',`M${x0},${y0} V${cy-5} Q${x0},${cy} ${x0+target*4},${cy} H${edge}`);
      links.append(p);
    }
  }
  const refresh=()=>{if(!scheduled)scheduled=requestAnimationFrame(draw);};
  const observer=new ResizeObserver(refresh);observer.observe(surface);refresh();
  return ()=>{observer.disconnect();cancelAnimationFrame(scheduled);};
}
function excerpt(root,heading,lines){
  if(!lines?.length)return;
  const d=el('details','route-guidance'),ul=el('ul');d.append(el('summary','',heading));
  for(const x of lines){const li=el('li','',x.text);li.append(' ',source(x.ref));ul.append(li);}d.append(ul);root.append(d);return d;
}
export function drawRoute(root,map,choices,{draft,exam,preview=false}){
  root.replaceChildren();let disconnect=()=>{};
  if(!map?.stages?.length){root.append(el('h1','ledger-title','学习路线'),el('p','basis-empty','这份目标还没有可展开的路线。'));return ()=>{};}
  const stages=map.stages;
  const all=stages.flatMap(s=>[s,...s.topics]), find=id=>all.find(n=>n.id===id);
  const position=map.current?.nodeId,initial=choices.stage||choices.here||position;
  let stage=stages.find(s=>s.id===initial||s.topics.some(t=>t.id===initial))||stages[0];
  let selected=stage.topics.find(t=>t.id===(choices.selected||initial))||stage;
  const head=el('header','route-header');head.append(el('span','intro-kicker','GOAL / 学习路线'),el('h1','ledger-title',map.title||'学习路线'));
  if(map.purpose?.text){const p=el('p','route-purpose',map.purpose.text);p.append(' ',source(map.purpose.ref));head.append(p);}
  if(map.current?.text)head.append(el('p','route-lead','当前断点：'+map.current.text));
  const nav=el('nav','route-phase-map');nav.setAttribute('aria-label','目标阶段');
  function revealStage(){const active=nav.querySelector('[aria-pressed=true]');if(!active)return;
    const n=nav.getBoundingClientRect(),b=active.getBoundingClientRect();if(b.left<n.left||b.right>n.right)nav.scrollLeft+=b.left-n.left;}
  const navObserver=new ResizeObserver(revealStage);navObserver.observe(nav);
  const layout=el('div','route-layout'), branch=el('div','route-branches'),reader=el('article','route-reader');reader.tabIndex=-1;
  layout.append(branch,reader);root.append(head,nav,layout);
  const evidence=map.evidence||[], discussed=new Set((map.discussed||[]).map(x=>x.nodeId));
  const tagFor=n=>[choices.here===n.id?'我在这里':position===n.id?'当前断点':'',choices.parked.has(n.id)?'本场暂放':'',
    discussed.has(n.id)?'提问引用过':'',evidence.some(e=>e.nodeId===n.id && e.kind==='PASS')?'有关联通过回执':'',evidence.some(e=>e.nodeId===n.id && e.kind==='GAP')?'有关联缺口':''].filter(Boolean).join(' · ');
  function discuss(overview){
    const skip=all.filter(t=>choices.parked.has(t.id)).map(t=>t.title);
    const tail=skip.length?'本场先略过：'+skip.join('、')+'。':'';
    draft(overview?`我想先看「${stage.title}」（${stage.ref}）的全貌：先说清这部分在整体目标里的角色、几个关键部分之间是什么关系，以及眼下哪些细节可以先略过，先不布置动手任务。${tail}`:
      `我想从「${selected.title}」（${selected.ref}）开始。请结合模块目标，先帮我明确这一步我自己能动手做什么、怎样看结果、哪些先放一放，再顺着带我做。${tail}`);
  }
  function detail(){
    const n=selected;reader.replaceChildren();
    const locator=el('div','route-locator');locator.append(source(n.ref));
    if(!preview)locator.append(button(choices.here===n.id?'取消我的定位':'我现在看这里',()=>{choices.here=choices.here===n.id?null:n.id;repaint(true);},'route-link'));
    reader.append(locator,el('h2','',n.title));
    if(n===stage && stage.aim){const p=el('p','',stage.aim);p.append(' ',source(stage.aimRef));reader.append(p);}
    if(n!==stage)reader.append(el('p','route-parent','所属阶段：'+stage.title));
    const status=tagFor(n);if(status)reader.append(el('p','route-state',status));
    for(const e of evidence.filter(e=>e.nodeId===n.id))reader.append(part((e.kind==='PASS'?'闭卷通过':'已确认的缺口')+' · '+e.topic,'日期：'+e.at+'\n'+e.detail));
    excerpt(reader,'阶段验收',stage.criteria);
    excerpt(reader,'可以不深入什么',stage.limits);
    const actions=el('div','route-actions');
    if(draft && n!==stage)actions.append(button('从这点动手学 ↗',()=>discuss(false),'btn btn-primary'));
    if(draft)actions.append(button('先看全貌 ↗',()=>discuss(true),n===stage?'btn btn-primary':''));
    reader.append(actions);
    const foot=el('div','route-locator route-foot');
    if(!preview)foot.append(button(choices.parked.has(n.id)?'恢复本场学习':'本场先放一放',()=>{if(choices.parked.has(n.id))choices.parked.delete(n.id);else choices.parked.add(n.id);repaint(true);},'route-link'));
    if(exam && n.examTopic)foot.append(button('闭卷自测这点',()=>exam(n.examTopic),'route-link route-exam-link'));
    foot.append(button('↑ 回到图中',()=>{const b=branch.querySelector('[aria-pressed=true]')||branch.querySelector('.route-hub');b?.scrollIntoView({block:'center'});b?.focus({preventScroll:true});},'route-link route-back'));reader.append(foot);
  }
  function repaint(restore=false){
    disconnect();nav.replaceChildren();branch.replaceChildren();
    for(const [i,s] of stages.entries()){
      const b=button('',()=>{stage=s;selected=s;choices.stage=s.id;choices.selected=s.id;repaint();nav.querySelector('[aria-pressed=true]')?.focus({preventScroll:true});},'route-phase');
      const inStage=id=>id && (id===s.id||s.topics.some(t=>t.id===id));
      const local=evidence.filter(e=>inStage(e.nodeId));
      b.append(el('small','',s.label||String(i+1).padStart(2,'0')),el('span','',s.title));
      const markers=[inStage(choices.here)?'我在这里':inStage(position)?'当前断点':'',
        [s,...s.topics].some(n=>discussed.has(n.id))?'提问引用过':'',
        ...[['PASS','通过'],['GAP','缺口']].map(([kind,l])=>{const n=local.filter(e=>e.kind===kind).length;return n?n+' '+l:'';})].filter(Boolean);
      if(markers.length)b.append(el('small','route-state',markers.join(' · ')));
      b.dataset.selected=String(s===stage);b.setAttribute('aria-pressed',String(s===stage));nav.append(b);
    }
    const lines=svg('svg');lines.classList.add('route-links');lines.setAttribute('aria-hidden','true');
    const hub=button(named(stage),()=>{selected=stage;choices.selected=stage.id;repaint(true);},'route-hub');
    branch.append(lines,hub);const nodes=[];
    for(const t of stage.topics){
      const b=button('',()=>{selected=t;choices.selected=t.id;repaint(true);},'route-node');
      b.append(el('span','',t.title));const tag=tagFor(t);if(tag)b.append(el('small','',tag));
      b.dataset.selected=String(selected===t);b.setAttribute('aria-pressed',String(selected===t));branch.append(b);nodes.push(b);
    }
    detail();disconnect=wire(branch,hub,nodes,lines);
    if(restore){reader.focus({preventScroll:true});if(matchMedia('(max-width:649px)').matches)reader.scrollIntoView({block:'start'});}
    revealStage();
  }
  repaint();excerpt(root,'整个模块的取舍与边界',map.guidance);
  const unbound=evidence.filter(e=>!e.nodeId || !find(e.nodeId));if(unbound.length){
    const d=el('details','route-guidance');d.append(el('summary','','尚未定位到节点的凭据 · '+unbound.length));
    for(const e of unbound)d.append(part(e.kind+' · '+e.topic,e.detail),source(e.source));root.append(d);
  }
  if(map.truncated)root.append(el('small','route-src','图中展示部分目标，完整内容见 goal.md。'));
  return ()=>{disconnect();navObserver.disconnect();};
}
