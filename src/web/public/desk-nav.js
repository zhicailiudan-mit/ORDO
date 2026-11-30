import { listModules } from './api-v1.js';
import { el } from './detail-ui.js';
import { bindNavTooltip } from './nav-tooltip.js';

const ICONS = {
  home: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 7.5 8 3l5.5 4.5v5.5a1 1 0 0 1-1 1h-3V10h-3v4h-3a1 1 0 0 1-1-1V7.5Z"/></svg>',
  lock: '<svg class="nav-lock" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>',
  plus: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9"/></svg>',
  methods: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5 9.8 6.2 13.5 8 9.8 9.8 8 13.5 6.2 9.8 2.5 8 6.2 6.2Z"/></svg>',
  persona: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="5.5" r="2.5"/><path d="M3.5 13a4.5 4.5 0 0 1 9 0"/></svg>',
  weekly: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.5" y="3.5" width="11" height="10" rx="1.8"/><path d="M5.5 2v2.5M10.5 2v2.5M2.5 6.8h11"/></svg>',
  settings: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="2.2"/><path d="M8 2.3v1.5M8 12.2v1.5M2.3 8h1.5M12.2 8h1.5M4 4l1.1 1.1M10.9 10.9 12 12M12 4l-1.1 1.1M5.1 10.9 4 12"/></svg>',
  archive: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.5" y="3" width="11" height="3" rx="1"/><path d="M3.5 6v6.5a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V6M6.5 9h3"/></svg>',
};

const COLLAPSE_KEY = 'ordo.desk.navCollapsed';
const WIDTH_KEY = 'ordo.desk.navWidth';
const MIN_W = 180, MAX_W = 320;

export function createDeskNav({
  navEl, gridEl, toggleBtn, resizerEl, onGoHome, onOpenModule, onOpenGlobal, onNewModule, onOpenSettings,
}) {
  let collapsed = false;
  let showArchived = false;
  let archivedList = [];
  let archivedLoading = false;
  let lastKey = '';
  let width = 240;
  let drag = null;
  const hideTip = bindNavTooltip(navEl);

  try { collapsed = localStorage.getItem(COLLAPSE_KEY) === '1'; } catch {}

  function setWidth(value) {
    width = Math.round(Math.min(MAX_W, Math.max(MIN_W, value)));
    gridEl.style.setProperty('--nav-preferred', `${width}px`);
    resizerEl.setAttribute('aria-valuenow', width);
  }
  function saveWidth() {
    try { localStorage.setItem(WIDTH_KEY, String(width)); } catch {}
  }
  try {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    if (saved >= MIN_W && saved <= MAX_W) setWidth(saved);
  } catch {}
  resizerEl.addEventListener('pointerdown', e => {
    if (e.button !== 0 || drag) return;
    resizerEl.focus({ preventScroll: true });
    e.preventDefault();
    drag = { pointerId: e.pointerId, startX: e.clientX, width };
    resizerEl.setPointerCapture(e.pointerId);
    gridEl.classList.add('nav-resizing');
  });
  const endResize = e => {
    if (!drag || (e.type !== 'blur' && drag.pointerId !== e.pointerId)) return;
    drag = null;
    gridEl.classList.remove('nav-resizing');
    saveWidth();
  };
  window.addEventListener('pointermove', e => {
    if (drag?.pointerId !== e.pointerId) return;
    if (!e.buttons) endResize(e);
    else setWidth(drag.width + e.clientX - drag.startX);
  });
  for (const event of ['pointerup', 'pointercancel', 'blur']) {
    window.addEventListener(event, endResize);
  }
  resizerEl.addEventListener('keydown', e => {
    const next = { ArrowLeft: width - 16, ArrowRight: width + 16, Home: MIN_W, End: MAX_W }[e.key];
    if (typeof next !== 'number') return;
    e.preventDefault();
    setWidth(next);
    saveWidth();
  });

  function syncGridClasses(visible) {
    gridEl.classList.toggle('nav-hidden', !visible);
    navEl.hidden = !visible;
    resizerEl.hidden = !visible || collapsed || window.innerWidth < 840;
    const isMedium = window.innerWidth >= 840 && window.innerWidth < 1280;
    if (isMedium) {
      gridEl.classList.remove('nav-collapsed');
      gridEl.classList.toggle('nav-expanded', !collapsed);
    } else {
      gridEl.classList.remove('nav-expanded');
      gridEl.classList.toggle('nav-collapsed', collapsed);
    }
    toggleBtn?.setAttribute('aria-pressed', String(!collapsed));
    toggleBtn?.setAttribute('aria-label', collapsed ? '展开侧边栏' : '收起侧边栏');
  }

  toggleBtn?.addEventListener('click', () => {
    collapsed = !collapsed;
    try { localStorage.setItem(COLLAPSE_KEY, collapsed ? '1' : '0'); } catch {}
    syncGridClasses(!navEl.hidden);
  });

  async function toggleArchiveList(rerender) {
    showArchived = !showArchived;
    if (showArchived && !archivedLoading) {
      archivedLoading = true;
      rerender();
      try {
        const res = await listModules(true);
        archivedList = (res.modules || []).filter(m => m.archivedAt);
      } catch {
        archivedList = [];
      } finally {
        archivedLoading = false;
      }
    }
    rerender();
  }

  function makeItem({ icon, label, active = false, live = false, locked = false, meta = '', title = '', onClick }) {
    const b = el('button', active ? 'nav-item is-active' : 'nav-item');
    b.type = 'button';
    b.setAttribute('aria-label', label + (locked ? ' · 私域' : ''));
    b.dataset.tooltip = label;
    if (title && title !== label) b.dataset.tipDetail = title;
    if (active) b.setAttribute('aria-current', 'page');
    if (icon) b.insertAdjacentHTML('beforeend', icon);
    if (live) b.append(el('span', 'nav-live-dot'));
    b.append(el('span', 'nav-item-label', label));
    if (locked) b.insertAdjacentHTML('beforeend', ICONS.lock);
    else if (meta) b.append(el('span', 'nav-item-meta', meta));
    b.onclick = onClick;
    return b;
  }

  function render({ state, visible, navView, browseModuleId }) {
    syncGridClasses(visible);
    if (!visible || !state) { lastKey = ''; return; }
    const modules = Array.isArray(state.modules) ? state.modules : [];
    const activeMods = modules.filter(m => !m.locked);
    const privateMods = modules.filter(m => m.locked);
    const canManage = Boolean(state.capabilities?.manage);
    const key = JSON.stringify([
      navView, browseModuleId, state.module, canManage, showArchived, archivedLoading,
      archivedList.map(m => m.id),
      modules.map(m => [m.id, m.name, m.live, m.locked, m.engine, m.evolvePaused]),
    ]);
    if (key === lastKey) return;
    lastKey = key;

    const rerender = () => { lastKey = ''; render({ state, visible, navView, browseModuleId }); };
    hideTip();
    navEl.replaceChildren();
    const navHead = el('div', 'nav-header');
    const brand = el('button', 'nav-brand');
    brand.type = 'button'; brand.setAttribute('aria-label', 'ORDO 总览'); brand.onclick = onGoHome;
    brand.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7.5"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/></svg><span>ORDO</span>';
    navHead.append(brand, toggleBtn);
    navEl.append(navHead);

    // 1. Primary Desk Home
    const gTop = el('div', 'nav-group');
    const home = makeItem({
      icon: ICONS.home, label: '总览', active: navView === 'home',
      onClick: onGoHome,
    });
    home.dataset.navGlobal = 'home';
    gTop.append(home);
    navEl.append(gTop);

    // 2. Active Modules
    const gMod = el('div', 'nav-group');
    const modHead = el('div', 'nav-group-head');
    modHead.append(el('span', '', '模块'));
    if (canManage) {
      const acts = el('div', 'nav-head-actions');
      const addBtn = el('button', 'nav-mini-btn');
      addBtn.type = 'button'; addBtn.dataset.tooltip = '添加模块'; addBtn.setAttribute('aria-label', '添加模块');
      addBtn.dataset.navAction = 'new-module';
      addBtn.innerHTML = ICONS.plus;
      addBtn.onclick = () => onNewModule();
      addBtn.append(el('span', '', '添加模块'));
      acts.append(addBtn);
      modHead.append(acts);
    }
    gMod.append(modHead);

    const labels = new Map();
    for (const m of modules) {
      const base = Array.from(m.name || m.id).slice(0, 2).join('');
      const same = modules.filter(n => Array.from(n.name || n.id).slice(0, 2).join('') === base);
      labels.set(m.id, same.length > 1 ? Array.from(base)[0] + (same.indexOf(m) + 1) : base);
    }
    const mark = (btn, mod) => {
      const badge = el('span', 'nav-monogram', labels.get(mod.id));
      badge.setAttribute('aria-hidden', 'true'); btn.prepend(badge);
    };
    for (const m of activeMods) {
      const isCur = navView === 'module' && browseModuleId === m.id;
      const meta = m.live ? '进行中' : (m.evolvePaused ? '已暂停' : '');
      const btn = makeItem({
        label: m.name || m.id, active: isCur, live: Boolean(m.live || state.module === m.id),
        meta, title: m.id,
        onClick: () => onOpenModule(m.id),
      });
      btn.dataset.navModule = m.id;
      mark(btn, m);
      gMod.append(btn);
    }

    if (canManage) {
      const archBtn = makeItem({
        icon: ICONS.archive,
        label: showArchived ? '收起已归档' : '已归档模块',
        meta: showArchived ? String(archivedList.length) : '›',
        onClick: () => void toggleArchiveList(rerender),
      });
      archBtn.classList.add('nav-archive-toggle');
      gMod.append(archBtn);
      if (showArchived) {
        if (archivedLoading) {
          gMod.append(el('div', 'nav-group-head', '读取中…'));
        } else if (!archivedList.length) {
          gMod.append(el('div', 'nav-group-head', '暂无已归档模块'));
        } else {
          for (const am of archivedList) {
            const b = makeItem({
              icon: ICONS.archive, label: am.name || am.id, meta: '恢复',
              title: `已归档：${am.name || am.id}（点击设置或恢复）`,
              onClick: () => onOpenSettings(am.id),
            });
            b.dataset.archivedModule = am.id;
            gMod.append(b);
          }
        }
      }
    }
    const moduleScroll = el('div', 'nav-module-scroll');
    moduleScroll.append(gMod); navEl.append(moduleScroll);

    // 3. Private Space (Desktop only, never leaks content)
    if (privateMods.length) {
      const gPriv = el('div', 'nav-group');
      gPriv.append(el('div', 'nav-group-head', '私域'));
      for (const m of privateMods) {
        const isCur = navView === 'module' && browseModuleId === m.id;
        const btn = makeItem({
          label: m.name || m.id, active: isCur, live: Boolean(m.live || state.module === m.id),
          locked: true, title: m.id + ' · 仅本机',
          onClick: () => onOpenModule(m.id),
        });
        btn.dataset.navModule = m.id;
        mark(btn, m);
        gPriv.append(btn);
      }
      moduleScroll.append(gPriv);
    }

    // 4. Global Research Views
    navEl.append(el('div', 'nav-sep'));
    const gGlobal = el('div', 'nav-group');
    for (const [keyName, icon, label] of [
      ['methods', ICONS.methods, '方法库'],
      ['persona', ICONS.persona, '我的画像'],
      ['weekly', ICONS.weekly, '本周回顾'],
      ['settings', ICONS.settings, '设置'],
    ]) {
      const b = makeItem({ icon, label, active: navView === keyName, onClick: () => onOpenGlobal(keyName) });
      b.dataset.navGlobal = keyName;
      gGlobal.append(b);
    }
    navEl.append(gGlobal);
  }

  return {
    render,
    refreshArchived: () => { archivedList = []; lastKey = ''; },
    syncResize: visible => syncGridClasses(visible),
  };
}
