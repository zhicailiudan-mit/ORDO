import {drawMethods,changeHeadline} from './change-record.js';
import {drawRoute} from './learning-route.js';
import {fetchGoal,fetchLedger} from './api.js';
import {button,el,locked} from './detail-ui.js';

export function createWorkbench({getState,submit,putDraft,render,gate,auth,follow}) {
  const $=id=>document.getElementById(id), main=$('main'), content=$('content');
  const views={route:$('route-view'),methods:$('method-view')}, nav=$('view-tabs'),stream=$('show-stream'),route=$('show-route');
  const methods=$('methods-btn'), change=$('latest-change'), test=$('exam-btn'), profile=$('profile-btn'), examDialog=$('exam-dialog');
  let view='',scope='',ctl,clock,scroll=0,release=()=>{},choices=null,choiceModule,examScope='';
  const token=s=>s?.module+'|'+s?.closeRevision;
  const valid=(s,k)=>Boolean(s?.module && !locked(s) && !s.approval && s.capabilities?.[k==='route'?'goalMap':'ledger']);
  const theme=$('theme-btn'),key='ordo.appearance';
  function setTheme(value){
    document.documentElement.dataset.theme=value;theme.textContent=value==='dark'?'白纸':'暗底';
    theme.setAttribute('aria-label','切换到'+theme.textContent+'主题');
    document.querySelector('meta[name=theme-color]').content=value==='dark'?'#10100f':'#f7f6f2';
  }
  let initial='dark';try{if(localStorage.getItem(key)==='light')initial='light';}catch{}setTheme(initial);
  theme.onclick=()=>{const v=document.documentElement.dataset.theme==='dark'?'light':'dark';setTheme(v);try{localStorage.setItem(key,v);}catch{}};
  function hide(){
    view='';ctl?.abort();ctl=null;release();release=()=>{};
    for(const root of Object.values(views)){root.hidden=true;root.replaceChildren();}
    content.hidden=false;
  }
  function back(focus=true){
    if(!view)return;
    hide();render();requestAnimationFrame(()=>{main.scrollTop=scroll;follow();if(focus)stream.focus({preventScroll:true});});
  }
  function findTurns(ids){
    return [...content.querySelectorAll('.entry-user[data-turn-id]')].filter(n=>ids.includes(n.dataset.turnId)).map(n=>({
      label:n.dataset.turnLabel,go(){back(false);requestAnimationFrame(()=>{n.scrollIntoView({block:'start'});n.focus({preventScroll:true});follow();});}
    }));
  }
  async function open(v,retry=false){
    const s=getState();if(!valid(s,v)||view===v&&!retry)return;
    if(!view)scroll=main.scrollTop;hide();view=v;const run=ctl=new AbortController(),root=views[v];
    root.textContent=v==='route'?'正在读取模块目标…':'正在读取方法修订…';render();main.scrollTop=0;
    try{
      const data=await (v==='route'?fetchGoal:fetchLedger)(s.module,s.closeRevision,run.signal);
      if(ctl!==run||!valid(getState(),v)||token(getState())!==token(s))return;
      if(v==='route')release=drawRoute(root,data,choices,{
        draft:text=>{back(false);putDraft(text);},
        exam:s.capabilities.exam?(topic=>{back(false);openExam(topic);}):null,
      });
      else drawMethods(root,data.methods,findTurns,()=>{back(false);if(!gate())submit('/evolve');});
    }catch(e){
      if(ctl!==run||e.name==='AbortError')return;if(e.status===401)return auth(e.message);
      root.replaceChildren(el('p','',e.message||'读取失败。'),button('重新读取',()=>open(v,true),'btn btn-ghost'));
    }
  }
  stream.onclick=()=>back();route.onclick=()=>open('route');methods.onclick=()=>{
    if(getState()?.capabilities?.ledger)return open('methods');
    if(getState()?.capabilities?.profile && !gate())submit('/evolve');
  };change.onclick=()=>open('methods');
  profile.onclick=()=>{if(!gate())submit('/profile');};
  const now=()=>{const x=getState()?.exam;if(!x)return;const ms=x.startedAt+x.durationMs-Date.now(),sec=Math.ceil(Math.abs(ms)/1000);
    $('exam-clock').textContent=(ms<0?'已超时 +':'剩余 ')+[Math.floor(sec/60),sec%60].map(n=>String(n).padStart(2,'0')).join(':');};
  function openExam(topic=''){
    const s=getState();if(gate()||!s.capabilities?.exam)return;
    examScope=token(s);const body=$('exam-body');body.replaceChildren();
    function action(title,cmd,confirmText=''){
      body.append(button(title,()=>{if(token(getState())!==examScope || gate())return examDialog.close();
        if(confirmText&&!window.confirm(confirmText))return;examDialog.close();submit(typeof cmd==='string'?cmd:cmd());},'btn btn-ghost'));
    }
    if(s.exam){body.append(el('p','',s.exam.topic||'按当前断点自测'));action('结束并评定','/exam end');action('放弃本场自测','/exam abort','放弃本场自测，不生成回执？');}
    else if(s.examRequest)action('取消待定自测','/exam abort');
    else {const label=el('label','','本次考什么？'),input=el('input','text-field');input.maxLength=200;input.placeholder='不填则按当前断点出题';input.value=topic;
      label.append(input);body.append(label);action('开始 30 分钟闭卷',()=>'/exam 30m '+input.value.trim());}
    examDialog.showModal();
  }
  test.onclick=()=>openExam();$('exam-close').onclick=()=>examDialog.close();
  const sync=(state,paired)=>{
    const s=paired?state:null,next=token(s),exam=locked(s),caps=s?.capabilities;
    if(next!==scope)hide();
    if(choiceModule!==s?.module){choiceModule=s?.module;choices={stage:null,selected:null,here:null,parked:new Set()};}
    if(view&&!valid(s,view))hide();scope=next;
    if(examDialog.open&&(next!==examScope||gate()))examDialog.close();
    $('exam-strip').hidden=!exam;$('exam-label').textContent=s?.examRequest?'待补本场考核范围':s?.exam?'闭卷 · '+(s.exam.topic||'当前断点'):'';
    if(s?.exam){now();clock??=setInterval(now,1000);}else{clearInterval(clock);clock=null;$('exam-clock').textContent='';}
    nav.hidden=!s?.module || !caps || exam || (!caps.goalMap && !view);
    route.hidden=!caps?.goalMap;route.disabled=!valid(s,'route');route.setAttribute('aria-pressed',String(view==='route'));
    stream.setAttribute('aria-pressed',String(!view));
    methods.hidden=!s?.module||(!caps?.ledger && !caps?.profile)||exam||!!s.latestChange;
    methods.textContent=caps?.ledger?'方法变化':'方法建议';methods.disabled=caps?.ledger?!valid(s,'methods'):!!gate();
    const latest=valid(s,'methods')?s.latestChange:null;
    change.hidden=!latest || !!view;if(latest){const label=latest.status==='待征询'?'有一项方法建议':'最近的方法变化';change.textContent=label+' · '+changeHeadline(latest)+'  ›';}
    if(view==='methods' && nav.hidden && s?.module){nav.hidden=false;route.hidden=!caps?.goalMap;}
    profile.hidden=!s?.module || !caps?.profile || exam;profile.disabled=!!gate();
    test.hidden=!s?.module||!caps?.exam;test.disabled=!!gate();test.textContent=exam?'本场自测':'闭卷自测';
    views.route.hidden=view!=='route';views.methods.hidden=view!=='methods';content.hidden=!!view;return !!view;
  };
  return {sync,get reviewing(){return !!view;}};
}
