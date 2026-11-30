import { el } from './detail-ui.js';

export function bindNavTooltip(nav) {
  const tip = el('div', 'nav-tooltip');
  tip.id = 'nav-tooltip'; tip.setAttribute('role', 'tooltip');
  tip.setAttribute('popover', 'manual');
  document.body.append(tip);
  let target = null, timer;
  const hide = () => {
    clearTimeout(timer);
    target?.removeAttribute('aria-describedby'); target = null;
    if (tip.matches(':popover-open')) tip.hidePopover();
  };
  const show = btn => {
    if (!btn?.dataset.tooltip || target === btn) return;
    hide(); target = btn;
    timer = setTimeout(() => {
      if (!btn.isConnected || target !== btn) return;
      tip.replaceChildren(el('strong', '', btn.dataset.tooltip));
      if (btn.dataset.tipDetail) tip.append(el('span', '', btn.dataset.tipDetail));
      tip.showPopover();
      const box = btn.getBoundingClientRect();
      tip.style.left = Math.min(box.right + 12, innerWidth - tip.offsetWidth - 12) + 'px';
      tip.style.top = Math.max(8, Math.min(box.top + (box.height - tip.offsetHeight) / 2, innerHeight - tip.offsetHeight - 12)) + 'px';
      btn.setAttribute('aria-describedby', tip.id);
    }, 70);
  };
  nav.addEventListener('pointerover', e => { if (e.pointerType !== 'touch') show(e.target.closest('[data-tooltip]')); });
  nav.addEventListener('pointerout', e => { if (target && !target.contains(e.relatedTarget)) hide(); });
  nav.addEventListener('focusin', e => show(e.target.closest('[data-tooltip]')));
  nav.addEventListener('focusout', hide);
  nav.addEventListener('click', hide);
  nav.addEventListener('scroll', hide, true);
  window.addEventListener('resize', hide);
  window.addEventListener('keydown', e => { if (e.key === 'Escape') hide(); });
  return hide;
}
