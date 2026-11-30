import { fetchReviewSource, fetchWeeklyReview } from './api-v1.js';
import { el } from './detail-ui.js';

function shiftMonday(weekOf, deltaDays) {
  const base = weekOf ? new Date(`${weekOf}T00:00:00Z`) : new Date();
  if (!weekOf) {
    const day = base.getUTCDay();
    const diff = day === 0 ? -6 : 1 - day;
    base.setUTCDate(base.getUTCDate() + diff);
  }
  base.setUTCDate(base.getUTCDate() + deltaDays);
  return base.toISOString().slice(0, 10);
}

export function renderWeeklyStudio(root, { onJumpModule, showToast }) {
  const ctl = new AbortController();
  let weekOf = null;
  let data = null;
  let sourcePreview = null;

  root.textContent = '';
  const pad = el('div', 'studio-pad');
  root.append(pad);

  async function load(targetWeek = null) {
    weekOf = targetWeek;
    sourcePreview = null;
    pad.textContent = '正在汇总本周独立证据…';
    try {
      data = await fetchWeeklyReview(weekOf, ctl.signal);
      weekOf = data.weekOf || weekOf;
      draw();
    } catch (e) {
      if (e.name !== 'AbortError') pad.replaceChildren(el('p', 'panel-error', e.message || '读取本周回顾失败'));
    }
  }

  async function openSource(item) {
    const key = item?.source?.key;
    if (!item?.moduleId || !key) return;
    try {
      const res = await fetchReviewSource(item.moduleId, key, item.source?.id || null, ctl.signal);
      sourcePreview = { item, res };
      draw();
    } catch (e) {
      showToast?.(e.message || '读取出处片段失败');
    }
  }

  function buildColumn(title, items, kind) {
    const col = el('section', 'weekly-col');
    const h = el('h3');
    h.append(el('span', '', title), el('span', 'studio-sub', String(items.length)));
    col.append(h);
    if (!items.length) {
      col.append(el('p', 'basis-empty', '本周暂无记录'));
      return col;
    }
    for (const item of items) {
      const b = el('button', 'weekly-item'); b.type = 'button';
      b.dataset.weeklyKind = kind;
      b.append(el('span', 'weekly-item-title', item.label || item.kind || '记录'));
      const meta = el('div', 'weekly-item-meta');
      meta.append(el('span', '', item.moduleId || ''));
      if (item.kind === 'pass' || item.kind === 'gap') {
        meta.append(el('span', item.kind === 'pass' ? 'is-pass' : 'is-gap', item.kind.toUpperCase()));
      } else if (item.at) {
        meta.append(el('span', '', String(item.at).slice(0, 10)));
      }
      b.append(meta);
      b.onclick = () => void openSource(item);
      col.append(b);
    }
    return col;
  }

  function draw() {
    pad.textContent = '';
    const head = el('div', 'studio-head');
    const hl = el('div');
    hl.append(
      el('h1', '', '本周回顾'),
      el('p', 'studio-sub', `${data?.weekStart || weekOf || ''} 至 ${data?.weekEndExclusive || ''} · 仅汇总独立确认的推进、方法与闭卷检验（零模型调用）`),
    );
    const nav = el('div', 'studio-bar');
    const prev = el('button', 'btn btn-ghost', '← 上一周'); prev.type = 'button';
    prev.onclick = () => void load(shiftMonday(data?.weekStart || weekOf, -7));
    const cur = el('button', 'btn btn-ghost', '本周'); cur.type = 'button';
    cur.onclick = () => void load(null);
    const next = el('button', 'btn btn-ghost', '下一周 →'); next.type = 'button';
    next.onclick = () => void load(shiftMonday(data?.weekStart || weekOf, 7));
    nav.append(prev, cur, next);
    head.append(hl, nav);
    pad.append(head);

    const work = Array.isArray(data?.work) ? data.work : [];
    const methods = Array.isArray(data?.methods) ? data.methods : [];
    const ability = Array.isArray(data?.ability) ? data.ability : [];

    if (!work.length && !methods.length && !ability.length) {
      pad.append(el('div', 'empty-state', '本周暂无已确认的独立证据'));
      return;
    }

    const grid = el('div', 'weekly-grid');
    grid.append(
      buildColumn('本周推进', work, 'work'),
      buildColumn('方法变化', methods, 'methods'),
      buildColumn('能力检验', ability, 'ability'),
    );
    pad.append(grid);

    if (sourcePreview) {
      const { item, res } = sourcePreview;
      const card = el('section', 'studio-card');
      card.dataset.weeklySource = 'open';
      const sh = el('div', 'studio-head');
      sh.append(el('h3', '', `出处核验 · ${item.moduleId} / ${res.key || item.source?.key}`));
      const sbar = el('div', 'studio-bar');
      if (onJumpModule && item.moduleId) {
        const go = el('button', 'btn btn-brass', '前往模块查看 ↗'); go.type = 'button'; go.style.height = '30px';
        go.onclick = () => onJumpModule(item.moduleId, item.source?.key);
        sbar.append(go);
      }
      const cls = el('button', 'ghost-btn', '关闭'); cls.type = 'button';
      cls.onclick = () => { sourcePreview = null; draw(); };
      sbar.append(cls);
      sh.append(sbar);
      card.append(sh, el('pre', 'diff-box', res.text || '（无内容）'));
      pad.append(card);
    }
  }

  void load(null);
  return () => { ctl.abort(); root.textContent = ''; };
}

function engineSettings(engines) {
  const card = el('section', 'studio-card');
  card.append(el('h3', '', 'Agent 配置'), el('p', 'studio-sub', '本地推理引擎。各模块使用的引擎可在模块设置中切换。'));
  const names = { codex: 'Codex', claude: 'Claude Code', agy: 'AGY（私域）' };
  for (const eng of engines) {
    const ok = eng.installed && eng.auth === 'ready';
    const label = !eng.installed ? '未安装' : ok ? '就绪' : eng.auth === 'unauthenticated' ? '未登录' : '待验证';
    const row = el('div', 'engine-row');
    row.append(el('span', '', names[eng.id] || eng.label || eng.id), el('span', ok ? 'engine-tag is-ok' : 'engine-tag is-warn', label));
    if (eng.reason) row.title = eng.reason;
    card.append(row);
  }
  if (!engines.length) card.append(el('p', 'studio-sub', '尚未取得本地引擎状态。'));
  return card;
}

export function renderSettingsStudio(root, { getTheme, onToggleTheme, showToast, getEngines }) {
  root.textContent = '';
  const pad = el('div', 'studio-pad');
  pad.append(el('div', 'studio-head').appendChild(el('h1', '', '桌面与终端设置')).parentElement);
  pad.append(engineSettings(getEngines()));
  const redraw = () => renderSettingsStudio(root, { getTheme, onToggleTheme, showToast, getEngines });

  // 1. Appearance
  const themeCard = el('section', 'studio-card');
  themeCard.append(el('h3', '', '外观主题'), el('p', 'studio-sub', '深炭黑适合长时间沉浸阅读，暖纸白适合明亮日光环境。'));
  const tBtn = el('button', 'btn btn-ghost', getTheme() === 'dark' ? '切换到暖纸白（浅色）' : '切换到深炭黑（深色）');
  tBtn.type = 'button';
  tBtn.onclick = () => { onToggleTheme(); redraw(); };
  themeCard.append(tBtn);
  pad.append(themeCard);

  // 2. Electron Quick Capture Shortcut
  const scCard = el('section', 'studio-card');
  scCard.append(el('h3', '', '全局快速速记快捷键'));
  if (window.ordoDesktop?.getShortcutInfo) {
    const status = el('p', 'studio-sub', '正在读取快捷键状态…');
    scCard.append(status);
    window.ordoDesktop.getShortcutInfo().then(info => {
      status.textContent = `当前快捷键：${info.accelerator || '未设置'} · ${info.registered ? '已注册生效' : (info.enabled ? '未注册（可能与其他软件冲突）' : '已停用')}`;
      const row = el('div', 'pair-form');
      const inp = el('input', 'text-field'); inp.value = info.accelerator || 'CommandOrControl+Shift+O';
      const save = el('button', 'btn btn-brass', '保存快捷键'); save.type = 'button';
      save.onclick = async () => {
        const res = await window.ordoDesktop.setShortcut({ enabled: true, accelerator: inp.value.trim() });
        showToast?.(res.registered ? `已启用快捷键 ${res.accelerator}` : (res.error || '注册失败'));
        redraw();
      };
      const off = el('button', 'btn btn-ghost', info.enabled ? '停用快捷键' : '启用快捷键'); off.type = 'button';
      off.onclick = async () => {
        await window.ordoDesktop.setShortcut({ enabled: !info.enabled, accelerator: inp.value.trim() });
        showToast?.(!info.enabled ? '已启用全局速记' : '已停用全局速记');
        redraw();
      };
      row.append(inp, save, off);
      scCard.append(row);
    }).catch(() => { status.textContent = '读取快捷键状态失败。'; });
  } else {
    scCard.append(el('p', 'studio-sub', '全局速记快捷键在 ORDO 桌面客户端（Electron）中可用。'));
  }
  pad.append(scCard);

  // 3. Phone Pairing
  const pairCard = el('section', 'studio-card');
  pairCard.append(el('h3', '', '手机伴侣连接'));
  if (window.ordoDesktop?.getPhonePairing) {
    const infoEl = el('div', 'field-stack');
    infoEl.append(el('p', 'studio-sub', '正在获取手机配对信息…'));
    pairCard.append(infoEl);
    window.ordoDesktop.getPhonePairing().then(p => {
      infoEl.textContent = '';
      if (p?.url) infoEl.append(el('p', 'studio-sub', `局域网访问地址：${p.url}`));
      if (p?.code) infoEl.append(el('p', 'studio-sub', `一次性配对码：${p.code}`));
      if (!p?.url && !p?.code) infoEl.append(el('p', 'studio-sub', p?.note || '请在桌面端运行配对命令后用手机浏览器扫码或输入配对码。'));
    }).catch(() => { infoEl.textContent = '暂无法读取手机配对信息。'; });
  } else {
    pairCard.append(el('p', 'studio-sub', '在 ORDO 桌面端查看局域网地址与一次性配对码，私域模块永远不会向手机端暴露。'));
  }
  pad.append(pairCard);

  root.append(pad);
  return () => { root.textContent = ''; };
}
