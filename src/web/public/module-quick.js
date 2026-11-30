import { button, el } from './detail-ui.js';
import { cleanPrefix } from './home-focus.js';

const LOCK = '<svg class="module-lock" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>';
const groups = [['study', '学习主题'], ['reading', '精读资料'], ['project', '工程项目'], ['private-life', '私域']];
const recipeOf = mod => mod.locked ? 'private-life' : mod.recipe || 'project';

export function buildModuleQuick(modules, { desktop, focusId, busy, onOpen, previous }) {
  const root = el('section', 'module-directory');
  const head = el('div', 'lobby-section-label');
  const title = el('h2', '', '模块速查');
  title.append(el('span', '', String(modules.length)));
  head.append(title);
  root.append(head);
  if (!modules.length) {
    root.append(el('p', 'studio-sub', '还没有模块'));
    return root;
  }

  const search = el('input', 'module-search');
  search.type = 'search';
  search.placeholder = '筛选模块';
  search.setAttribute('aria-label', '筛选模块');
  search.value = previous?.querySelector('.module-search')?.value || '';
  head.append(search);
  const list = el('div', 'module-list');
  root.append(list);

  const focusGroup = modules.find(m => m.id === focusId);
  const available = groups.find(([value]) => modules.some(m => recipeOf(m) === value));
  root.dataset.openRecipe = previous?.dataset.openRecipe ?? (focusGroup ? recipeOf(focusGroup) : available?.[0] ?? '');
  const openedPhoneGroups = new Map([...previous?.querySelectorAll('.module-group') ?? []].map(g => [g.dataset.group, g.open]));
  function draw() {
    list.replaceChildren();
    const query = search.value.trim().toLowerCase();
    for (const [recipe, label] of groups) {
      const matches = modules.filter(m => recipeOf(m) === recipe &&
        (!query || [m.name, m.id, m.locked ? '' : m.status].join(' ').toLowerCase().includes(query)));
      if (!matches.length) continue;
      const group = el('details', 'module-group');
      group.dataset.group = recipe;
      group.open = Boolean(query) || (desktop ? recipe === root.dataset.openRecipe : openedPhoneGroups.get(recipe) ?? modules.length <= 4);
      if (desktop && !query) group.name = 'ordo-module-quick';
      const header = el('summary');
      const groupLabel = el('strong', '', label);
      if (desktop && matches.some(m => m.id === focusId)) groupLabel.classList.add('has-focus');
      header.append(groupLabel, el('span', 'module-group-count', matches.length),
        el('span', 'module-group-preview', matches.slice(0, 2).map(m => m.name || m.id).join(' / ')));
      group.append(header);
      group.addEventListener('toggle', () => {
        if (query || !group.isConnected) return;
        if (desktop) {
          if (group.open) root.dataset.openRecipe = recipe;
          else if (root.dataset.openRecipe === recipe) root.dataset.openRecipe = '';
        } else openedPhoneGroups.set(recipe, group.open);
      });
      const rows = el('div', 'module-group-rows');
      for (const mod of matches) {
        const row = button('', () => onOpen(mod.id), 'module-card');
        row.disabled = busy;
        row.dataset.moduleId = mod.id;
        row.dataset.focus = String(desktop && mod.id === focusId);
        if (mod.locked) row.dataset.locked = 'true';
        if (mod.live) row.dataset.live = 'true';
        const name = el('span', 'module-name', mod.name || mod.id);
        if (mod.locked) name.insertAdjacentHTML('beforeend', LOCK);
        const status = cleanPrefix(mod.status, /^STATUS\s*:\s*/iu);
        const badge = desktop && mod.id === focusId ? '焦点' : mod.live ? '保活中' : mod.evolvePaused ? '已暂停' : '›';
        row.append(name, el('span', 'module-status', !mod.locked && status !== mod.name ? status : ''), el('span', 'module-meta', badge));
        rows.append(row);
      }
      group.append(rows);
      list.append(group);
    }
    if (!list.childElementCount) list.append(el('p', 'studio-sub module-no-match', '没有匹配的模块'));
  }
  search.oninput = draw;
  search.onkeydown = e => {
    if (e.key !== 'Enter' || !search.value.trim()) return;
    const rows = list.querySelectorAll('.module-card:not(:disabled)');
    if (rows.length === 1) { e.preventDefault(); rows[0].click(); }
  };
  draw();
  return root;
}
