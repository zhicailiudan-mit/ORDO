import { unitLabel } from './attachments.js';
import { clip, widthOf } from './layout.js';
import { ink, palette as p } from './theme.js';

export const inputColumns = (width) => Math.max(1, width - 3);

const unitWidth = (unit, width) => Math.min(width, widthOf(unitLabel(unit)));

export function editorRows(buffer, caret, width) {
  const rows = [];
  let start = 0;
  let columns = 0;
  for (let i = 0; i < buffer.length; i++) {
    const glyph = buffer[i];
    const span = unitWidth(glyph, width);
    if (glyph === '\n' || (columns + span > width && i > start)) {
      rows.push({ start, end: i });
      start = i + Number(glyph === '\n');
      columns = 0;
    }
    if (glyph !== '\n') columns += span;
  }
  rows.push({ start, end: buffer.length });
  const row = rows.findLastIndex(({ start }) => start <= caret);
  const column = buffer.slice(rows[row].start, caret).reduce((n, glyph) => n + unitWidth(glyph, width), 0);
  return { rows, row, column };
}

export function moveCaret(buffer, caret, width, key) {
  if (key === 'home') return caret ? buffer.lastIndexOf('\n', caret - 1) + 1 : 0;
  if (key === 'end') {
    const end = buffer.indexOf('\n', caret);
    return end < 0 ? buffer.length : end;
  }
  width = inputColumns(width);
  const { rows, row, column } = editorRows(buffer, caret, width);
  const next = rows[row + (key === 'up' ? -1 : 1)];
  if (!next) return caret;
  let used = 0;
  let index = next.start;
  while (index < next.end && used + unitWidth(buffer[index], width) <= column) used += unitWidth(buffer[index++], width);
  if (index > next.start && next.end === index && buffer[index] !== '\n' && index < buffer.length) index--;
  return index;
}

export function editorFrame(view, buffer, caret, width, maxRows, compact = false) {
  const examTimedOut = Boolean(view.exam?.timedOut);
  const promptColor = view.reviewOther ? p.amber : view.exam ? (examTimedOut ? p.dirty : p.amber) : p.brass;
  const prompt = ink(compact ? '> ' : '› ', promptColor, { bold: true });
  if (view.approval && !view.reviewOther) {
    const isExam = view.approvalKind === 'exam';
    const pass = isExam && view.exam?.verdict === 'PASS';
    const caption = view.approvalKind === 'grant' ? '[y] 授权额外调用  ·  [n] 取消' : view.revising ? '正在修订草案…'
      : compact ? (isExam ? '[y] 落盘 [n] 放弃' : '[y] 写入 [n] 丢弃 [o] 修订')
      : isExam ? '[y] 落盘并结束  ·  [n] 放弃写入并结束'
        : '[y] 写入  ·  [n] 丢弃  ·  [o] Other 补充要求';
    return {
      lines: [clip(prompt + ink(caption, pass ? p.clean : p.amber), width)],
      row: 0,
      column: 1,
    };
  }
  const limit = inputColumns(width);
  const { rows, row, column } = editorRows(buffer, caret, limit);
  const start = Math.max(0, row - maxRows + 1);
  const lines = rows.slice(start, start + maxRows).map(({ start: from, end }, i) => {
    const prefix = start + i === 0 ? prompt : ink(compact ? '| ' : i === 0 ? '↑ ' : '│ ', p.rule);
    const text = buffer.slice(from, end).map((unit) => typeof unit === 'string'
      ? ink(unitLabel(unit), p.bone)
      : ink(clip(unitLabel(unit), limit), p.brass, { bold: true })).join('');
    return clip(prefix + text, width);
  });
  return { lines, row: row - start, column: Math.min(width, column + 3) };
}
