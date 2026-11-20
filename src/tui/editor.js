import { basename } from 'node:path';
import { cells, clean, clip } from './layout.js';
import { ink, palette as p } from './theme.js';

export const inputColumns = (width) => Math.max(1, width - 3);

export function attachmentLabel({ path, first, last, modified }) {
  const range = first === last ? first : first + '–' + last;
  return clean(basename(path)).replace(/\n/g, ' ') + ':' + range + (modified ? '（未保存）' : '');
}

export function editorRows(buffer, caret, width) {
  const rows = [];
  let start = 0;
  let columns = 0;
  for (let i = 0; i < buffer.length; i++) {
    const glyph = buffer[i];
    const span = cells(glyph);
    if (glyph === '\n' || columns + span > width && i > start) {
      rows.push({ start, end: i });
      start = i + Number(glyph === '\n');
      columns = 0;
    }
    if (glyph !== '\n') columns += span;
  }
  rows.push({ start, end: buffer.length });
  const row = rows.findLastIndex(({ start }) => start <= caret);
  const column = buffer.slice(rows[row].start, caret).reduce((n, glyph) => n + cells(glyph), 0);
  return { rows, row, column };
}

export function moveCaret(buffer, caret, width, key) {
  if (key === 'home') return caret ? buffer.lastIndexOf('\n', caret - 1) + 1 : 0;
  if (key === 'end') {
    const end = buffer.indexOf('\n', caret);
    return end < 0 ? buffer.length : end;
  }
  const { rows, row, column } = editorRows(buffer, caret, inputColumns(width));
  const next = rows[row + (key === 'up' ? -1 : 1)];
  if (!next) return caret;
  let used = 0;
  let index = next.start;
  while (index < next.end && used + cells(buffer[index]) <= column) used += cells(buffer[index++]);
  if (index > next.start && next.end === index && buffer[index] !== '\n' && index < buffer.length) index--;
  return index;
}

export function editorFrame(view, buffer, caret, width, maxRows) {
  const prompt = ink('❯ ', view.reviewOther ? p.amber : p.ice, { bold: true });
  if (view.approval && !view.reviewOther) return { lines: [clip(prompt + ink(view.revising ? '正在修订草案…' :
    '[y] 写入  [n] 丢弃  [o] Other · 补充要求', p.amber), width)],
    row: 0, column: 1 };
  const attached = !view.approval && !view.modelMenu && view.attachment;
  const showAttachment = attached && maxRows >= 2;
  if (showAttachment) maxRows--;
  const { rows, row, column } = editorRows(buffer, caret, inputColumns(width));
  const start = Math.max(0, row - maxRows + 1);
  const lines = rows.slice(start, start + maxRows).map(({ start: from, end }, i) => {
    const prefix = start + i === 0 ? prompt : ink(i === 0 ? '↑ ' : '│ ', p.rail);
    return clip(prefix + ink(buffer.slice(from, end).join(''), p.white), width);
  });
  if (showAttachment) lines.unshift(clip(ink('  已附 ' + attachmentLabel(attached) + ' · Esc 移除', p.muted), width));
  return { lines, row: row - start + Number(Boolean(showAttachment)), column: Math.min(width, column + 3) };
}
