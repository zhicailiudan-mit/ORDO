import { clean, clip, plain, spaces, widthOf, windowOf } from './layout.js';
import { inlineUnits } from './markdown-inline.js';
import { ink, palette } from './theme.js';

const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/u;
const atx = /^ {0,3}#{1,6}\s+(.+?)\s*$/u;
const tableCells = (line = '') => !line.includes('|') ? [] :
  line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/u).map((cell) => cell.trim().replace(/\\\|/g, '|'));

// Whitespace and CJK boundaries wrap. An oversized word/path stays one row;
// the display's horizontal viewport can reveal the rest without reflowing it.
function fold(text, width, color, formatting, first = '', hanging = '', bold = false) {
  const lines = [];
  let line = first;
  let size = widthOf(first);
  let hasText = false;
  let gap = '';
  for (const unit of inlineUnits(text, color, formatting, bold)) {
    if (unit.space) { gap += unit.draw; continue; }
    if (hasText && size + widthOf(gap) + unit.size > width) {
      lines.push(line);
      line = hanging;
      size = widthOf(hanging);
      hasText = false;
      gap = '';
    }
    if (hasText) { line += gap; size += widthOf(gap); }
    gap = '';
    line += unit.draw;
    size += unit.size;
    hasText = true;
  }
  lines.push(line);
  return lines;
}

export function renderText(value, width, { color = palette.body, markdown = true } = {}) {
  let open;
  let section = '';
  const rows = [];
  const lines = clean(value).split('\n');
  const breakBetween = () => { if (rows.at(-1)?.trim()) rows.push(''); };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const marker = markdown && fence.exec(line);
    if (open) {
      if (marker && marker[1][0] === open[0] && marker[1].length >= open.length && !marker[2].trim()) {
        open = undefined;
      } else rows.push(section + ink('▎ ', palette.rail) + ink(line, color));
      continue;
    }
    if (marker) {
      open = marker[1];
      rows.push(section + ink('▎ ' + (marker[2].trim() || 'code'), palette.meta));
      continue;
    }
    if (markdown && !line.trim()) {
      breakBetween();
      continue;
    }
    if (markdown) {
      let title = atx.exec(line)?.[1];
      if (!title && /^ {0,3}[^\s|]/u.test(line) && /^ {0,3}(?:=+|-+)\s*$/u.test(lines[i + 1] ?? '')) {
        title = line.trim();
        i++;
      }
      if (title) {
        breakBetween();
        rows.push(...fold(title.replace(/\s+#+$/u, ''), width, color, true, '', '', true));
        section = spaces(Math.min(2, Math.max(0, width - 2)));
        continue;
      }
      const headers = tableCells(line);
      const divider = tableCells(lines[i + 1]);
      if (headers.length > 1 && headers.length === divider.length &&
        divider.every((cell) => /^:?-{3,}:?$/u.test(cell)) && tableCells(lines[i + 2]).length > 1) {
        i++;
        let first = true;
        while (tableCells(lines[i + 1]).length > 1) {
          const [term, ...values] = tableCells(lines[++i]);
          if (!first) breakBetween();
          first = false;
          const label = section + ink('· ', palette.meta);
          rows.push(...fold(term || headers[0] || '条目', width, color, true, label, section + '  ', true));
          const indent = section + '  ';
          values.forEach((text, n) => {
            if (text) rows.push(...fold(headers.length > 2 && headers[n + 1] ?
              headers[n + 1] + '：' + text : text, width, color, true, indent, indent));
          });
        }
        continue;
      }
    }
    const list = markdown && /^( *)([-+*]|\d+[.)])\s+(.*)$/u.exec(line);
    if (list) {
      const ordered = /^\d/u.test(list[2]);
      const indent = section + spaces(Math.min(list[1].length, Math.floor(width / 4)));
      const lead = indent + ink(ordered ? list[2] : '·', ordered ? palette.ice : palette.meta) + ' ';
      rows.push(...fold(list[3], width, color, markdown, lead, spaces(widthOf(lead))));
    } else {
      const indent = /^ */u.exec(line)[0];
      const lead = section + spaces(Math.min(indent.length, Math.floor(width / 4)));
      rows.push(...fold(line.trimStart(), width, color, markdown, lead, lead));
    }
  }
  return rows;
}

export function textViewport(row, width, offset) {
  const size = widthOf(row);
  if (size <= width || width < 4) return clip(row, width);
  const rail = /^ *(?:▎ )?/u.exec(plain(row))[0];
  const railWidth = widthOf(rail);
  if (width - railWidth < 3) return clip(row, width);
  const available = width - railWidth;
  const from = Math.min(Math.max(0, offset), size - width + 1);
  const space = available - Number(from > 0);
  const more = from + space < size - railWidth;
  return ink(rail, palette.rail) + (from ? ink('‹', palette.meta) : '') +
    windowOf(row, space - Number(more), railWidth + from) + (more ? ink('›', palette.meta) : '');
}
