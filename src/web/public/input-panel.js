import {fetchInput} from './api.js';
import {el,part,button} from './detail-ui.js';

// A disclosure is bound to a particular mount and committed turn, never to the latest prompt.
export function inputPanel(entry,state) {
  const wrap=el('div','basis-box'),toggle=button('本轮输入',open,'basis-toggle');
  const body=el('section','basis-panel input-record');body.hidden=true;
  toggle.setAttribute('aria-expanded','false');let request,top;
  function close(){
    request?.abort();request=null;body.hidden=true;body.replaceChildren();toggle.setAttribute('aria-expanded','false');
    toggle.focus({preventScroll:true});const main=wrap.closest('main');if(main)main.scrollTop+=toggle.getBoundingClientRect().top-top;
    wrap.dispatchEvent(new CustomEvent('ordo-details',{bubbles:true,detail:false}));
  }
  function noOriginal(){
    body.append(el('p','','这轮没有可查看的输入原文。不会用现在的文件还原。'));
    const b=entry.basis;
    if(!b)return;
    const d=el('details');d.append(el('summary','','这轮留下了哪些投递记录？'));
    const values=[...(b.context||[]),...b.skills.map(s=>s.id+' · '+s.version),...b.attachments.map(a=>'附件 · '+a)];
    if(values.length)d.append(part('已记录',values.join('\n')));
    if(b.indexed?.length)d.append(part('仅登记 · 无读取回执',b.indexed.join('\n')));
    if(values.length || b.indexed?.length)body.append(d);
  }
  function show(data){
    const ctxt=data.context;
    if(ctxt){
      const labels={initial:'开场时发给 Agent 的上下文',updated:'本轮更新后的上下文',inherited:'沿用的上下文 · 本轮没有重发'};
      const d=el('details','input-context');d.open=ctxt.state!=='inherited';
      const pre=el('pre','',ctxt.text);pre.tabIndex=0;pre.setAttribute('aria-label','实际会话上下文');
      d.append(el('summary','',labels[ctxt.state]||'会话上下文'),pre);
      if(ctxt.truncated)d.append(el('small','','达到展示上限，以上为节选。'));
      body.append(d);
    }
    if(data.tools?.length){
      const d=el('details','available-tools');d.append(el('summary','','可调用的工具 · '+data.tools.length),
        el('pre','',data.tools.join('\n')));body.append(d);
    }
    for(const [i,event] of data.events.entries()){
      const p=part((i+1)+' · '+event.label,event.text);
      if(event.truncated)p.append(el('small','','内容过长，仅展示已保留片段。'));body.append(p);
    }
    if(data.omitted)body.append(el('p','','另有 '+data.omitted+' 项未保留。'));
  }
  async function open(){
    if(!body.hidden)return close();
    top=toggle.getBoundingClientRect().top;body.hidden=false;toggle.setAttribute('aria-expanded','true');
    wrap.dispatchEvent(new CustomEvent('ordo-details',{bubbles:true,detail:true}));
    if(!state.capabilities?.input){noOriginal();body.append(button('收起 ↑',close,'basis-close'));return;}
    body.textContent='正在读取这轮的发送记录…';const ctl=request=new AbortController();
    try{
      const data=await fetchInput(state.module,state.closeRevision,entry.turnId,ctl.signal);
      if(request!==ctl||!wrap.isConnected)return;body.replaceChildren();show(data);
    }catch(e){
      if(request!==ctl||!wrap.isConnected)return;body.replaceChildren();
      if(e.status===401){wrap.dispatchEvent(new CustomEvent('ordo-auth-required',{bubbles:true,detail:{message:e.message}}));return;}
      if(e.status===404)noOriginal();
      else body.append(el('p','',e.status===409?'这轮输入已不可查看。':e.message||'本轮输入读取失败。'));
    }
    body.append(button('收起 ↑',close,'basis-close'));
  }
  wrap.onkeydown=e=>{if(e.key==='Escape'&&!body.hidden){e.stopPropagation();close();}};
  wrap.append(toggle,body);return wrap;
}
