import { el, button } from './detail-ui.js';

const entries = [
  ['general', '通用', '外观 主题 深色 浅色 亮色 关于 版本 构建'],
  ['agents', 'Agent 配置', '本地推理引擎 Codex Claude AGY 登录'],
  ['shortcuts', '快捷键', '速记 全局 键盘'],
  ['phone', '手机伴侣', '私网 配对 连接 地址'],
];

function row(label, control, status = '') {
  const result = el('div', 'settings-row');
  const text = el('div');
  text.append(el('strong', '', label));
  if (status) text.append(el('p', 'studio-sub', status));
  result.append(text, control);
  return result;
}

export function renderSettingsStudio(root, { getTheme, onToggleTheme, showToast, getEngines, onBack }) {
  let selected = 'general', generation = 0, closed = false;
  const layout = el('div', 'settings-layout');
  const nav = el('aside', 'settings-nav');
  const sideHead = el('div', 'settings-side-head');
  const back = button('‹  返回应用', onBack, 'settings-back');
  sideHead.append(back);
  const search = el('input', 'settings-search');
  search.type = 'search';
  search.placeholder = '搜索设置';
  search.setAttribute('aria-label', '搜索设置');
  const searchWrap = el('div', 'settings-search-wrap');
  searchWrap.append(search, el('kbd', '', 'Ctrl F'));
  const links = el('nav', 'settings-links');
  links.setAttribute('aria-label', '设置分类');
  nav.append(sideHead, searchWrap, links);
  const main = el('section', 'settings-main');
  const trail = el('header', 'settings-trail');
  const breadcrumb = el('strong');
  trail.append(el('span', '', '设置'), el('span', 'settings-separator', '/'), breadcrumb);
  const sheet = el('div', 'settings-sheet');
  main.append(trail, sheet);
  layout.append(nav, main);
  root.replaceChildren(layout);

  function filtered() {
    const q = search.value.trim().toLowerCase();
    return entries.filter(e => !q || (e[1] + ' ' + e[2]).toLowerCase().includes(q));
  }
  function drawLinks() {
    links.replaceChildren();
    const matches = filtered();
    for (const [key, label] of matches) {
      const b = button(label, () => select(key));
      b.dataset.settingsSection = key;
      if (selected === key) b.setAttribute('aria-current', 'page');
      links.append(b);
    }
    if (!matches.length) links.append(el('p', 'studio-sub', '没有匹配的设置'));
  }
  function select(key) {
    selected = key;
    drawLinks();
    draw();
  }
  search.oninput = drawLinks;
  search.onkeydown = e => {
    if (e.key === 'Enter' && filtered().length) { e.preventDefault(); select(filtered()[0][0]); }
  };
  const shortcut = e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault(); search.focus(); search.select();
    }
  };
  document.addEventListener('keydown', shortcut);
  const syncTheme = () => {
    const selector = sheet.querySelector('.settings-select');
    if (selector) selector.value = getTheme();
  };
  window.addEventListener('ordo:theme', syncTheme);

  function group(label) {
    const wrapper = el('section', 'settings-section');
    wrapper.append(el('h2', '', label));
    const items = el('div', 'settings-group');
    wrapper.append(items);
    sheet.append(wrapper);
    return items;
  }
  function draw() {
    const gen = ++generation;
    const current = () => !closed && gen === generation;
    breadcrumb.textContent = entries.find(e => e[0] === selected)[1];
    sheet.replaceChildren();
    if (selected === 'general') {
      const items = group('外观');
      const selector = el('select', 'settings-select');
      selector.setAttribute('aria-label', '主题');
      for (const [value, label] of [['light', '浅色 · 银灰'], ['dark', '深色 · 铁灰']]) {
        const o = el('option', '', label); o.value = value; selector.append(o);
      }
      selector.value = getTheme();
      selector.onchange = () => { if (getTheme() !== selector.value) onToggleTheme(); };
      items.append(row('主题', selector));
      const loaded = /^ordo-shell-(.+)-([a-f0-9]{8})$/u.exec(document.querySelector('meta[name="ordo-build"]')?.content || '');
      if (loaded) group('关于').append(row('当前版本', el('code', 'settings-version', `${loaded[1]} · ${loaded[2]}`)));
    } else if (selected === 'agents') {
      const items = group('本地推理引擎');
      const labels = { codex: 'Codex', claude: 'Claude Code', agy: 'AGY（私域）' };
      const engines = getEngines();
      if (!engines.length) items.append(el('p', 'settings-no-value', '未取得状态'));
      for (const engine of engines) {
        const auth = engine.auth === 'authorized' ? '已授权' : engine.auth === 'unavailable' ? '未授权' : '登录未验证';
        const available = engine.installed ? auth : '未安装';
        const chip = el('span', engine.installed && engine.auth === 'authorized' ? 'engine-tag is-ok' : 'engine-tag', available);
        const state = engine.lastGeneration === 'succeeded' ? '上次生成成功'
          : engine.lastGeneration === 'failed' ? '上次生成失败' : '';
        const line = row(labels[engine.id] || engine.label, chip, state);
        if (engine.reason) {
          const detail = el('details', 'settings-detail');
          detail.append(el('summary', '', '状态详情'), el('p', 'studio-sub', engine.reason));
          line.firstChild.append(detail);
        }
        items.append(line);
      }
    } else if (selected === 'shortcuts') {
      const items = group('全局速记');
      const shell = window.ordoDesktop;
      const status = el('p', 'settings-no-value', shell?.getShortcutInfo ? '读取中…' : '仅桌面应用可用');
      items.append(status);
      if (!shell?.getShortcutInfo) return;
      shell.getShortcutInfo().then(info => {
        if (!current()) return;
        const toggle = el('input', 'settings-switch');
        toggle.type = 'checkbox';
        toggle.setAttribute('role', 'switch');
        toggle.setAttribute('aria-label', '启用全局速记');
        toggle.checked = info.enabled;
        const keys = el('input', 'settings-text');
        keys.setAttribute('aria-label', '速记快捷键');
        keys.value = info.accelerator || '';
        const actions = el('div', 'settings-controls');
        const save = button('保存', () => update(true), 'btn btn-brass is-sm');
        actions.append(keys, save);
        const err = el('p', 'panel-error settings-error');
        const shortcutStatus = info.enabled && !info.registered ? '系统未注册此快捷键' : '';
        items.replaceChildren(row('启用全局速记', toggle, shortcutStatus), row('快捷键', actions), err);
        toggle.onchange = () => update(toggle.checked);
        async function update(enabled) {
          toggle.disabled = keys.disabled = save.disabled = true;
          err.textContent = '';
          try {
            const updated = await shell.setShortcut({ enabled, accelerator: keys.value.trim() });
            if (!current()) return;
            if (updated.error) throw Error(updated.error === 'CONFLICT' ? '这个快捷键已被占用，原设置未改变。' : updated.error);
            showToast?.('快捷键已更新');
            draw();
          } catch (e) {
            if (current()) {
              toggle.checked = info.enabled;
              err.textContent = e.message;
            }
          } finally { toggle.disabled = keys.disabled = save.disabled = false; }
        }
      }).catch(e => { if (current()) status.textContent = e.message || '读取失败'; });
    } else {
      const items = group('私网配对');
      const shell = window.ordoDesktop;
      if (!shell?.getPhonePairing) { items.append(el('p', 'settings-no-value', '仅桌面应用可用')); return; }
      const results = el('div');
      const reveal = button('查看', async () => {
        reveal.disabled = true;
        try {
          const p = await shell.getPhonePairing();
          if (!current()) return;
          if (p?.available || p?.url) {
            const address = el('code', '', p.origin || p.url);
            const code = el('code', '', p.code || '不可用');
            results.replaceChildren(row('私网地址', address), row('一次性配对码', code));
          } else results.replaceChildren(el('p', 'settings-no-value', '未配置私网地址'));
        } catch (e) {
          if (current()) results.replaceChildren(el('p', 'settings-no-value', e.message || '读取失败'));
        } finally { reveal.disabled = false; }
      }, 'btn btn-ghost is-sm');
      items.append(row('配对信息', reveal), results);
    }
  }

  drawLinks(); draw();
  return () => {
    closed = true;
    document.removeEventListener('keydown', shortcut);
    window.removeEventListener('ordo:theme', syncTheme);
    root.replaceChildren();
  };
}
