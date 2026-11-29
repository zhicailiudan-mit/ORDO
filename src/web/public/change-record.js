import { el, part, button } from './detail-ui.js';

const isConsAsset = u => Boolean(u?.file === 'memory.md' && u.consolidated);
const isConsMethod = m => Boolean(m && (m.file === 'memory.md' || m.kind === 'consolidation'));
const name = m => m?.file === 'memory.md' ? '认知记忆归并' : m?.file?.replace(/^skills\//u, '').replace(/\.md$/u, '') || '模块方法';
const clipLine = (text, max = 56) => {
  const first = String(text || '').replace(/\r\n?/gu, '\n').split('\n').map(s => s.trim()).find(Boolean) || '';
  const clean = first.replace(/^(?:STATUS\s*:\s*|-\s*)/iu, '').trim();
  return clean.length > max ? clean.slice(0, max) + '…' : clean;
};

function validPendingMemory(pm) {
  if (!pm || typeof pm !== 'object' || Array.isArray(pm)) return null;
  const before = typeof pm.before === 'string' ? pm.before : '';
  const after = typeof pm.after === 'string' ? pm.after : '';
  const triggers = Array.isArray(pm.triggers) ? pm.triggers : [];
  return before || after ? { before, after, triggers } : null;
}

export const changeHeadline = m => isConsMethod(m)
  ? (m.expected || m.reason || clipLine(m.after, 72) || name(m))
  : (m.expected || m.after || m.reason || name(m));

export function changeDetail(m, findTurns = () => [], { historical = false } = {}) {
  const panel = el('div', 'method-body');
  const cons = isConsMethod(m);
  const status = historical && m.status === '待征询' ? '本轮提案 · 当时未写入' : m.status;
  panel.append(el('small', 'ledger-source', [name(m), m.at?.slice(0, 10), status].filter(Boolean).join(' · ')));
  for (const t of m.triggers || []) {
    if (t?.quote) panel.append(part(t.role === 'user' ? '你当时说' : '当时的回答', t.quote, 'change-trigger'));
  }
  if (m.reason && m.reason !== changeHeadline(m)) panel.append(part('为什么改', m.reason));
  if (m.before) panel.append(part(cons ? '归并前' : '改前', m.before, 'change-before'));
  if (m.after) panel.append(part(m.status === '待征询' ? '当时建议改为' : cons ? '归并后 · 状态机与红线' : '改后', m.after, 'change-after'));
  if (m.expected) panel.append(part('下次应当怎样做', m.expected));
  if (m.observation) panel.append(part('后来实际观察到', m.observation));
  for (const turn of findTurns(m.turnIds || [])) panel.append(button('↳ 回到第 ' + turn.label + ' 轮', turn.go, 'source-ref'));
  return panel;
}

function assetParts(u) {
  const frag = document.createDocumentFragment();
  const cons = isConsAsset(u);
  if (u.before) frag.append(part(cons ? '归并前' : '之前', u.before, 'change-before'));
  if (u.after) frag.append(part(u.file === 'state.md' ? '现在' : cons ? '归并后 · 状态机与红线' : '新增记录', u.after, 'change-after'));
  const quoteLabel = cons ? '支撑原话' : '这次谈到';
  for (const t of u.triggers || []) if (t?.quote) frag.append(part(quoteLabel, t.quote, 'change-trigger'));
  return frag;
}

function pendingMemoryParts(pm) {
  const frag = document.createDocumentFragment();
  if (pm.before) frag.append(part('原记录', pm.before, 'change-before'));
  if (pm.after) frag.append(part('当时建议改为', pm.after, 'change-after'));
  for (const t of pm.triggers || []) if (t?.quote) frag.append(part('当时谈到', t.quote, 'change-trigger'));
  return frag;
}

export function drawMethods(root, methods, findTurns, review) {
  root.replaceChildren(el('h1', 'ledger-title', '方法怎样改变'));
  if (!methods.length) root.append(el('p', 'basis-empty', '还没有记录到方法变化。'));
  for (const [i, m] of methods.entries()) {
    const record = el('details', isConsMethod(m) ? 'method-record ledger-record is-consolidation' : 'method-record ledger-record');
    const s = el('summary');
    s.append(el('span', 'ledger-name', changeHeadline(m)), el('small', 'ledger-state', name(m)));
    record.append(s, changeDetail(m, findTurns));
    record.open = i === 0;
    root.append(record);
  }
  if (methods.some(m => m.status?.includes('待征询'))) root.append(button('决定是否采纳新方法', review, 'btn btn-primary'));
}

export function drawCloseChanges(state) {
  const m = state.receiptChange, updates = state.receiptUpdates || [];
  const pendingMemory = validPendingMemory(state.receiptPendingMemory);
  if (!m && !updates.length && !pendingMemory) return null;
  const section = el('section', 'close-changes');
  if (m) {
    const d = el('details', isConsMethod(m) ? 'method-record is-consolidation' : 'method-record');
    const prefix = m.status === '待征询' ? '本轮提出方法建议（当时未写入）：' : '这次的方法变化：';
    d.append(el('summary', '', prefix + changeHeadline(m)), changeDetail(m, () => [], { historical: true }));
    section.append(d);
  }
  for (const u of updates) {
    const cons = isConsAsset(u);
    const d = el('details', cons ? 'method-record is-consolidation' : 'method-record');
    d.append(el('summary', '', u.file === 'state.md' ? '断点更新' : cons ? '记忆归并压缩' : '新记住的经验'), assetParts(u));
    section.append(d);
  }
  if (pendingMemory) {
    const d = el('details', 'method-record turn-change is-pending');
    const snippet = clipLine(pendingMemory.after || pendingMemory.before);
    d.append(
      el('summary', '', snippet ? '本轮提出记忆修订 · 当时未写入：' + snippet : '本轮提出记忆修订 · 当时未写入'),
      pendingMemoryParts(pendingMemory),
    );
    section.append(d);
  }
  return section;
}

export function resolveTurnChange(entry, state) {
  if (!entry || entry.role !== 'assistant' || !entry.turnId) return null;
  if (!state || state.exam || state.examRequest || state.mode === 'EXAM' || state.provider === 'agy') return null;
  const own = entry.change && typeof entry.change === 'object' && entry.change.turnId === entry.turnId ? entry.change : null;
  const top = !own && state.turnChange && typeof state.turnChange === 'object' && state.turnChange.turnId === entry.turnId
    ? state.turnChange : null;
  const change = own || top;
  if (!change) return null;
  const method = change.method && typeof change.method === 'object' ? change.method : null;
  const assets = Array.isArray(change.assets) ? change.assets.filter(a => a && typeof a.file === 'string') : [];
  const pendingMemory = validPendingMemory(change.pendingMemory);
  return method || assets.length || pendingMemory ? { turnId: change.turnId, method, assets, pendingMemory } : null;
}

function summarizeTurnChange(method, assets, pendingMemory) {
  const pendingMethod = method?.status === '待征询';
  const inactiveMethod = Boolean(method && (method.status === '已撤回' || method.status === '未采纳'));
  const writtenMethod = Boolean(method && !pendingMethod && !inactiveMethod);
  const hasCons = assets.some(isConsAsset);
  const hasMemory = assets.some(a => a.file === 'memory.md');
  const hasState = assets.some(a => a.file === 'state.md');
  const savedLabel = hasState && hasMemory ? '断点与新记忆' : hasState ? '断点' : '新记忆';
  const writtenAssetsText = hasCons
    ? (hasState ? '已更新断点并已归并精炼记忆' : '已归并精炼记忆')
    : `已写入${savedLabel}`;

  if (pendingMemory && !method && !assets.length) {
    const target = clipLine(pendingMemory.after || pendingMemory.before);
    return { kind: 'pending', badge: '当时未写入', text: target ? `本轮提出记忆修订 · 当时未写入：${target}` : '本轮提出记忆修订 · 当时未写入' };
  }
  if (pendingMemory && (assets.length || writtenMethod)) {
    const consSuffix = hasState ? '并更新断点、已归并精炼记忆' : '并已归并精炼记忆';
    const writtenPart = writtenMethod
      ? `已更新方法 ${name(method)}${assets.length ? (hasCons ? consSuffix : '并写入' + savedLabel) : ''}`
      : writtenAssetsText;
    return { kind: 'mixed', badge: '已写入 + 当时提案', text: `本轮${writtenPart}；另提出记忆修订（当时未写入）` };
  }
  if (pendingMethod && !assets.length) {
    const extra = pendingMemory ? '与记忆修订' : '';
    return { kind: 'pending', badge: '当时未写入', text: `本轮提出新方法 ${name(method)}${extra} · 当时未写入：${clipLine(changeHeadline(method))}` };
  }
  if (pendingMethod && assets.length) {
    const extra = pendingMemory ? '与记忆修订' : '';
    return { kind: 'mixed', badge: '已写入 + 当时提案', text: `本轮${writtenAssetsText}；另提出新方法 ${name(method)}${extra}（当时未写入）` };
  }
  if (writtenMethod) {
    const extra = assets.length ? (hasCons ? (hasState ? '并更新断点、已归并精炼记忆' : '并已归并精炼记忆') : `并记入${savedLabel}`) : '';
    return { kind: 'written', badge: '已写入', text: `本轮已更新方法 ${name(method)}${extra ? '（' + extra + '）' : ''}：${clipLine(changeHeadline(method))}` };
  }
  if (assets.length) {
    const snippet = clipLine(assets[0].after);
    const label = hasCons
      ? (hasState ? '本轮已更新断点并已归并精炼记忆' : '本轮已归并精炼记忆')
      : hasState && hasMemory ? '本轮已更新断点并记入新记忆' : hasState ? '本轮已更新断点' : '本轮已记入新记忆';
    return { kind: 'written', badge: '已写入', text: snippet && !(hasState && hasMemory) ? `${label}：${snippet}` : label };
  }
  return { kind: 'inactive', badge: method.status || '已记录', text: `方法 ${name(method)}：${clipLine(changeHeadline(method))}` };
}

export function drawTurnChange(change) {
  const { method, assets, pendingMemory } = change;
  const { kind, badge, text } = summarizeTurnChange(method, assets, pendingMemory);
  const details = el('details', `method-record turn-change is-${kind}`);
  details.dataset.changeTurnId = change.turnId;
  details.dataset.changeState = kind;

  const summary = el('summary', 'turn-change-summary');
  summary.append(el('span', 'turn-change-badge', badge), el('span', 'turn-change-text', text), el('span', 'turn-change-hint', '详情'));
  details.append(summary);

  if (method) {
    const body = changeDetail(method, () => [], { historical: true });
    if (method.status === '待征询') {
      body.append(el('p', 'turn-change-note', '该提案在当轮仅记录为待确认草案、当时未写入；后续是否采纳以当前「方法变化」或 /evolve 为准。'));
    }
    details.append(body);
  }
  for (const u of assets) {
    const cons = isConsAsset(u);
    const block = el('div', cons ? 'turn-change-asset is-written-asset is-consolidation-asset' : 'turn-change-asset is-written-asset');
    const source = u.file === 'state.md' ? '本轮已写入 · state.md（模块断点）'
      : cons ? '本轮已归并 · memory.md（认知状态机）' : '本轮已写入 · memory.md（新增记忆）';
    block.append(el('small', 'ledger-source is-written', source), assetParts(u));
    details.append(block);
  }
  if (pendingMemory) {
    const block = el('div', 'turn-change-asset is-pending-memory');
    block.append(
      el('small', 'ledger-source is-pending', '本轮提出记忆修订 · memory.md（当时未写入）'),
      pendingMemoryParts(pendingMemory),
      el('p', 'turn-change-note', '该修订与原有记忆冲突，当轮未自动写入；后续是否采纳以当前记忆或 /evolve 为准。'),
    );
    details.append(block);
  }
  return details;
}
