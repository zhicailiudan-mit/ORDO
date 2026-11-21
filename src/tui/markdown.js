import { codeHighlighter } from './code-highlight.js';
import { clean, clip, plain, spaces, widthOf, windowOf, wrapColumns } from './layout.js';
import { inlineUnits } from './markdown-inline.js';
import { divider, ink, palette as p } from './theme.js';

const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/u;
const atx = /^ {0,3}#{1,6}\s+(.+?)\s*$/u;
const tableCells = (line = '') => !line.includes('|') ? [] :
  line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/u).map((cell) => cell.trim().replace(/\\\|/g, '|'));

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
    if (size + unit.size <= width) {
      line += unit.draw;
      size += unit.size;
    } else {
      for (const part of wrapColumns(plain(unit.draw), width - size, width - widthOf(hanging))) {
        if (part.from) {
          lines.push(line);
          line = hanging;
          size = widthOf(hanging);
        }
        line += windowOf(unit.draw, part.width, part.from);
        size += part.width;
      }
    }
    hasText = true;
  }
  lines.push(line);
  return lines;
}

function codeHeader(info, width, section, rule) {
  const label = info || 'code';
  const room = Math.max(0, width - widthOf(section));
  const prefix = ink(rule + ' ', p.rule) + ink(label, p.graphite);
  const tail = room - widthOf(prefix) - 1;
  return clip(section + prefix + (tail > 0 ? ' ' + ink(rule.repeat(tail), p.rule) : ''), width);
}

function codeFooter(width, section, rule) {
  const room = Math.max(1, width - widthOf(section));
  return section + ink(rule.repeat(room), p.rule);
}

function literal(line, width, section, highlight, color, compact) {
  const rail = section + ink(compact ? '| ' : '│ ', p.rule);
  const room = width - widthOf(rail);
  const styled = highlight?.(line);
  if (widthOf(line) <= room) return [rail + (styled?.draw ?? ink(line, color))];
  const gutter = widthOf(styled?.gutter ?? '') <= room - 6 ? styled?.gutter ?? '' : '';
  const gutterWidth = widthOf(gutter);
  const marker = room - gutterWidth >= 8 ? (compact ? '> ' : '↳ ') : '';
  const align = room >= 40 ? gutterWidth : 0;
  const continuation = rail + spaces(align) + ink(marker, p.dim);
  const first = room - gutterWidth;
  const body = line.slice(gutter.length);
  return [...wrapColumns(body, first, room - align - marker.length)].map((part, i) => {
    if (!styled) return (i ? continuation : rail) + ink(part.text, color);
    return (i ? continuation : rail) + (i
      ? windowOf(styled.draw, part.width, gutterWidth + part.from)
      : windowOf(styled.draw, gutterWidth + part.width));
  });
}

export function renderText(value, width, { color = p.silver, markdown = true, compact = false } = {}) {
  const rule = compact ? '-' : divider;
  const bullet = compact ? '-' : '·';
  let open;
  let section = '';
  const rows = [];
  const lines = clean(value).split('\n');
  const breakBetween = () => { if (rows.at(-1)?.trim()) rows.push(''); };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const marker = markdown && fence.exec(line);
    if (open) {
      if (marker && marker[1][0] === open.fence[0] && marker[1].length >= open.fence.length && !marker[2].trim()) {
        rows.push(codeFooter(width, section, rule));
        open = undefined;
      } else rows.push(...literal(line, width, section, open.highlight, color, compact));
      continue;
    }
    if (marker) {
      const info = marker[2].trim();
      open = { fence: marker[1], highlight: codeHighlighter(info, color) };
      rows.push(codeHeader(info, width, section, rule));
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
      const sep = tableCells(lines[i + 1]);
      if (headers.length > 1 && headers.length === sep.length &&
        sep.every((cell) => /^:?-{3,}:?$/u.test(cell)) && tableCells(lines[i + 2]).length > 1) {
        i++;
        let first = true;
        while (tableCells(lines[i + 1]).length > 1) {
          const [term, ...values] = tableCells(lines[++i]);
          if (!first) breakBetween();
          first = false;
          const label = section + ink(bullet + ' ', p.dim);
          rows.push(...fold(term || headers[0] || '条目', width, color, true, label, section + '  ', true));
          const indent = section + '  ';
          values.forEach((text, n) => {
            if (text) rows.push(...fold(headers.length > 2 && headers[n + 1]
              ? headers[n + 1] + '：' + text : text, width, color, true, indent, indent));
          });
        }
        continue;
      }
    }
    const list = markdown && /^( *)([-+*]|\d+[.)])\s+(.*)$/u.exec(line);
    if (list) {
      const ordered = /^\d/u.test(list[2]);
      const indent = section + spaces(Math.min(list[1].length, Math.floor(width / 4)));
      const lead = indent + ink(ordered ? list[2] : bullet, ordered ? p.brass : p.graphite) + ' ';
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
  const rail = /^ *(?:[│|] )?/u.exec(plain(row))[0];
  const railWidth = widthOf(rail);
  if (width - railWidth < 3) return clip(row, width);
  const available = width - railWidth;
  const from = Math.min(Math.max(0, offset), size - width + 1);
  const space = available - Number(from > 0);
  const more = from + space < size - railWidth;
  return ink(rail, p.rule) + (from ? ink('‹', p.graphite) : '') +
    windowOf(row, space - Number(more), railWidth + from) + (more ? ink('›', p.graphite) : '');
}
