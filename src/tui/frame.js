import { hero } from './hero.js';
import { quickStart, renderCockpit } from './cockpit.js';
import { skillName } from './cockpit-data.js';
import { attachmentLabel, editorFrame } from './editor.js';
import { canvas, center, clean, clip, pad, spaces, widthOf } from './layout.js';
import { renderText, textViewport } from './markdown.js';
import { modelPanel } from './model-picker.js';
import { activityMs, badge, divider, ink, palette as p, stages } from './theme.js';

const rule = (width) => ink(divider.repeat(width), p.rail);
const weight = { bold: true };
export function elapsedTime(ms) {
  const s = Math.floor(Math.max(0, ms) / 1000);
  const digits = (number) => String(number).padStart(2, '0');
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${digits(s % 60)}s`;
  return `${Math.floor(s / 3600)}h ${digits(Math.floor(s / 60) % 60)}m ${digits(s % 60)}s`;
}
const label = (text) => ink(text, p.primary, weight);
const quiet = (text) => ink(text, p.muted);
const heading = (text) => ink(text, p.muted, weight);
const formattedEntries = new WeakMap();

function modelName(settings) {
  return settings?.model && clean(settings.model + (settings.effort ? ' / ' + settings.effort : '')).replace(/\n/g, ' ');
}

function status({ module = 'lobby', mode = 'EXPLORE', count = 0, modelSettings }, width) {
  const mark = label('◈ ORDO');
  const long = mark + quiet('   ') + label(module) + quiet(' · ' + mode);
  const detailed = long + quiet('  ·  ' + (modelName(modelSettings) || 'Codex AUTO'));
  const short = mark + quiet('  ' + module);
  let right = badge(count);
  if (widthOf(short) + widthOf(right) + 1 > width) right = badge(count, true);
  const space = width - widthOf(right) - 1;
  const left = widthOf(detailed) <= space ? detailed : widthOf(long) <= space ? long : clip(short, space);
  return width <= widthOf(right) ? clip(right, width) : pad(left, width - widthOf(right)) + right;
}

function panelLine(prefix, text, width, accent) {
  return ink('┃ ', p.rail) + ink(prefix, accent ?? p.muted, weight) +
    clip(quiet(clean(text ?? '').replace(/\n/gu, ' ')), width - widthOf('┃ ' + prefix));
}

function dashboardItem(text, width, mark, color) {
  if (width <= 2) return [clip(clean(text), width)];
  return renderText(text, width - 2, { color: p.muted, markdown: false }).map((line, i) =>
    (i ? '  ' : ink(mark + ' ', color)) + clip(line, width - 2));
}

function panels(view, width, dual) {
  const { modules = [], incidents = [], focus = [], count = 0 } = view;
  const left = Math.floor(width * 0.56);
  const right = width - left - 2;
  const moduleWidth = dual ? left - 1 : width;
  const infoWidth = dual ? right : width;
  const modulesList = [heading(`MODULES (${modules.length})`)];
  modules.forEach(({ id, name, status }, i) => {
    modulesList.push(panelLine(`${i + 1}  ${id}  `, name, moduleWidth, p.primary),
      panelLine('  ', status, moduleWidth));
  });
  const info = [heading('CURRENT FOCUS'), ...(focus.length ? focus.flatMap((line) => dashboardItem(line, infoWidth, '·', p.meta)) :
    [quiet('—')]), heading('HYGIENE LEDGER')];
  if (count) {
    info.push(...incidents.slice(0, 2).flatMap(({ description }) => dashboardItem(description, infoWidth, '▲', p.dirty)));
  } else info.push(ink('● ', p.clean) + clip(quiet('0 open incidents · 自动嗅探已挂载'), infoWidth - 2));
  if (!dual) return [...modulesList, '', ...info];
  return Array.from({ length: Math.max(modulesList.length, info.length) }, (_, i) =>
    pad(clip(modulesList[i] ?? '', moduleWidth), left) + ink('│', p.rail) + ' ' + clip(info[i] ?? '', right));
}

function home(view, width, body, dual) {
  const half = Math.floor((width - 3) / 2);
  if (width >= 8) body.push(rule(half) + ink(' ◈ ', p.rail) + rule(width - half - 3));
  return [...body, ...panels(view, width, dual), ...(view.note ? ['', ...renderText(view.note, width, { markdown: false })] : [])];
}

function tracked(text, width, offset, { mark, color, textColor, markdown = false }, entry) {
  if (width <= 2) return renderText(text, width, { color: textColor, markdown }).map((line) => clip(line, width));
  let cached = entry && formattedEntries.get(entry);
  if (cached?.width !== width) {
    const lines = renderText(text, width - 2, { color: textColor, markdown });
    cached = { width, lines };
    if (entry) formattedEntries.set(entry, cached);
  }
  return cached.lines.map((line) => ink(mark + ' ', color) + textViewport(line, width - 2, offset));
}

function archive(text, width, offset) {
  let fenced;
  const lines = clean(text).split('\n');
  return lines.flatMap((line, i) => {
    const toggler = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (toggler && !fenced) fenced = toggler[1];
    else if (toggler && toggler[1][0] === fenced[0] && toggler[1].length >= fenced.length && !toggler[2].trim()) fenced = undefined;
    const title = i === 0 || !fenced && /^── (?:state\.md|memory\.md|skills\/[a-z0-9-]+\.md|global\/(?:incidents\.json|hygiene\.md)) · (?:校准|新建|替换|追加) ──$/u.test(line);
    const old = !fenced && /^(?:原文|原样本|在此行之后)：/u.test(line);
    const proposed = !fenced && /^(?:拟写：|新增)/u.test(line);
    const value = title && i === 0 ? '归档预览 · 尚未写入' : line;
    const preview = tracked(value, width, offset, { mark: '┃', color: p.amber,
      textColor: title || proposed ? p.amber : old ? p.muted : p.body });
    return title && i > 0 ? ['', ...preview] : preview;
  });
}

function chat(view, width, offset, now, dual, onBrief) {
  if (view.approval) return [...archive(view.text ?? view.body, width, offset),
    ...(view.revising && view.waiting ? ['', activity(view, width, now)] : [])];
  const lines = [];
  if (view.cockpit) {
    const incidents = view.incidents ?? [];
    lines.push(...renderCockpit(view.cockpit, { width, dual, incidents }));
    if (view.quickStart) lines.push('', ...quickStart(view.cockpit, width, incidents));
  }
  for (const entry of view.entries ?? []) {
    if (entry.type === 'cockpit') {
      onBrief(lines.length + 1);
      lines.push('', ...renderCockpit(entry.data, { width, dual, incidents: entry.incidents }));
    } else if (entry.type === 'agent') {
      const elapsed = Number.isFinite(entry.elapsed) ? ` · ${elapsedTime(entry.elapsed)}` : '';
      lines.push('', clip(ink(`◈ ${view.module}`, p.ice, weight) +
        ink('  ·  ' + (modelName(entry.modelSettings) || 'codex') + elapsed, p.meta), width),
        ...tracked(entry.text, width, offset, { mark: '│', color: p.rail, textColor: p.body, markdown: true }, entry));
    } else if (entry.type === 'user') {
      lines.push('', ...tracked(entry.text, width, offset, { mark: '▌', color: p.ice, textColor: p.white }, entry));
      if (entry.attachment) lines.push(clip(ink('  选区 · ' + attachmentLabel(entry.attachment), p.meta), width));
    } else if (entry.type === 'alert') {
      const tip = `${entry.id} · /incident list 查看 · 误报：/incident dismiss ${entry.id} <理由>`;
      lines.push('', ...tracked('▲ HYGIENE FLAG · ' + entry.text, width, offset,
        { mark: '┃', color: p.dirty, textColor: p.dirty }),
      ...tracked(tip, width, offset, { mark: '┃', color: p.dirty, textColor: p.muted }));
    } else lines.push('', ...tracked(entry.text, width, offset, { mark: '│', color: p.rail, textColor: p.muted }));
  }
  const note = view.note || (!view.cockpit && !view.entries ? view.body : '');
  if (note) lines.push(...renderText(note, width, { markdown: false }).map((line) => textViewport(line, width, offset)));
  if (view.waiting) lines.push('', activity(view, width, now));
  return lines;
}

function activity(view, width, now) {
  const { at, lastEvent, phase, activity: detail, cancelled } = view.waiting;
  const elapsed = now - at;
  const lit = Math.floor(Math.max(0, elapsed) / activityMs) % 2 === 0;
  const [step, stage] = stages[phase];
  const title = cancelled ? '正在中止' : detail || stage;
  const hint = cancelled ? '' : now - (lastEvent ?? at) >= 90_000 ? '近期未收到进展 · Esc 中止' : 'Esc 中止';
  const indicator = ink('│ ', p.rail) + ink('◈', lit ? p.activityLit : p.activityDim);
  const base = indicator + ink(`  ${step}/03`, p.activityDim) + ink(`  ${view.module}  ·  ${title}`, p.activityLit);
  const time = elapsedTime(elapsed);
  const lead = widthOf(base) + 3 + widthOf(time) <= width ? base + ink(' · ', p.activityDim) : indicator + ' ';
  return clip(lead + ink(time, p.activityDim) + (hint ? ink(`   ${hint}`, p.activityDim) : ''), width);
}

export function terminalFrame(view, input, caret, scroll, columns, rows,
  { now = performance.now(), horizontal = 0, previousLength, jumpBrief } = {}) {
  const { width, inset } = canvas(columns);
  const chrome = rows >= 8;
  const baseRows = chrome ? 6 : 1;
  const editorLimit = Math.max(1, Math.min(6, rows - baseRows - 1));
  const editor = editorFrame(view, input, caret, width, editorLimit);
  const room = Math.max(0, rows - baseRows - editor.lines.length);
  const artwork = !view.modelMenu && view.home && hero(width, room, view.count, (view.modules ?? []).length, now);
  let latestBrief;
  let body = view.modelMenu ? modelPanel(view.modelMenu, width, room) :
    artwork ? home(view, width, artwork.lines, columns >= 100 && room >= 15) :
      chat(view, width, horizontal, now, columns >= 96, (index) => { latestBrief = index; });
  if (view.home && view.waiting) body.push(activity(view, width, now));
  if (view.home && !view.modelMenu && body.length < room) {
    const above = Math.floor((room - body.length) * 0.4);
    body = [...Array(above).fill(''), ...body];
  }
  const length = body.length;
  const held = view.modelMenu ? 0 : jumpBrief && latestBrief !== undefined ? length - room - latestBrief :
    scroll > 0 && Number.isFinite(scroll) && previousLength !== undefined ? scroll + length - previousLength : scroll;
  const offset = Math.max(0, Math.min(held, length - room));
  const visible = body.slice(Math.max(0, length - offset - room), length - offset);
  while (visible.length < room) visible.push('');
  const lobbyHint = length > room ? ' · 滚轮翻阅' : '';
  const inputHint = 'Enter 发送 · Ctrl+O 换行 · /edit 文件 · /model 选模型 · ';
  const compactAttachment = !view.modelMenu && !view.approval && editorLimit === 1 && view.attachment;
  const firstSkill = view.cockpit?.skills[0];
  const quickOnScreen = visible.some((line) => line.includes('QUICK START')) &&
    visible.some((line) => line.includes('打开随手笔记'));
  const shortcut = compactAttachment ? '已附 ' + attachmentLabel(compactAttachment) + ' · Esc 移除' :
    view.modelMenu ? '↑/↓ 移动 · Enter 确认 · Esc 返回' :
    view.reviewOther ? '输入修订要求 · Enter 生成新版 · Ctrl+O 换行 · Esc 返回预览' :
      view.revising ? 'Esc 中止修订 · 原草案保留' : view.approval ? '滚轮 / PgUp/PgDn 翻阅' :
    view.home ? '编号 / /use 进入 · @模块 问题 · /incident 台账 · /quit 退出' + lobbyHint :
    view.quickStart && !view.attachment && quickOnScreen ? '/brief 重读 · /use 切换 · /list 大厅 · Ctrl+O 换行' :
    view.quickStart && !view.attachment ? '空 Enter 续播 · 1 ' +
      (firstSkill ? '[' + clean(skillName(firstSkill)).replace(/\n/gu, ' ') + ']' : '学习起点') + ' · 2 笔记 · /brief 简报' :
    '/brief 简报 · /close 归档 · /list 大厅 · ' + inputHint + '滚轮翻阅 · Shift+←/→ 横移';
  const [top, bottom] = chrome ? [[rule(width), status(view, width), rule(width)],
    [rule(width), ...editor.lines, rule(width), center(clip(ink(shortcut, p.meta), width), width)]] :
    [[compactAttachment ? clip(quiet(shortcut), width) : status(view, width)], editor.lines];
  return { lines: [...top, ...visible, ...bottom].map((line) => spaces(inset) + clip(line, width)),
    cursorRow: rows - (chrome ? 2 : 0) - editor.lines.length + 1 + editor.row,
    cursor: inset + editor.column, offset, length, room, animatedHero: artwork?.animated };
}
