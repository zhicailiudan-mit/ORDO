export function el(tag,cls='',text) {
  const e=document.createElement(tag); if(cls)e.className=cls;
  if(text!==undefined && text!==null)e.textContent=text;
  return e;
}
export function button(text,action,cls='') {
  const b=el('button',cls,text); b.type='button'; b.onclick=action;return b;
}
export function part(label,body,cls='') {
  const p=el('section','input-part '+cls);p.append(el('h3','',label),el('pre','',body));return p;
}
export const locked=s=>Boolean(s?.exam || s?.examRequest || s?.mode==='EXAM');
