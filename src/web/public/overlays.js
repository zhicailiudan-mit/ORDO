import { isLocalDesktopOrigin } from './auth-ui.js';
import { el, locked } from './detail-ui.js';
import { parseHygiene } from './topbar.js';

const SUN_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3"/><path d="M8 1.5v1.8M8 12.7v1.8M1.5 8h1.8M12.7 8h1.8M3.4 3.4l1.3 1.3M11.3 11.3l1.3 1.3M12.6 3.4l-1.3 1.3M4.7 11.3l-1.3 1.3"/></svg>';
const MOON_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 9.8A5.2 5.2 0 1 1 6.2 3a4.2 4.2 0 0 0 6.8 6.8Z"/></svg>';
const ICONS = {
  exam: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8.5" r="5"/><path d="M8 6v2.8l1.8 1.2M6 2h4"/></svg>',
  evolve: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5 9.8 6.2 13.5 8 9.8 9.8 8 13.5 6.2 9.8 2.5 8 6.2 6.2Z"/></svg>',
  profile: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="5.5" r="2.5"/><path d="M3.5 13a4.5 4.5 0 0 1 9 0"/></svg>',
  hygiene: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.5M8 11h.01"/></svg>',
  close: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5 6.5 12 13 4.5"/></svg>',
  abort: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
  model: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="3" width="10" height="10" rx="2"/><path d="M6 6h4v4H6z"/></svg>',
};

export function createOverlays({
  els, getState, getWorkbench, getDesk, isBlocked, onSelectModule, onLeaveLobby, onConfirmClose,
  onSendCmd, onOpenModel, onToggleTheme, getTheme, onCloseOther,
}) {
  let active = '', pIdx = 0, pItems = [], toastTimer = null;

  function showToast(msg) {
    if (!msg) return;
    els.toast.textContent = msg;
    els.toast.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('is-on'), 2200);
  }

  function closeAll() {
    active = '';
    els.scrim.hidden = true;
    els.paletteDialog.hidden = true;
    els.mobileSheet.hidden = true;
    els.closeDialog.hidden = true;
  }

  function openLayer(name, node) {
    onCloseOther?.();
    closeAll();
    active = name;
    els.scrim.hidden = false;
    node.hidden = false;
  }

  function buildCommands() {
    const s = getState(), wb = getWorkbench(), desk = getDesk?.() || {};
    const inMod = Boolean(s?.module), exam = locked(s), caps = s?.capabilities || {}, cmds = [];
    const curBrowse = desk.browseModuleId || s?.module;

    if (curBrowse && !exam) {
      cmds.push({ g: '当前模块工作区', t: '讨论', a: 'stage:discuss', run: () => desk.setStage?.('discuss') });
      cmds.push({ g: '当前模块工作区', t: '阅读本地资料', a: 'stage:read', run: () => desk.setStage?.('read') });
      cmds.push({ g: '当前模块工作区', t: '我的笔记', a: 'stage:notes', run: () => desk.setStage?.('notes') });
      cmds.push({ g: '当前模块工作区', t: '右栏 · 四层记忆编辑', a: 'inspector:memory', run: () => desk.openInspector?.('memory') });
      cmds.push({ g: '当前模块工作区', t: '右栏 · 方法编辑与启停', a: 'inspector:methods', run: () => desk.openInspector?.('methods') });
      if (caps.manage) cmds.push({ g: '当前模块工作区', t: '模块设置（引擎 / 导出 / 归档）', a: 'settings', run: () => desk.openModuleSettings?.(curBrowse) });
    }
    if (inMod) {
      if (caps.exam && !exam) cmds.push({ g: '本模块会话', t: '闭卷自测', a: '/exam', run: () => wb.openExam() });
      if (exam) cmds.push({ g: '本模块会话', t: '本场自测（交卷 / 放弃）', a: '/exam end', run: () => wb.openExam() });
      if (!exam && caps.goalMap) cmds.push({ g: '本模块会话', t: wb.view === 'route' ? '回到对话' : '学习路线', a: '', run: () => wb.view === 'route' ? wb.backToStream() : wb.openRoute() });
      if (!exam && (caps.ledger || caps.profile)) cmds.push({ g: '本模块会话', t: '方法变化', a: '/evolve', run: () => caps.ledger ? wb.openMethods() : onSendCmd('/evolve') });
      if (!exam && caps.profile) cmds.push({ g: '本模块会话', t: '个人近况', a: '/profile', run: () => onSendCmd('/profile') });
      if (!exam) cmds.push({ g: '本模块会话', t: '收尾本次', a: '/close', run: () => openCloseDialog() });
    }
    if (!exam) {
      cmds.push({ g: '研究书桌', t: '总览', a: '/list', run: () => desk.goHome?.() || onLeaveLobby() });
      if (caps.manage) {
        cmds.push({ g: '研究书桌', t: '新建研究模块', a: 'new', run: () => desk.openNewModule?.() });
        cmds.push({ g: '研究书桌', t: '导入模块包', a: 'import', run: () => desk.openImportModule?.() });
      }
      cmds.push({ g: '研究书桌', t: '方法库', a: 'methods', run: () => desk.openGlobal?.('methods') });
      cmds.push({ g: '研究书桌', t: '我的画像', a: 'persona', run: () => desk.openGlobal?.('persona') });
      cmds.push({ g: '研究书桌', t: '本周回顾', a: 'weekly', run: () => desk.openGlobal?.('weekly') });
      cmds.push({ g: '研究书桌', t: '桌面与快捷键设置', a: 'settings', run: () => desk.openGlobal?.('settings') });
    }
    if (isLocalDesktopOrigin() && !exam) {
      if (inMod) {
        cmds.push({ g: '在 Zed 打开', t: 'state.md · 模块断点', a: '/open state', run: () => onSendCmd('/open state') });
        cmds.push({ g: '在 Zed 打开', t: 'notes.md · 随手笔记', a: '/open note', run: () => onSendCmd('/open note') });
        cmds.push({ g: '在 Zed 打开', t: 'goal.md · 目标纲领', a: '/open goal', run: () => onSendCmd('/open goal') });
        cmds.push({ g: '在 Zed 打开', t: 'memory.md · 模块记忆', a: '/open memory', run: () => onSendCmd('/open memory') });
        cmds.push({ g: '在 Zed 打开', t: '外部资料仓库', a: '/open repo', run: () => onSendCmd('/open repo') });
      }
      cmds.push({ g: '在 Zed 打开', t: 'focus.md · 当前焦点', a: '/open focus', run: () => onSendCmd('/open focus') });
      cmds.push({ g: '在 Zed 打开', t: 'hygiene.md · 工程卫生样本', a: '/open hygiene', run: () => onSendCmd('/open hygiene') });
    }
    if (!exam) {
      for (const m of s?.modules || []) {
        if (m.id !== s.module) cmds.push({ g: '前往模块', t: m.name || m.id, a: '/use ' + m.id, run: () => onSelectModule(m.id) });
      }
      cmds.push({ g: '卫生', t: '查看卫生台账', a: '/incident list', run: () => onSendCmd('/incident list') });
    }
    if (!exam && s && Object.hasOwn(s, 'modelSettings')) {
      cmds.push({ g: '设置', t: '模型与推理强度', a: '/model', run: () => onOpenModel() });
    }
    cmds.push({ g: '设置', t: getTheme() === 'dark' ? '切换浅色主题' : '切换深色主题', a: '', run: () => onToggleTheme() });
    return cmds;
  }

  function renderPalette() {
    const raw = els.paletteInput.value.trim(), q = raw.toLowerCase();
    pItems = buildCommands().filter(c => !q || c.t.toLowerCase().includes(q) || c.a.toLowerCase().includes(q));
    if (raw.startsWith('/') && !pItems.some(c => c.a.toLowerCase() === q)) {
      pItems.push({ g: '直接执行', t: raw, a: '发送命令', run: () => onSendCmd(raw) });
    }
    pIdx = Math.min(pIdx, Math.max(0, pItems.length - 1));
    els.paletteList.textContent = '';
    if (!pItems.length) { els.paletteList.append(el('div', 'palette-empty', '没有匹配的操作')); return; }
    let lastG = '';
    pItems.forEach((c, i) => {
      if (c.g !== lastG) { lastG = c.g; els.paletteList.append(el('div', 'palette-group', lastG)); }
      const b = el('button', i === pIdx ? 'palette-item is-active' : 'palette-item');
      b.type = 'button';
      b.append(document.createTextNode(c.t));
      if (c.a.startsWith('/')) b.append(el('span', 'palette-alias', c.a));
      b.onmouseenter = () => {
        pIdx = i;
        els.paletteList.querySelectorAll('.palette-item').forEach((n, j) => n.classList.toggle('is-active', j === i));
      };
      b.onclick = () => { closeAll(); c.run(); };
      els.paletteList.append(b);
    });
  }

  function openPalette() {
    if (active === 'palette') { closeAll(); return; }
    openLayer('palette', els.paletteDialog);
    els.paletteInput.value = ''; pIdx = 0; renderPalette();
    requestAnimationFrame(() => els.paletteInput.focus());
  }

  function addMRow(group, { icon, label, hint = '', badge = '', cls = '', disabled = false, onClick }) {
    const b = el('button', 'mrow-btn' + (cls ? ' ' + cls : ''));
    b.type = 'button'; b.disabled = disabled;
    if (icon) b.insertAdjacentHTML('beforeend', icon);
    b.append(document.createTextNode(label));
    if (badge) b.append(el('span', 'mbadge', badge));
    else if (hint) b.append(el('span', 'mhint', hint));
    b.onclick = () => { closeAll(); onClick(); };
    group.append(b);
  }

  function openMobileSheet() {
    const s = getState(), wb = getWorkbench(), root = els.mobileSheetBody;
    if (!s) return;
    const inMod = Boolean(s.module), exam = locked(s), caps = s.capabilities || {}, blocked = isBlocked();
    const hygiene = parseHygiene(s.hygiene), dirtyMatch = hygiene.label.match(/\((\d+)\)/u);
    root.textContent = '';

    const top = el('div', 'mtop');
    if (inMod && !exam && caps.goalMap) {
      const seg = el('div', 'mseg'); seg.setAttribute('role', 'tablist');
      for (const [k, text] of [['stream', '对话'], ['route', '学习路线']]) {
        const btn = el('button', '', text); btn.type = 'button'; btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', String(k === 'route' ? wb.view === 'route' : wb.view !== 'route'));
        btn.onclick = () => { closeAll(); if (k === 'route') wb.openRoute(); else wb.backToStream(); };
        seg.append(btn);
      }
      top.append(seg);
    } else {
      top.append(el('span', 'mtop-label', exam ? '闭卷进行中' : inMod ? '当前模块' : 'ORDO · 快捷操作'));
    }
    const themeBtn = el('button', 'mtheme'); themeBtn.type = 'button';
    themeBtn.innerHTML = (getTheme() === 'dark' ? SUN_SVG + '浅色' : MOON_SVG + '深色');
    themeBtn.onclick = () => { onToggleTheme(); openMobileSheet(); };
    top.append(themeBtn);
    root.append(top);

    const g1 = el('div', 'mgroup');
    if (!inMod) {
      addMRow(g1, { icon: ICONS.hygiene, label: '卫生台账', badge: hygiene.dirty ? (dirtyMatch ? `${dirtyMatch[1]} 项未结` : '有未结') : '', hint: hygiene.dirty ? '' : '无未结', disabled: blocked, onClick: () => onSendCmd('/incident list') });
      if (Object.hasOwn(s, 'modelSettings')) addMRow(g1, { icon: ICONS.model, label: '模型与推理强度', disabled: blocked, onClick: onOpenModel });
      root.append(g1);
    } else if (exam) {
      addMRow(g1, { icon: ICONS.abort, label: '本场自测（交卷 / 放弃）', hint: '打开操作', cls: 'is-danger', disabled: blocked, onClick: () => wb.openExam() });
      root.append(g1);
    } else {
      if (caps.exam) addMRow(g1, { icon: ICONS.exam, label: '闭卷自测', hint: '30 分钟', disabled: blocked, onClick: () => wb.openExam() });
      if (caps.profile) addMRow(g1, { icon: ICONS.profile, label: '个人近况', disabled: blocked, onClick: () => onSendCmd('/profile') });
      if (caps.ledger || caps.profile) addMRow(g1, { icon: ICONS.evolve, label: '方法变化', hint: s.latestChange ? '有更新' : '', disabled: blocked, onClick: () => caps.ledger ? wb.openMethods() : onSendCmd('/evolve') });
      if (hygiene.dirty || !caps.profile) addMRow(g1, { icon: ICONS.hygiene, label: '卫生台账', badge: hygiene.dirty ? (dirtyMatch ? `${dirtyMatch[1]} 项未结` : '有未结') : '', hint: hygiene.dirty ? '' : '无未结', disabled: blocked, onClick: () => onSendCmd('/incident list') });
      if (g1.childElementCount) root.append(g1);
      const g2 = el('div', 'mgroup');
      addMRow(g2, { icon: ICONS.close, label: '收尾本次', hint: '整理断点与记忆', cls: 'is-brass', disabled: blocked, onClick: openCloseDialog });
      root.append(g2);
    }
    openLayer('msheet', els.mobileSheet);
  }

  function openCloseDialog() {
    const s = getState();
    if (!s?.module) return;
    const mod = s.modules?.find(m => m.id === s.module);
    const turns = (s.entries || []).filter(e => e.role === 'user').length;
    els.closeDialogDesc.textContent = `原 Agent 会回顾「${mod?.name || s.module}」本次的 ${turns} 轮对话，整理出：`;
    openLayer('close', els.closeDialog);
    requestAnimationFrame(() => els.closeConfirm.focus());
  }

  els.paletteInput.addEventListener('input', () => { pIdx = 0; renderPalette(); });
  els.paletteInput.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); pIdx = (pIdx + 1) % Math.max(1, pItems.length); renderPalette(); els.paletteList.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); pIdx = (pIdx - 1 + pItems.length) % Math.max(1, pItems.length); renderPalette(); els.paletteList.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'Enter') { e.preventDefault(); const item = pItems[pIdx]; if (item) { closeAll(); item.run(); } }
  });
  els.scrim.addEventListener('click', () => { closeAll(); onCloseOther?.(); });
  els.closeCancel.addEventListener('click', closeAll);
  els.closeLeave.addEventListener('click', () => { closeAll(); onLeaveLobby(); });
  els.closeConfirm.addEventListener('click', () => { closeAll(); onConfirmClose(); });

  return { openPalette, openMobileSheet, openCloseDialog, closeAll, showToast, get active() { return active; } };
}
