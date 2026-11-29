import { el, part, button } from './detail-ui.js';

const hasText = v => typeof v === 'string' && v.trim().length > 0;
const topicName = file => String(file || '').slice(7).replace(/\.md$/u, '');
const isPending = m => Boolean(m?.status?.includes('待征询'));
const isInactive = m => Boolean(m && (m.status === '已撤回' || m.status === '未采纳'));
const isConsAsset = u => Boolean(u?.file === 'memory.md' && u.consolidated);
const isTopicAsset = u => Boolean(u?.file?.startsWith('memory/'));
const isConsMethod = m => Boolean(m && (m.file === 'memory.md' || m.kind === 'consolidation'));
const isGlobalMethod = m => Boolean(m && (m.file === 'global/memory.md' || m.kind === 'global_promotion'));
const name = m => isGlobalMethod(m) ? '全局核心记忆'
  : m?.file === 'memory.md' ? '认知记忆归并'
  : m?.file?.startsWith('memory/') ? '主题档案 · ' + topicName(m.file)
  : m?.file?.replace(/^skills\//u, '').replace(/\.md$/u, '') || '模块方法';
const methodCls = (m, base) => base + (isGlobalMethod(m) ? ' is-global-promotion'
  : isConsMethod(m) ? ' is-consolidation' : m?.file?.startsWith('memory/') ? ' is-topic-archive' : '');
const clipLine = (text, max = 56) => {
  const first = String(text || '').replace(/\r\n?/gu, '\n').split('\n').map(s => s.trim()).find(Boolean) || '';
  const clean = first.replace(/^(?:STATUS\s*:\s*|-\s*)/iu, '').trim();
  return clean.length > max ? clean.slice(0, max) + '…' : clean;
};

function validPendingMemory(pm) {
  if (!pm || typeof pm !== 'object' || Array.isArray(pm)) return null;
  const before = typeof pm.before === 'string' ? pm.before : '', after = typeof pm.after === 'string' ? pm.after : '';
  return before || after ? { before, after, triggers: Array.isArray(pm.triggers) ? pm.triggers : [] } : null;
}

export const changeHeadline = m => isConsMethod(m) || isGlobalMethod(m)
  ? (m.expected || m.reason || clipLine(m.after, 72) || name(m))
  : (m.expected || m.after || m.reason || name(m));

export function changeDetail(m, findTurns = () => [], { historical = false } = {}) {
  const panel = el('div', 'method-body');
  const cons = isConsMethod(m), global = isGlobalMethod(m), pending = isPending(m);
  const status = historical && pending ? '本轮提案 · 当时未写入' : m.status;
  panel.append(el('small', 'ledger-source', [name(m), m.at?.slice(0, 10), status].filter(Boolean).join(' · ')));
  for (const t of m.triggers || []) if (t?.quote) panel.append(part(t.role === 'user' ? '你当时说' : '当时的回答', t.quote, 'change-trigger'));
  if (m.reason && m.reason !== changeHeadline(m)) panel.append(part('为什么改', m.reason));
  if (hasText(m.before)) panel.append(part(cons ? '归并前' : '改前', m.before, 'change-before'));
  if (hasText(m.after)) {
    const afterLabel = global
      ? (pending ? (historical ? '当时建议升入全局' : '建议升入全局') : isInactive(m) ? '当时建议升入全局' : '已升入全局')
      : (pending ? '当时建议改为' : cons ? '归并后 · 状态机与红线' : '改后');
    panel.append(part(afterLabel, m.after, 'change-after'));
  }
  if (m.expected) panel.append(part('下次应当怎样做', m.expected));
  if (m.observation) panel.append(part('后来实际观察到', m.observation));
  for (const turn of findTurns(m.turnIds || [])) panel.append(button('↳ 回到第 ' + turn.label + ' 轮', turn.go, 'source-ref'));
  return panel;
}

function assetParts(u) {
  const frag = document.createDocumentFragment(), cons = isConsAsset(u), topic = isTopicAsset(u);
  if (hasText(u.before)) frag.append(part(cons ? '归并前' : '之前', u.before, 'change-before'));
  if (hasText(u.after)) frag.append(part(u.file === 'state.md' ? '现在' : cons ? '归并后 · 状态机与红线' : topic ? '归档条目' : '新增记录', u.after, 'change-after'));
  for (const t of u.triggers || []) if (t?.quote) frag.append(part(cons || topic ? '支撑原话' : '这次谈到', t.quote, 'change-trigger'));
  return frag;
}

function pendingMemoryParts(pm) {
  const frag = document.createDocumentFragment();
  if (hasText(pm.before)) frag.append(part('原记录', pm.before, 'change-before'));
  if (hasText(pm.after)) frag.append(part('当时建议改为', pm.after, 'change-after'));
  for (const t of pm.triggers || []) if (t?.quote) frag.append(part('当时谈到', t.quote, 'change-trigger'));
  return frag;
}

export function drawMethods(root, methods, findTurns, review) {
  root.replaceChildren(el('h1', 'ledger-title', '方法怎样改变'));
  if (!methods.length) root.append(el('p', 'basis-empty', '还没有记录到方法变化。'));
  for (const [i, m] of methods.entries()) {
    const record = el('details', methodCls(m, 'method-record ledger-record')), s = el('summary');
    s.append(el('span', 'ledger-name', changeHeadline(m)), el('small', 'ledger-state', name(m)));
    record.append(s, changeDetail(m, findTurns));
    record.open = i === 0;
    root.append(record);
  }
  const pending = methods.filter(isPending);
  if (pending.length) {
    const label = pending.every(isGlobalMethod) ? '决定是否采纳全局晋升'
      : pending.some(isGlobalMethod) ? '决定是否采纳待审提案' : '决定是否采纳新方法';
    root.append(button(label, review, 'btn btn-primary'));
  }
}

export function drawCloseChanges(state) {
  const m = state.receiptChange, updates = state.receiptUpdates || [], pendingMemory = validPendingMemory(state.receiptPendingMemory);
  if (!m && !updates.length && !pendingMemory) return null;
  const section = el('section', 'close-changes');
  if (m) {
    const d = el('details', methodCls(m, 'method-record'));
    const prefix = isGlobalMethod(m)
      ? (isPending(m) ? '本轮提出全局晋升建议（当时未写入）：' : '这次的全局记忆晋升：')
      : (isPending(m) ? '本轮提出方法建议（当时未写入）：' : '这次的方法变化：');
    d.append(el('summary', '', prefix + changeHeadline(m)), changeDetail(m, () => [], { historical: true }));
    section.append(d);
  }
  for (const u of updates) {
    const cons = isConsAsset(u), topic = isTopicAsset(u);
    const d = el('details', cons ? 'method-record is-consolidation' : topic ? 'method-record is-topic-archive' : 'method-record');
    const title = u.file === 'state.md' ? '断点更新' : cons ? '记忆归并压缩' : topic ? '长期经验归档 · ' + topicName(u.file) : '新记住的经验';
    d.append(el('summary', '', title), assetParts(u));
    section.append(d);
  }
  if (pendingMemory) {
    const d = el('details', 'method-record turn-change is-pending'), snippet = clipLine(pendingMemory.after || pendingMemory.before);
    d.append(el('summary', '', snippet ? '本轮提出记忆修订 · 当时未写入：' + snippet : '本轮提出记忆修订 · 当时未写入'), pendingMemoryParts(pendingMemory));
    section.append(d);
  }
  return section;
}

export function resolveTurnChange(entry, state) {
  if (!entry || entry.role !== 'assistant' || !entry.turnId) return null;
  if (!state || state.exam || state.examRequest || state.mode === 'EXAM' || state.provider === 'agy') return null;
  const own = entry.change && typeof entry.change === 'object' && entry.change.turnId === entry.turnId ? entry.change : null;
  const top = !own && state.turnChange && typeof state.turnChange === 'object' && state.turnChange.turnId === entry.turnId ? state.turnChange : null;
  const change = own || top;
  if (!change) return null;
  const method = change.method && typeof change.method === 'object' ? change.method : null;
  const assets = Array.isArray(change.assets) ? change.assets.filter(a => a && typeof a.file === 'string') : [];
  const pendingMemory = validPendingMemory(change.pendingMemory);
  return method || assets.length || pendingMemory ? { turnId: change.turnId, method, assets, pendingMemory } : null;
}

function summarizeTurnChange(method, assets, pendingMemory) {
  const pendingMethod = isPending(method), global = isGlobalMethod(method), writtenMethod = Boolean(method && !pendingMethod && !isInactive(method));
  const hasCons = assets.some(isConsAsset), topics = assets.filter(isTopicAsset), hasTopic = topics.length > 0;
  const hasMemory = assets.some(a => a.file === 'memory.md' && !a.consolidated), hasState = assets.some(a => a.file === 'state.md');
  const topicTag = topics.length === 1 ? '长期经验归档 · ' + topicName(topics[0].file) : '长期经验归档';
  const savedLabel = [hasState && '断点', hasMemory && '新记忆', hasTopic && topicTag].filter(Boolean).join('与');
  const writtenAssetsText = hasCons ? (hasState ? '已更新断点并已归并精炼记忆' : '已归并精炼记忆') + (hasTopic ? '并归档长期经验' : '') : `已写入${savedLabel}`;
  const methodVerb = global ? '全局晋升建议' : `新方法 ${name(method)}`;

  if (pendingMemory && !method && !assets.length) {
    const target = clipLine(pendingMemory.after || pendingMemory.before);
    return { kind: 'pending', badge: '当时未写入', text: target ? `本轮提出记忆修订 · 当时未写入：${target}` : '本轮提出记忆修订 · 当时未写入' };
  }
  if (pendingMemory && (assets.length || writtenMethod)) {
    const extra = assets.length ? (hasCons ? (hasState ? '并更新断点、已归并精炼记忆' : '并已归并精炼记忆') : '并写入' + savedLabel) : '';
    const writtenPart = writtenMethod ? `${global ? '已升入全局核心记忆' : '已更新方法 ' + name(method)}${extra}` : writtenAssetsText;
    return { kind: 'mixed', badge: '已写入 + 当时提案', text: `本轮${writtenPart}；另提出记忆修订（当时未写入）` };
  }
  if (pendingMethod && !assets.length) {
    return { kind: 'pending', badge: '当时未写入', text: `本轮提出${methodVerb}${pendingMemory ? '与记忆修订' : ''} · 当时未写入：${clipLine(changeHeadline(method))}` };
  }
  if (pendingMethod && assets.length) {
    return { kind: 'mixed', badge: '已写入 + 当时提案', text: `本轮${writtenAssetsText}；另提出${methodVerb}${pendingMemory ? '与记忆修订' : ''}（当时未写入）` };
  }
  if (writtenMethod) {
    const extra = assets.length ? (hasCons ? (hasState ? '并更新断点、已归并精炼记忆' : '并已归并精炼记忆') : `并记入${savedLabel}`) : '';
    const head = global ? '本轮已升入全局核心记忆' : `本轮已更新方法 ${name(method)}`;
    return { kind: 'written', badge: '已写入', text: `${head}${extra ? '（' + extra + '）' : ''}：${clipLine(changeHeadline(method))}` };
  }
  if (assets.length) {
    const snippet = clipLine(assets[0].after);
    const label = hasCons ? '本轮' + writtenAssetsText : hasTopic && !hasState && !hasMemory ? '本轮已完成' + topicTag
      : hasTopic ? '本轮' + writtenAssetsText : hasState && hasMemory ? '本轮已更新断点并记入新记忆' : hasState ? '本轮已更新断点' : '本轮已记入新记忆';
    return { kind: 'written', badge: '已写入', text: snippet && !(hasState && (hasMemory || hasTopic)) ? `${label}：${snippet}` : label };
  }
  return { kind: 'inactive', badge: method.status || '已记录', text: `方法 ${name(method)}：${clipLine(changeHeadline(method))}` };
}

export function drawTurnChange(change) {
  const { method, assets, pendingMemory } = change;
  const { kind, badge, text } = summarizeTurnChange(method, assets, pendingMemory);
  const details = el('details', `method-record turn-change is-${kind}`);
  details.dataset.changeTurnId = change.turnId; details.dataset.changeState = kind;
  const summary = el('summary', 'turn-change-summary');
  summary.append(el('span', 'turn-change-badge', badge), el('span', 'turn-change-text', text), el('span', 'turn-change-hint', '详情'));
  details.append(summary);
  if (method) {
    const body = changeDetail(method, () => [], { historical: true });
    if (isPending(method)) body.append(el('p', 'turn-change-note',
      `该${isGlobalMethod(method) ? '跨模块全局晋升' : ''}提案在当轮仅记录为待确认草案、当时未写入；后续是否采纳以当前「方法变化」或 /evolve 为准。`));
    details.append(body);
  }
  for (const u of assets) {
    const cons = isConsAsset(u), topic = isTopicAsset(u);
    const block = el('div', 'turn-change-asset is-written-asset' + (cons ? ' is-consolidation-asset' : topic ? ' is-topic-archive-asset' : ''));
    const source = u.file === 'state.md' ? '本轮已写入 · state.md（模块断点）'
      : cons ? '本轮已归并 · memory.md（认知状态机）'
      : topic ? `本轮已归档 · ${u.file}（长期经验归档 · ${topicName(u.file)}）` : '本轮已写入 · memory.md（新增记忆）';
    block.append(el('small', 'ledger-source is-written', source), assetParts(u));
    details.append(block);
  }
  if (pendingMemory) {
    const block = el('div', 'turn-change-asset is-pending-memory');
    block.append(el('small', 'ledger-source is-pending', '本轮提出记忆修订 · memory.md（当时未写入）'), pendingMemoryParts(pendingMemory),
      el('p', 'turn-change-note', '该修订与原有记忆冲突，当轮未自动写入；后续是否采纳以当前记忆或 /evolve 为准。'));
    details.append(block);
  }
  return details;
}
