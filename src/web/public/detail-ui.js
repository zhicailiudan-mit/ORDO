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
export function studioMenu(label, items, cls = '') {
  const menu = el('details', `studio-actions-menu ${cls}`);
  const trigger = el('summary', 'ghost-btn', label);
  menu.append(trigger, items);
  menu.onkeydown = e => {
    if (e.key !== 'Escape' || !menu.open) return;
    e.preventDefault(); e.stopPropagation();
    menu.open = false; trigger.focus();
  };
  menu.onfocusout = e => {
    if (e.relatedTarget && !menu.contains(e.relatedTarget)) menu.open = false;
  };
  return menu;
}
export function confirmLocalAction(root, { title, description, label, run }) {
  const dialog = el('dialog', 'local-confirm');
  dialog.setAttribute('aria-label', title);
  let pending = false;
  const error = el('p', 'panel-error');
  error.setAttribute('role', 'alert');
  const cancel = button('取消', () => dialog.close(), 'btn btn-ghost');
  const confirm = button(label, async () => {
    if (pending) return;
    pending = cancel.disabled = confirm.disabled = true;
    error.textContent = '';
    try { await run(); dialog.close(); }
    catch (e) { error.textContent = e.message || '操作未完成'; }
    finally { pending = cancel.disabled = confirm.disabled = false; }
  }, 'btn btn-danger-ghost');
  const actions = el('div', 'local-confirm-actions');
  actions.append(cancel, confirm);
  dialog.append(el('h2', '', title), el('p', '', description), error, actions);
  dialog.addEventListener('cancel', e => { if (pending) e.preventDefault(); });
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  root.append(dialog);
  dialog.showModal();
  cancel.focus();
}
export const locked=s=>Boolean(s?.exam || s?.examRequest || s?.mode==='EXAM');
