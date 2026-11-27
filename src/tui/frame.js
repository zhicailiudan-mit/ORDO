import { formatCountdown } from '../core/exam.js';
import { hero, renderLobby } from './hero.js';
import { quickStart, renderCockpit } from './cockpit.js';
import { skillName } from './cockpit-data.js';
import { editorFrame } from './editor.js';
import { canvas, clean, clip, plain, spaces, spread, widthOf, wrapColumns } from './layout.js';
import { renderText, textViewport } from './markdown.js';
import { modelPanel } from './model-picker.js';
import { badge, divider, faultDivider, ink, palette as p } from './theme.js';
import { elapsedTime, waitingLines } from './waiting.js';
export { elapsedTime } from './waiting.js';

const weight = { bold: true };
const formattedEntries = new WeakMap();
const chipPattern = /(\[(?:image|doc|file|paste) #\d+(?: · [^\]]+)?\])/gu;

function modelName(settings) {
  return settings?.model && clean(settings.model + (settings.effort ? ' / ' + settings.effort : '')).replace(/\n/g, ' ');
}

function examClock(exam, clock) {
  if (!exam) return undefined;
  const remaining = exam.durationMs - (clock - exam.startedAt);
  const timedOut = exam.timedOut || remaining <= 0;
  return { timedOut, clock: formatCountdown(remaining) };
}

function status({ module = 'lobby', mode = 'EXPLORE', count = 0, modelSettings, exam }, width, clock, compact) {
  const brand = ink('ORDO', p.bone, weight);
  const timer = examClock(exam, clock);
  const examTag = timer && ink(compact ? `EXAM ${timer.clock}` : timer.timedOut ? `EXAM · ${timer.clock} 超时` : `EXAM · ${timer.clock}`,
    timer.timedOut ? p.dirty : p.amber, weight);
  const examShort = timer && ink(`EXAM ${timer.clock}`, timer.timedOut ? p.dirty : p.amber, weight);
  const scope = module === 'lobby'
    ? ink('  lobby', p.graphite)
    : ink('  ' + module, p.silver) + (compact && mode === 'EXPLORE' ? '' : ink(compact ? ' / ' : ' · ', p.dim) +
      (examTag ?? ink(mode, mode === 'GATE' ? p.dirty : p.graphite, { bold: mode === 'GATE' })));
  const shortLeft = brand + ink('  ' + module, p.graphite) + (examShort ? ' ' + examShort : '');
  const fullLeft = brand + scope;
  const model = modelName(modelSettings);
  let right = badge(count, false, compact);
  if (widthOf(shortLeft) + widthOf(right) + 2 > width) right = badge(count, true, compact);
  if (width <= widthOf(right)) return clip(right, width);
  const modelRight = !compact && model && module !== 'lobby' ? ink(model, p.dim) + '   ' + right : '';
  if (modelRight && widthOf(fullLeft) + widthOf(modelRight) + 2 <= width) return spread(fullLeft, modelRight, width);
  const space = width - widthOf(right) - 2;
  const left = widthOf(fullLeft) <= space ? fullLeft
    : compact && widthOf(shortLeft) > space ? clip(examShort || brand, Math.max(0, space))
      : clip(shortLeft, Math.max(0, space));
  return spread(left, right, width);
}

function styleUserLine(raw) {
  let out = '';
  let last = 0;
  for (const match of raw.matchAll(chipPattern)) {
    if (match.index > last) out += ink(raw.slice(last, match.index), p.bone);
    out += ink(match[0], p.brass, weight);
    last = match.index + match[0].length;
  }
  return out + ink(raw.slice(last), p.bone);
}

function userLines(text, width, offset, entry, compact) {
  const room = Math.max(1, width - 2);
  let cached = entry && formattedEntries.get(entry);
  if (cached?.width !== width) {
    const lines = clean(text).split('\n').flatMap((line) => line
      ? [...wrapColumns(line, room)].map(({ text: part }) => styleUserLine(part)) : ['']);
    cached = { width, lines };
    if (entry) formattedEntries.set(entry, cached);
  }
  return cached.lines.map((line) => width <= 2
    ? clip(line, width)
    : ink(compact ? '| ' : '┃ ', p.brass) + textViewport(line, room, offset));
}

function agentLines(text, width, offset, entry, compact) {
  let cached = entry && formattedEntries.get(entry);
  if (cached?.width !== width || cached?.compact !== compact) {
    cached = { width, compact, lines: renderText(text, width, { color: p.silver, markdown: true, compact }) };
    if (entry) formattedEntries.set(entry, cached);
  }
  return cached.lines.map((line) => textViewport(line, width, offset));
}

function tracked(text, width, offset, { mark, color, textColor }) {
  if (width <= 2) return renderText(text, width, { color: textColor, markdown: false }).map((line) => clip(line, width));
  return renderText(text, width - 2, { color: textColor, markdown: false }).map((line) =>
    ink(mark + ' ', color) + textViewport(line, width - 2, offset));
}

function examPreview(text, width, offset, verdict, compact) {
  const accent = verdict === 'PASS' ? p.clean : p.amber;
  return clean(text).split('\n').flatMap((line, i) => {
    if (!line.trim()) return [''];
    const heading = i === 0 || /^── .+ ──$/u.test(line);
    const meta = /^(?:主题|结论)：/u.test(line);
    return tracked(line, width, offset, {
      mark: compact ? '|' : '┃',
      color: accent,
      textColor: heading ? accent : meta ? p.silver : p.bone,
    });
  });
}

function archive(text, width, offset, compact) {
  let fenced;
  return clean(text).split('\n').flatMap((line, i) => {
    const toggler = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (toggler && !fenced) fenced = toggler[1];
    else if (toggler && toggler[1][0] === fenced[0] && toggler[1].length >= fenced.length && !toggler[2].trim()) fenced = undefined;
    const title = i === 0 || (!fenced && /^── (?:state\.md|memory\.md|skills\/[a-z0-9-]+\.md|global\/(?:incidents\.json|hygiene\.md)) · (?:校准|新建|替换|追加) ──$/u.test(line));
    const old = !fenced && /^(?:原文|原样本|在此行之后)：/u.test(line);
    const proposed = !fenced && /^(?:拟写：|新增)/u.test(line);
    const value = i === 0 && line.startsWith('归档预览') ? '归档预览 · 尚未写入' : line;
    const preview = tracked(value, width, offset, {
      mark: compact ? '|' : '┃', color: p.amber,
      textColor: title ? p.amber : proposed ? p.bone : old ? p.graphite : p.silver,
    });
    return title && i > 0 ? ['', ...preview] : preview;
  });
}

function chat(view, width, offset, dual, onBrief, compact) {
  if (view.approval) {
    return view.approvalKind === 'exam'
      ? examPreview(view.text ?? view.body, width, offset, view.exam?.verdict, compact)
      : archive(view.text ?? view.body, width, offset, compact);
  }
  const lines = [];
  if (view.cockpit) {
    const incidents = view.incidents ?? [];
    lines.push(...renderCockpit(view.cockpit, { width, dual, incidents, compact }));
    if (view.cockpit.recent) {
      const { status, user } = view.cockpit.recent;
      lines.push(clip(ink((status === 'complete' ? '最近提问：' : '上轮未完成：') + clean(user).replace(/\s+/gu, ' '), p.silver), width));
    }
    if (view.quickStart) lines.push(...quickStart(view.cockpit, width, incidents, compact));
  }
  for (const entry of view.entries ?? []) {
    if (entry.type === 'cockpit') {
      onBrief(lines.length + 1);
      lines.push('', ...renderCockpit(entry.data, { width, dual, incidents: entry.incidents, compact }));
    } else if (entry.type === 'agent') {
      const gap = compact ? ' / ' : '  ·  ';
      const elapsed = Number.isFinite(entry.elapsed) ? gap + elapsedTime(entry.elapsed) : '';
      const model = modelName(entry.modelSettings);
      const meta = compact ? elapsed + (model ? gap + model : '') : (model ? gap + model : '') + elapsed;
      lines.push('', clip(ink(view.mounted?.foreground?.provider === 'agy' ? 'agy' : 'Codex', p.graphite, weight) + ink(meta, p.dim), width),
        ...agentLines(entry.text, width, offset, entry, compact));
    } else if (entry.type === 'user') {
      lines.push('', ...userLines(entry.text, width, offset, entry, compact));
    } else if (entry.type === 'alert') {
      const tip = `/incident list 查看 · 误报：/incident dismiss ${entry.id} <理由>`;
      lines.push('',
        ...tracked(`${entry.reopened ? '卫生返工' : 'HYGIENE'} · ${entry.id}  ${entry.text}`, width, offset, { mark: compact ? '|' : '┃', color: p.dirty, textColor: p.dirty }),
        ...tracked(tip, width, offset, { mark: compact ? '|' : '┃', color: p.dirty, textColor: p.graphite }));
    } else {
      lines.push('', ...tracked(entry.text, width, offset, { mark: compact ? '|' : '│', color: p.rule, textColor: p.graphite }));
    }
  }
  const note = view.note || (!view.cockpit && !view.entries ? view.body : '');
  if (note) lines.push(...renderText(note, width, { color: p.silver, markdown: false }).map((line) => textViewport(line, width, offset)));
  return lines;
}

function footerHints(view, overflowing, quickOnScreen) {
  if (view.modelMenu) return ['↑/↓ 移动', ['Enter 确认', 'Enter'], ['Esc 返回', 'Esc']];
  if (view.reviewOther) return [['Enter 生成新版', 'Enter'], ['Esc 返回预览', 'Esc'], ['Ctrl+O 换行', 'Ctrl+O']];
  if (view.revising) return [['Esc 中止修订', 'Esc'], '原草案保留'];
  const page = view.scrollKeys ? ['↑/↓ 翻页', '↑/↓'] : ['PgUp/PgDn 翻阅', 'PgUp/PgDn'];
  if (view.approvalKind === 'exam') return [['[y] 落盘并结束', '[y]'], ['[n] 放弃并结束', '[n]'], page];
  if (view.approvalKind === 'grant') return [['[y] 授权', '[y]'], ['[n] 取消', '[n]'], page];
  if (view.approval) return [['[y] 写入', '[y]'], ['[n] 丢弃', '[n]'], ['[o] 修订', '[o]'], page];
  if (view.home) return [...(view.archiveReceipt && overflowing ? [page] : []), ['点击模块或输入编号', '点选模块'], ['@模块 提问', '@模块'], '拖选复制', ['/incident 台账', '/incident'],
    ['/quit 退出', '/quit'], ...(overflowing && !view.archiveReceipt ? ['滚轮翻阅'] : [])];
  if (view.exam) return [['Enter 作答', 'Enter'], ['Ctrl+O 换行', 'Ctrl+O'], ['/exam end 结案落盘', '/exam end'], ['/exam abort 取消', '/exam abort']];
  if (view.examRequest) return [['Enter 确认考核范围', 'Enter'], ['/exam abort 取消', '/exam abort']];
  const activity = view.module === 'ops' ? ['/incident list 台账', '/incident list'] :
    view.mounted?.hasGoal && view.mounted?.foreground?.provider !== 'agy' ? ['/open goal 目标地图', '/open goal'] : ['/brief 当前定位', '/brief'];
  if (view.quickStart && quickOnScreen) return [['/brief 简报', '/brief'], ['/evolve 复盘', '/evolve'], activity, ['/use 切换', '/use'], ['/list 大厅', '/list'], ['Alt+V 贴图', 'Alt+V']];
  if (view.quickStart) {
    const skill = view.cockpit?.skills[0];
    const title = skill ? `[${clean(skillName(skill)).replace(/\n/gu, ' ')}]` : '学习起点';
    return [['Enter 续播', 'Enter'], [`1 ${title}`, '1'], ['2 笔记', '2'], activity];
  }
  return [['Enter 发送', 'Enter'], ...(overflowing ? [page] : []),
    ['Ctrl+O 换行', 'Ctrl+O'], ['Alt+V 贴图', 'Alt+V'], ['点击打开 / 拖选复制', '拖选复制'], activity, ['/open 文件', '/open'],
    ['/brief 简报', '/brief'], ['/close 查看并结束', '/close'], ['/list 大厅', '/list'], ['/model 模型', '/model']];
}

function footer(view, width, overflowing, quickOnScreen, compact) {
  if (view.inputNotice && !view.modelMenu) return clip(ink(view.inputNotice, p.graphite), width);
  const separator = compact ? '  ' : ' · ';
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
  return ink(visible.join(separator), p.dim);
}

export function terminalFrame(view, input, caret, scroll, columns, rows,
  { now = performance.now(), clock = Date.now(), horizontal = 0, previousLength, jumpBrief, quote } = {}) {
  const { width, inset, compact } = canvas(columns);
  const chrome = rows >= 7;
  const baseRows = chrome ? 4 : 1;
  const editorLimit = Math.max(1, Math.min(6, rows - baseRows - 1));
  const editor = editorFrame(view, input, caret, width, editorLimit, compact);
  const room = Math.max(0, rows - baseRows - editor.lines.length);
  const dual = columns >= 96;
  const artwork = !view.modelMenu && view.home && hero(width, room, view.count, (view.modules ?? []).length, now, compact);
  let latestBrief;
  let body = view.modelMenu ? modelPanel(view.modelMenu, width, room)
    : artwork ? renderLobby(view, width, artwork.lines, dual && room >= 15, compact)
      : chat(view, width, horizontal, dual, (index) => { latestBrief = index; }, compact);
  const wait = !view.modelMenu && view.waiting ? waitingLines(view, width, room, now, quote, compact) : [];
  if (wait.length && room > 0) {
    if (body.length && room > wait.length) body.push('');
    body.push(...wait);
  }
  if (view.home && !view.modelMenu && !compact && body.length < room) {
    body = [...Array(Math.floor((room - body.length) * 0.3)).fill(''), ...body];
  }
  const length = body.length;
  const held = view.modelMenu ? 0
    : jumpBrief && latestBrief !== undefined ? length - room - latestBrief
      : scroll > 0 && Number.isFinite(scroll) && previousLength !== undefined ? scroll + length - previousLength : scroll;
  const offset = Math.max(0, Math.min(held, length - room));
  const start = Math.max(0, length - offset - room);
  const visible = body.slice(start, length - offset);
  while (visible.length < room) visible.push('');
  const quickOnScreen = visible.some((line) => plain(line).includes('开局  ')) &&
    visible.some((line) => plain(line).includes('随手笔记'));
  const timer = examClock(view.exam, clock);
  const rule = (compact ? '-' : divider).repeat(width);
  const fault = (compact ? '-' : faultDivider).repeat(width);
  const topLine = view.count ? ink(fault, p.dirtyDim)
    : timer ? ink(rule, timer.timedOut ? p.dirtyDim : p.amber) : ink(rule, p.rule);
  const bottomLine = view.approvalKind === 'exam'
    ? ink(rule, view.exam?.verdict === 'PASS' ? p.clean : p.amber)
    : view.approval ? ink(rule, p.amber)
      : timer ? ink(rule, timer.timedOut ? p.dirtyDim : p.amber)
        : view.mode === 'GATE' ? ink(fault, p.dirtyDim) : ink(rule, p.rule);
  const [top, bottom] = chrome
    ? [[status(view, width, clock, compact), topLine], [bottomLine, ...editor.lines, footer(view, width, length > room, quickOnScreen, compact)]]
    : [[room === 0 && wait.length ? wait[0] : status(view, width, clock, compact)], editor.lines];
  const waitFrom = Math.max(length - wait.length, start);
  const waitCount = wait.length ? Math.max(0, length - offset - waitFrom) : 0;
  const waitRows = !room && wait.length ? { from: 0, count: 1 }
    : waitCount ? { from: top.length + waitFrom - start, count: waitCount } : undefined;
  return {
    lines: [...top, ...visible, ...bottom].map((line) => spaces(inset) + clip(line, width)),
    cursorRow: rows - (chrome ? 1 : 0) - editor.lines.length + 1 + editor.row,
    cursor: inset + editor.column,
    offset, length, room, inset, bodyFrom: top.length, waitRows, animatedHero: artwork?.animated,
  };
}
