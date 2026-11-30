import { getMemoryWorkbench } from './api-v1.js';
import { el, button } from './detail-ui.js';
import { showReviewSource } from './review-dialog.js';

export function renderMemoryLens(root,{moduleId,onLayer,onReview}) {
  const ctl=new AbortController(); let run;
  async function load() {
    run?.abort(); const request=run=new AbortController();
    try {
      const data=await getMemoryWorkbench(moduleId,request.signal);
      if(ctl.signal.aborted || request.signal.aborted)return;
      const head=el('header','memory-lens-head');
      head.append(el('h2','','留给下一次的判断'));
      const ladder=el('nav','memory-index');ladder.setAttribute('aria-label','记忆层级');
      for(const [id,title,note] of [['state','断点','正在做什么'],['memory','热核','怎样做判断'],['topics','专题','需要时再深入'],['global','全局','跨领域可复用']]) {
        const b=button('',()=>onLayer(id)); b.append(el('strong','',title),el('small','',note));ladder.append(b);
      }
      root.replaceChildren(head,ladder);
      if(data.pending) {
        const pending=el('section','memory-pending');
        pending.append(el('span','memory-label','待你确认'),el('p','',data.pending.reason),button('核对提案',onReview,'btn btn-ghost is-sm'));
        root.append(pending);
      }
      let total=0;
      for(const layer of data.layers) {
        const group=el('section','memory-rule-group');
        const top=el('div','studio-head');
        top.append(el('h3','',layer.scope==='global'?'跨领域原则':'本模块的做法'),button('查看正本',()=>onLayer(layer.scope==='global'?'global':'memory'),'ghost-btn'));
        group.append(top);
        for(const [i,rule] of layer.rules.entries()) {
          total++;const article=el('article','memory-rule');
          article.append(el('span','memory-rule-number',String(i+1).padStart(2,'0')),el('p','memory-when',rule.when),
            el('p','memory-structure',rule.structure),el('p','memory-boundary',rule.whenNot));
          const sources=el('details','memory-evidence');
          sources.append(el('summary','',rule.provenance==='batch'?'整次整理依据 · 旧回执未逐条关联':rule.evidence.length?'从哪些经历来 · '+rule.evidence.length:'来源未登记 · 存量或手动条目'));
          for(const ref of rule.evidence) {
            const quote=el('blockquote','');quote.append(el('small','',ref.moduleId+' · '+({user:'本人',assistant:'Agent',memory:'已有记忆'}[ref.kind])),el('p','',ref.quote));
            if(ref.turnId)quote.append(button('查看这场问答',()=>showReviewSource(root,{label:'记忆依据 · '+ref.moduleId,moduleId:ref.moduleId,source:{key:'sessions/active.jsonl',id:ref.turnId}},ctl.signal),'route-link'));
            sources.append(quote);
          }
          article.append(sources);group.append(article);
        }
        if(layer.rawNotes.length) {
          const raw=el('details','memory-raw');raw.append(el('summary','',`未结构化条目 · ${layer.rawNotes.length}`));
          const list=el('ul');for(const note of layer.rawNotes)list.append(el('li','',note.text+(note.truncated?'…':'')));
          raw.append(list);group.append(raw);
        }
        if(!layer.rules.length && !layer.rawNotes.length)group.append(el('p','studio-sub','尚无已保存的规则'));
        root.append(group);
      }
      if(!total)root.append(el('p','memory-note','有依据的可复用做法会在普通对话中整理；原话仍留在各自场次。'));
      const incomplete=data.closures.filter(c=>c.status==='incomplete'||c.status==='closing');
      if(incomplete.length) {
        const status=el('details','memory-status');status.append(el('summary','',`未完成的收尾 · ${incomplete.length}`));
        for(const c of incomplete)status.append(el('p','',`${c.count} 轮 · ${c.issue || '旧回执未记录失败原因；原话保留，未自动重试。'}`));
        root.append(status);
      }
    } catch(e) {
      if(!ctl.signal.aborted && e.name!=='AbortError')root.replaceChildren(el('p','panel-error',e.message),button('重试',load,'ghost-btn'));
    }
  }
  root.textContent='读取记忆工作集…';void load();
  document.addEventListener('ordo:assets-changed',load,{signal:ctl.signal});
  return ()=>{ctl.abort();run?.abort();};
}
