import { hero } from './hero.js';
import { quickStart, renderCockpit } from './cockpit.js';
import { skillName } from './cockpit-data.js';
import { editorFrame } from './editor.js';
import { canvas, center, clean, clip, pad, plain, spaces, widthOf } from './layout.js';
import { renderText, textViewport } from './markdown.js';
import { modelPanel } from './model-picker.js';
import { badge, divider, ink, palette as p } from './theme.js';
import { elapsedTime, waitingLines } from './waiting.js';
export { elapsedTime } from './waiting.js';

const rule = (width) => ink(divider.repeat(width), p.rail);
const weight = { bold: true };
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
  const notes = view.note ? renderText(view.note, width, { markdown: false }) : [];
  const dashboard = [...body, ...panels(view, width, dual)];
  if (!notes.length) return dashboard;
  return view.archiveReceipt ? [...notes, '', ...dashboard] : [...dashboard, '', ...notes];
}

function tracked(text, width, offset, { mark, color, textColor, markdown = false, bg }, entry) {
  if (width <= 2) return renderText(text, width, { color: textColor, markdown }).map((line) => clip(line, width));
  let cached = entry && formattedEntries.get(entry);
  if (cached?.width !== width) {
    const lines = renderText(text, width - 2, { color: textColor, markdown });
    cached = { width, lines };
    if (entry) formattedEntries.set(entry, cached);
  }
  return cached.lines.map((line) => {
    const visible = textViewport(line, width - 2, offset);
    return ink(mark + ' ', color, { bg }) + (bg ? ink(pad(plain(visible), width - 2), textColor, { bg }) : visible);
  });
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

function chat(view, width, offset, dual, onBrief) {
  if (view.approval) return archive(view.text ?? view.body, width, offset);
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
      const model = modelName(entry.modelSettings);
      lines.push('', clip(ink('◈ Codex', p.primary, weight) +
        ink(`  ·  ${view.module}${model ? '  ·  ' + model : ''}` + elapsed, p.meta), width),
        ...tracked(entry.text, width, offset, { mark: '│', color: p.rail, textColor: p.body, markdown: true }, entry));
    } else if (entry.type === 'user') {
      lines.push('', clip(ink(pad('▌ 你', width), p.ice, { bg: p.user, bold: true }), width),
        ...tracked(entry.text, width, offset, { mark: '▌', color: p.ice, textColor: p.white, bg: p.user }, entry));
    } else if (entry.type === 'alert') {
      const tip = `${entry.id} · /incident list 查看 · 误报：/incident dismiss ${entry.id} <理由>`;
      lines.push('', ...tracked('▲ HYGIENE FLAG · ' + entry.text, width, offset,
        { mark: '┃', color: p.dirty, textColor: p.dirty }),
      ...tracked(tip, width, offset, { mark: '┃', color: p.dirty, textColor: p.muted }));
    } else lines.push('', ...tracked(entry.text, width, offset, { mark: '│', color: p.rail, textColor: p.muted }));
  }
  const note = view.note || (!view.cockpit && !view.entries ? view.body : '');
  if (note) lines.push(...renderText(note, width, { markdown: false }).map((line) => textViewport(line, width, offset)));
  return lines;
}

function footerHints(view, overflowing, quickOnScreen) {
  if (view.modelMenu) return ['↑/↓ 移动', ['Enter 确认', 'Enter'], ['Esc 返回', 'Esc']];
  if (view.reviewOther) return [['Enter 生成新版', 'Enter'], ['Esc 返回预览', 'Esc'], ['Ctrl+O 换行', 'Ctrl+O']];
  if (view.revising) return [['Esc 中止修订', 'Esc'], '原草案保留'];
  if (view.approval) return [['[y] 写入', '[y]'], ['[n] 丢弃', '[n]'], ['[o] 修订', '[o]'], 'PgUp/PgDn 翻阅'];
  if (view.home) return [['编号 / /use 进入', '编号 /use'], ['@模块 问题', '@模块'], ['/incident 台账', '/incident'],
    ['/quit 退出', '/quit'], ...(overflowing ? ['滚轮翻阅'] : [])];
  if (view.quickStart && quickOnScreen) return [['/brief 重读', '/brief'], ['/use 切换', '/use'], ['/list 大厅', '/list'], ['Alt+V 贴图', 'Alt+V']];
  if (view.quickStart) {
    const skill = view.cockpit?.skills[0];
    const title = skill ? `[${clean(skillName(skill)).replace(/\n/gu, ' ')}]` : '学习起点';
    return [['空 Enter 续播', 'Enter'], [`1 ${title}`, '1'], ['2 笔记', '2'], ['/brief 简报', '/brief']];
  }
  return [['Enter 发送', 'Enter'], ['Ctrl+O 换行', 'Ctrl+O'], ['Alt+V 贴图', 'Alt+V'], ['/open 文件', '/open'],
    ['/brief 简报', '/brief'], ['/close 归档', '/close'], ['/list 大厅', '/list'], ['/model 模型', '/model']];
}

function footer(view, width, overflowing, quickOnScreen) {
  if (view.inputNotice && !view.modelMenu) return clip(ink(view.inputNotice, p.muted), width);
  const separator = ' · ';
  const chosen = [];
  let free = width;
  for (const hint of footerHints(view, overflowing, quickOnScreen)) {
    const [full, short = full] = Array.isArray(hint) ? hint : [hint];
    const needed = widthOf(short) + (chosen.length ? widthOf(separator) : 0);
    if (needed > free) continue;
    chosen.push({ full, short });
    free -= needed;
  }
  const visible = chosen.map(({ full, short }) => {
    const extra = widthOf(full) - widthOf(short);
    if (extra > free) return short;
    free -= extra;
    return full;
  });
  return ink(visible.join(separator), p.muted);
}

export function terminalFrame(view, input, caret, scroll, columns, rows,
  { now = performance.now(), horizontal = 0, previousLength, jumpBrief, quote } = {}) {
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
      chat(view, width, horizontal, columns >= 96, (index) => { latestBrief = index; });
  const wait = !view.modelMenu && view.waiting ? waitingLines(view, width, room, now, quote) : [];
  if (wait.length && room > 0) {
    if (body.length && room > wait.length) body.push('');
    body.push(...wait);
  }
  if (view.home && !view.modelMenu && body.length < room) {
    const above = Math.floor((room - body.length) * 0.4);
    body = [...Array(above).fill(''), ...body];
  }
  const length = body.length;
  const held = view.modelMenu ? 0 : jumpBrief && latestBrief !== undefined ? length - room - latestBrief :
    scroll > 0 && Number.isFinite(scroll) && previousLength !== undefined ? scroll + length - previousLength : scroll;
  const offset = Math.max(0, Math.min(held, length - room));
  const start = Math.max(0, length - offset - room);
  const visible = body.slice(start, length - offset);
  while (visible.length < room) visible.push('');
  const quickOnScreen = visible.some((line) => line.includes('QUICK START')) &&
    visible.some((line) => line.includes('打开随手笔记'));
  const [top, bottom] = chrome ? [[rule(width), status(view, width), rule(width)],
    [rule(width), ...editor.lines, rule(width), center(footer(view, width, length > room, quickOnScreen), width)]] :
    [[room === 0 && wait.length ? wait[0] : status(view, width)], editor.lines];
  const waitFrom = Math.max(length - wait.length, start);
  const waitCount = wait.length ? Math.max(0, length - offset - waitFrom) : 0;
  const waitRows = !room && wait.length ? { from: 0, count: 1 } : waitCount &&
    { from: top.length + waitFrom - start, count: waitCount };
  return { lines: [...top, ...visible, ...bottom].map((line) => spaces(inset) + clip(line, width)),
    cursorRow: rows - (chrome ? 2 : 0) - editor.lines.length + 1 + editor.row,
    cursor: inset + editor.column, offset, length, room, waitRows, animatedHero: artwork?.animated };
}
