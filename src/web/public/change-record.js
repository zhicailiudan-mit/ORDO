import {el,part,button} from './detail-ui.js';
const name=m=>m.file?.replace(/^skills\//u,'').replace(/\.md$/u,'')||'模块方法';
export const changeHeadline=m=>m.expected||m.after||m.reason||name(m);
export function changeDetail(m,findTurns=()=>[]){
  const panel=el('div','method-body');
  panel.append(el('small','ledger-source',[name(m),m.at?.slice(0,10),m.status].filter(Boolean).join(' · ')));
  if(m.triggers?.length)for(const t of m.triggers){
    if(t.quote)panel.append(part((t.role==='user'?'你当时说':'当时的回答'),t.quote,'change-trigger'));
  }
  if(m.reason && m.reason!==changeHeadline(m))panel.append(part('为什么改',m.reason));
  if(m.before)panel.append(part('改前',m.before,'change-before'));
  if(m.after)panel.append(part(m.status==='待征询'?'建议改成':'改后',m.after,'change-after'));
  if(m.expected)panel.append(part('下次应当怎样做',m.expected));
  if(m.observation)panel.append(part('后来实际观察到',m.observation));
  for(const turn of findTurns(m.turnIds||[]))panel.append(button('↳ 回到第 '+turn.label+' 轮',turn.go,'source-ref'));
  return panel;
}
export function drawMethods(root,methods,findTurns,review){
  root.replaceChildren(el('h1','ledger-title','方法怎样改变'));
  if(!methods.length)root.append(el('p','basis-empty','还没有记录到方法变化。'));
  for(const [i,m] of methods.entries()){
    const record=el('details','method-record ledger-record');
    const s=el('summary');s.append(el('span','ledger-name',changeHeadline(m)),el('small','ledger-state',name(m)));
    record.append(s,changeDetail(m,findTurns));record.open=i===0;root.append(record);
  }
  if(methods.some(m=>m.status?.includes('待征询')))root.append(button('决定是否采纳新方法',review,'btn btn-primary'));
}
export function drawCloseChanges(state){
  const m=state.receiptChange,updates=state.receiptUpdates||[];if(!m && !updates.length)return null;
  const section=el('section','close-changes');
  if(m){const d=el('details','method-record');d.append(el('summary','','这次的方法变化：'+changeHeadline(m)),changeDetail(m));section.append(d);}
  for(const u of updates){
    const d=el('details','method-record');d.append(el('summary','',u.file==='state.md'?'断点更新':'新记住的经验'));
    if(u.before)d.append(part('之前',u.before));if(u.after)d.append(part('现在',u.after));
    for(const t of u.triggers||[]){if(t.quote)d.append(part('这次谈到',t.quote));}section.append(d);
  }
  return section;
}
