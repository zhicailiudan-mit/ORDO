import { fetchInput } from './api.js';
import { el, part } from './detail-ui.js';

const LAYERS = { overview: '全貌定位', mechanism: '机制流转', local: '局部深挖', skeleton: '代码骨架', concept: '高维抽象' };
const EPISODES = {
  mismatch: { label: 'Δ 错位转向', cls: 'is-mismatch' },
  shift: { label: '⇄ 当轮换挡', cls: 'is-shift' },
  transfer: { label: '✦ 推演命中', cls: 'is-transfer' },
};

function postureBlock(posture, state) {
  if (state?.exam || state?.examRequest || state?.mode === 'EXAM' || state?.provider === 'agy') return null;
  if (!posture || typeof posture !== 'object' || Array.isArray(posture) || typeof posture.layer !== 'string') return null;
  const layerKey = posture.layer.trim();
  if (!layerKey) return null;
  const layerLabel = Object.hasOwn(LAYERS, layerKey) ? LAYERS[layerKey] : layerKey;
  const rawAssumed = typeof posture.assumed === 'string' ? posture.assumed.trim() : '';
  const isNone = !rawAssumed || rawAssumed === 'none';

  const card = el('section', 'posture-record');
  card.dataset.postureLayer = layerKey;
  const head = el('div', 'posture-head');
  head.append(el('span', 'posture-kicker', '本轮认知姿态'), el('span', 'posture-layer', layerLabel));
  const assumed = el('p', 'posture-assumed');
  assumed.append(
    el('span', 'posture-label', '默认已知：'),
    el('span', isNone ? 'posture-value is-none' : 'posture-value', isNone ? '无前置假设' : rawAssumed),
  );
  card.append(head, assumed);

  const ep = posture.episode;
  if (ep && typeof ep === 'object' && !Array.isArray(ep) && typeof ep.kind === 'string' && Object.hasOwn(EPISODES, ep.kind)) {
    const meta = EPISODES[ep.kind];
    const reason = typeof ep.reason === 'string' ? ep.reason.trim() : '';
    const row = el('div', 'posture-episode ' + meta.cls);
    row.dataset.episodeKind = ep.kind;
    row.append(el('span', 'posture-episode-tag', meta.label));
    if (reason) row.append(el('span', 'posture-episode-reason', reason));
    card.append(row);
  }
  return card;
}

export function appendNoOriginal(body, entry, state) {
  const posture = postureBlock(entry.basis?.posture, state);
  if (posture) body.append(posture);
  body.append(el('p', '', '这轮没有可查看的输入原文。不会用现在的文件还原。'));
  const b = entry.basis;
  if (!b) return;
  const values = [
    ...(b.context || []),
    ...(b.skills || []).map(s => s.id + ' · ' + s.version),
    ...(b.attachments || []).map(a => '附件 · ' + a),
  ];
  if (!values.length && !b.indexed?.length) return;
  const d = el('details');
  d.append(el('summary', '', '这轮留下了哪些投递记录？'));
  if (values.length) d.append(part('已记录', values.join('\n')));
  if (b.indexed?.length) d.append(part('仅登记 · 无读取回执', b.indexed.join('\n')));
  body.append(d);
}

export function appendSnapshot(body, data, entry, state) {
  const posture = postureBlock(entry.basis?.posture, state);
  if (posture) body.append(posture);
  const ctxt = data.context;
  if (ctxt) {
    const labels = { initial: '开场时发给 Agent 的上下文', updated: '本轮更新后的上下文', inherited: '沿用的上下文 · 本轮没有重发' };
    const d = el('details', 'input-context');
    d.open = ctxt.state !== 'inherited';
    const pre = el('pre', '', ctxt.text);
    pre.tabIndex = 0;
    pre.setAttribute('aria-label', '实际会话上下文');
    d.append(el('summary', '', labels[ctxt.state] || '会话上下文'), pre);
    if (ctxt.truncated) d.append(el('small', '', '达到展示上限，以上为节选。'));
    body.append(d);
  }
  if (data.tools?.length) {
    const d = el('details', 'available-tools');
    d.append(el('summary', '', '可调用的工具 · ' + data.tools.length), el('pre', '', data.tools.join('\n')));
    body.append(d);
  }
  for (const [i, event] of (data.events || []).entries()) {
    const cls = event.kind === 'steer' ? 'input-steer' : event.kind === 'tool' ? 'input-tool' : '';
    const p = part((i + 1) + ' · ' + (event.label || (event.kind === 'steer' ? '带外校准提示' : '输入')), event.text, cls);
    if (event.kind) p.dataset.eventKind = event.kind;
    if (event.truncated) p.append(el('small', '', '内容过长，仅展示已保留片段。'));
    body.append(p);
  }
  if (data.omitted) body.append(el('p', '', '另有 ' + data.omitted + ' 项未保留。'));
}

export function createInputDrawer({ drawer, titleEl, bodyEl, closeBtn, onOpenChange, onAuthRequired }) {
  let request = null;
  let activeTurnId = null;
  let activeToggle = null;

  function close({ restoreFocus = true } = {}) {
    request?.abort();
    request = null;
    const prevToggle = activeToggle;
    if (prevToggle) prevToggle.setAttribute('aria-expanded', 'false');
    activeTurnId = null;
    activeToggle = null;
    drawer.hidden = true;
    drawer.dataset.turnId = '';
    bodyEl.replaceChildren();
    onOpenChange?.(false);
    if (restoreFocus && prevToggle?.isConnected) prevToggle.focus({ preventScroll: true });
  }

  async function open(entry, state, toggleBtn, turnLabel = '') {
    if (!drawer.hidden && activeTurnId === entry.turnId) {
      close({ restoreFocus: true });
      return;
    }
    request?.abort();
    if (activeToggle && activeToggle !== toggleBtn) activeToggle.setAttribute('aria-expanded', 'false');
    activeTurnId = entry.turnId;
    activeToggle = toggleBtn || null;
    if (activeToggle) activeToggle.setAttribute('aria-expanded', 'true');

    titleEl.textContent = turnLabel ? `第 ${turnLabel} 轮 · 本轮输入` : '本轮输入';
    drawer.dataset.turnId = entry.turnId || '';
    drawer.hidden = false;
    onOpenChange?.(true);
    requestAnimationFrame(() => closeBtn.focus({ preventScroll: true }));

    if (!state.capabilities?.input) {
      bodyEl.replaceChildren();
      appendNoOriginal(bodyEl, entry, state);
      return;
    }

    bodyEl.textContent = '正在读取这轮的发送记录…';
    const ctl = (request = new AbortController());
    try {
      const data = await fetchInput(state.module, state.closeRevision, entry.turnId, ctl.signal);
      if (request !== ctl || drawer.hidden) return;
      bodyEl.replaceChildren();
      appendSnapshot(bodyEl, data, entry, state);
    } catch (e) {
      if (request !== ctl || drawer.hidden || e?.name === 'AbortError') return;
      bodyEl.replaceChildren();
      if (e.status === 401) {
        close({ restoreFocus: false });
        onAuthRequired?.(e.message || '');
        return;
      }
      if (e.status === 404) appendNoOriginal(bodyEl, entry, state);
      else bodyEl.append(el('p', '', e.status === 409 ? '这轮输入已不可查看。' : e.message || '本轮输入读取失败。'));
    }
  }

  closeBtn.addEventListener('click', () => close({ restoreFocus: true }));

  return {
    open,
    close,
    get isOpen() { return !drawer.hidden; },
  };
}
