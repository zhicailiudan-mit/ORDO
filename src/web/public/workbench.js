import { renderLedger } from './turn-details.js';

export function createWorkbench({ getState, submit, render, gate, auth, follow, fetchLedger }) {
  const $=id=>document.getElementById(id);
  const ledger=$('ledger-view'), content=$('content'), nav=$('view-tabs'), tools=$('tools-dialog'), main=$('main');
  const ledgerBtn=$('show-ledger'), streamBtn=$('show-stream'), openTools=$('tools-btn');
  let reviewing=false, scope='', toolScope='', controller, scroll=0;
  const theme=$('theme-btn');
  function setTheme(value) {
    document.documentElement.dataset.theme=value;
    theme.textContent=value==='dark'?'白纸':'暗底'; theme.setAttribute('aria-label','切换到'+theme.textContent+'主题');
    document.querySelector('meta[name=theme-color]').content=value==='dark'?'#10100f':'#f7f6f2';
  }
  const key='ordo.appearance';
  let themeName='dark';try{if(localStorage.getItem(key)==='light') themeName='light';}catch{}
  setTheme(themeName);theme.onclick=()=>{const v=document.documentElement.dataset.theme==='dark'?'light':'dark';setTheme(v);try{localStorage.setItem(key,v);}catch{}};
  const exam=s=>Boolean(s?.exam||s?.mode==='EXAM'||s?.examRequest);
  const eligible=s=>Boolean(s?.capabilities?.ledger && !exam(s) && !s.approval && !s.busy);
  const token=s=>s?.module+'|'+s?.closeRevision;
  let clock;
  const tick=()=>{
    const x=getState()?.exam;if(!x)return;
    const ms=x.startedAt+x.durationMs-Date.now();const sec=Math.ceil(Math.abs(ms)/1000);
    $('exam-clock').textContent=(ms < 0 ? '已超时 +' : '剩余 ')+[Math.floor(sec/60),sec%60].map(n=>String(n).padStart(2,'0')).join(':');
  };
  function hideLedger() {
    reviewing=false;controller?.abort();controller=null; ledger.hidden=true;ledger.replaceChildren();content.hidden=false;
  }
  function returnToStream() {
    if(!reviewing)return;
    hideLedger();render(); requestAnimationFrame(()=>{main.scrollTop=scroll;follow();streamBtn.focus({preventScroll:true});});
  }
  function findTurns(ids) {
    return [...content.querySelectorAll('.entry-user[data-turn-id]')].filter(n=>ids.includes(n.dataset.turnId)).map(n=>({
      label:n.dataset.turnLabel,go(){returnToStream();requestAnimationFrame(()=>{n.scrollIntoView({block:'start'});n.focus({preventScroll:true});follow();});}
    }));
  }
  async function openLedger() {
    const s=getState();if(!eligible(s)||reviewing)return;
    scroll=main.scrollTop; reviewing=true; const run=controller=new AbortController();
    ledger.textContent='正在读取回看…';render(); main.scrollTop=0;
    try {
      const data=await fetchLedger(s.module,s.closeRevision,run.signal);
      if(controller===run && reviewing && eligible(getState()) && token(getState())===token(s))renderLedger(ledger,data,findTurns);
    }catch(e){
      if(e.name==='AbortError'||controller!==run)return;
      if(e.status===401){auth(e.message);return;}
      ledger.textContent=e.message || '回看读取失败。';const retry=document.createElement('button');retry.type='button';retry.textContent='重试';
      retry.onclick=()=>{reviewing=false;void openLedger();};ledger.append(' ',retry);
    }
  }
  ledgerBtn.onclick=openLedger;streamBtn.onclick=returnToStream;
  $('tools-close').onclick=()=>tools.close();
  openTools.onclick=()=>{
    const s=getState();if(!s?.capabilities||gate())return;
    toolScope=token(s);const body=$('tools-body');body.replaceChildren();
    function action(label, command, confirmText=''){
      const b=document.createElement('button');b.type='button';b.className='btn btn-ghost';b.textContent=label;
      b.onclick=()=>{
        const now=getState();if(!now || token(now)!==toolScope || gate())return tools.close();
        if(confirmText && !window.confirm(confirmText))return;
        tools.close();void submit(typeof command==='function'?command():command);
      };body.append(b);return b;
    }
    if(s.exam||s.mode==='EXAM'){
      const topic=document.createElement('p');topic.textContent=s.exam?.topic||'闭卷考核进行中';body.append(topic);
      action('结束并评定','/exam end');
      action('放弃本场考核','/exam abort','放弃本次闭卷，不生成通过回执？');
    }else if(s.examRequest){
      action('取消考核','/exam abort');
    }else {
      action('查看模块简报','/brief'); if(s.capabilities.profile)action('查看个人近况','/profile');
      action('查看方法与待决意见','/evolve');
      if(s.capabilities.exam){
        const label=document.createElement('label'),input=document.createElement('input');
        label.textContent='闭卷主题（可选）';input.type='text';input.className='text-field';input.placeholder='例如：进程创建时的资源交接';
        input.maxLength=200;label.append(input);body.append(label);action('开始闭卷 · 30 分钟',()=>'/exam 30m '+input.value.trim());
      }
    }
    tools.showModal();
  };
  const sync=(state, paired)=>{
    const s=paired?state:null, next=token(s), can=eligible(s);
    $('exam-strip').hidden=!exam(s);$('exam-label').textContent=s?.examRequest?'待补本场考核范围':s?.exam?'闭卷 · '+(s.exam.topic||'当前断点'):'';
    if(s?.exam){tick();clock??=setInterval(tick,1000);}else{clearInterval(clock);clock=null;$('exam-clock').textContent='';}
    if(next!==scope || !can)hideLedger();
    scope=next;
    if(tools.open && (!s || next!==toolScope || gate()))tools.close();
    nav.hidden=!s?.capabilities?.ledger || exam(s);ledgerBtn.disabled=!can;
    streamBtn.setAttribute('aria-pressed',String(!reviewing)); ledgerBtn.setAttribute('aria-pressed',String(reviewing));
    ledger.hidden=!reviewing;content.hidden=reviewing;
    openTools.hidden=!s?.module || !s.capabilities;openTools.disabled=!!gate();
    return reviewing;
  };
  return {sync, get reviewing(){return reviewing;}};
}
