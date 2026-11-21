import { cells, plain, segments, widthOf, windowOf } from './layout.js';
import { linkAt } from './reference-links.js';

const compare = (a, b) => a.row - b.row || a.column - b.column;
const selected = (frame, row) => row >= frame.bodyFrom && row < frame.bodyFrom + frame.room;
const reverse = '\x1b[7m';

// Mouse positions address terminal cells, including the second half of a wide glyph.
function glyphBoundary(row, col, end) {
  let from = 0;
  for (const glyph of segments(plain(row))) {
    const to = from + cells(glyph);
    if (col < to) return end ? to : from;
    from = to;
  }
  return from;
}

function selectionRows(frame, start, finish) {
  const [first, last] = compare(start, finish) <= 0 ? [start, finish] : [finish, start];
  const rows = [];
  for (let y = first.row; y <= last.row; y++) {
    const line = frame.lines[y] ?? '';
    const raw = plain(line).slice(frame.inset);
    // Keep the indentation *after* a TUI rail; omit the rail itself.
    const rail = /^ *(?:┃ |│ )(?:↳ )?/u.exec(raw)?.[0] ?? '';
    const from = glyphBoundary(line, Math.max(frame.inset + widthOf(rail), y === first.row ? first.column : 0), false);
    const end = y === last.row ? glyphBoundary(line, last.column, true) : widthOf(line);
    rows.push({ y, from, end: Math.max(from, end) });
  }
  return rows;
}

export function createPointer() {
  let gesture;
  function cancel() { gesture = undefined; }
  function update(frame) {
    if (!gesture) return frame.lines;
    const { base, start, finish } = gesture;
    if (frame.inset !== base.inset || frame.bodyFrom !== base.bodyFrom || frame.columns !== base.columns ||
        frame.rows !== base.rows || frame.offset !== base.offset || frame.module !== base.module) cancel();
    if (!gesture || !finish) return frame.lines;
    const selection = selectionRows(base, start, finish);
    if (selection.some(({ y }) => frame.lines[y] !== base.lines[y])) { cancel(); return frame.lines; }
    const lines = [...frame.lines];
    for (const { y, from, end } of selection) {
      if (from === end) continue;
      const line = lines[y];
      lines[y] = windowOf(line, from) + reverse + windowOf(line, end - from, from)
        .replace(/\x1b\[[\d;]*m/gu, '$&' + reverse) + '\x1b[0m' + windowOf(line, widthOf(line) - end, end);
    }
    return lines;
  }

  function event({ type, right, row, column }, frame, allowLinks) {
    if (!frame) return;
    if (type === 'press') {
      cancel();
      if (!selected(frame, row) || column < frame.inset || column >= frame.columns - 1) return;
      const link = allowLinks && linkAt(frame.lines[row], column);
      if (right) return link?.kind === 'reference' ? { type: 'copy', value: link.value } : undefined;
      gesture = { base: frame, start: { row, column }, link };
      return;
    }
    if (right || !gesture) return;
    const { base, start, link } = gesture;
    const point = { row: Math.max(base.bodyFrom, Math.min(row, base.bodyFrom + base.room - 1)),
      column: Math.max(base.inset, Math.min(column, base.columns - 2)) };
    if (type === 'move') {
      if (compare(start, point) || gesture.finish) gesture.finish = point;
      return;
    }
    const dragged = gesture.finish || compare(start, point);
    cancel();
    if (dragged) {
      if (compare(start, point) === 0) return;
      const value = selectionRows(base, start, point).map(({ y, from, end }) =>
        plain(windowOf(base.lines[y], end - from, from)).trimEnd()).join('\n').replace(/(?:^\n+|\n+$)/gu, '');
      return value.trim() ? { type: 'copy', value } : undefined;
    }
    const current = allowLinks && linkAt(frame.lines[row], column);
    if (link && current?.kind === link.kind && current.value === link.value) return { type: link.kind, value: link.value };
  }

  return { update, event, cancel };
}
