import { stripVTControlCharacters } from 'node:util';

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const wide = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Regional_Indicator}\p{Emoji_Presentation}\u1100-\u115f\u2e80-\u303e\u3190-\u33ff\ua000-\ua4cf\ufe10-\ufe19\ufe30-\ufe6b\uff01-\uff60\uffe0-\uffe6\u{1b000}-\u{1b2ff}\u{20000}-\u{3fffd}]/u;
const zero = /^[\p{Mark}\p{Cf}\p{Cc}]+$/u;
const stylePattern = /\x1b(?:\[[\d;]*m|\]8;;[^\x1b]*\x1b\\)/g;
const linkClose = '\x1b]8;;\x1b\\';

export const segments = (text) => Array.from(segmenter.segment(text), ({ segment }) => segment);
export const cells = (segment) => !segment || zero.test(segment) ? 0
  : wide.test(segment) || /\ufe0f|\u20e3/u.test(segment) ? 2 : 1;
export const plain = stripVTControlCharacters;
export const widthOf = (text) => segments(plain(text)).reduce((width, segment) => width + cells(segment), 0);
export const clean = (text) => plain(text).replace(/\r\n?/g, '\n').replace(/\t/g, '    ')
  .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '');

export const spaces = (n) => ' '.repeat(Math.max(0, n));
export const pad = (text, width) => text + spaces(width - widthOf(text));
export const center = (text, width) => spaces(Math.floor((width - widthOf(text)) / 2)) + text;
export const spread = (left, right, width) => {
  const gap = width - widthOf(left) - widthOf(right);
  return gap >= 1 ? left + spaces(gap) + right : clip(left, Math.max(0, width - widthOf(right) - 1)) + ' ' + right;
};

export function* wrapColumns(text, first, following = first) {
  const glyphs = segments(text);
  let at = 0, from = 0, limit = Math.max(1, first);
  while (at < glyphs.length) {
    let end = at, width = 0, boundary, seenText = false;
    while (end < glyphs.length) {
      const glyph = glyphs[end];
      const span = cells(glyph);
      if (end > at && width + span > limit) break;
      width += span;
      end++;
      seenText ||= /\S/u.test(glyph);
      if (seenText && /[\s/\\,;(:[{，、；：]/u.test(glyph)) boundary = { end, width };
    }
    if (end < glyphs.length && boundary && boundary.width >= limit / 3) ({ end, width } = boundary);
    yield { text: glyphs.slice(at, end).join(''), from, width };
    from += width;
    at = end;
    limit = Math.max(1, following);
  }
}

// Preserve active SGR/OSC8 state across horizontal slices; a split wide glyph
// leaves a blank cell so downstream column positions never drift by one.
export function windowOf(text, width, from = 0) {
  if (width <= 0) return '';
  if (from === 0 && widthOf(text) <= width) return text;
  let drawn = '';
  let column = 0;
  let index = 0;
  let linked = false;
  let activeSgr = '';
  let activeLink = '';
  let started = false;
  const finish = () => drawn + (linked ? linkClose : '') + '\x1b[0m';
  const end = from + width;
  for (const match of [...text.matchAll(stylePattern), { index: text.length, 0: '' }]) {
    for (const glyph of segments(text.slice(index, match.index))) {
      const next = column + cells(glyph);
      if (column >= end) return finish();
      if (next > from && column < end) {
        if (!started) {
          if (activeLink) { drawn += activeLink; linked = true; }
          if (activeSgr) drawn += activeSgr;
          started = true;
        }
        drawn += column >= from && next <= end
          ? glyph
          : spaces(Math.min(end, next) - Math.max(column, from));
      }
      column = next;
    }
    const token = match[0];
    if (token) {
      if (token.startsWith('\x1b]8;')) {
        activeLink = token === linkClose ? '' : token;
        if (started) { drawn += token; linked = token !== linkClose; }
      } else {
        activeSgr = token === '\x1b[0m' || token === '\x1b[m' ? '' : activeSgr + token;
        if (started) drawn += token;
      }
    }
    index = match.index + token.length;
  }
  return finish();
}

export function clip(text, width) {
  if (width <= 0) return '';
  return widthOf(text) <= width ? text : windowOf(text, width - 1) + '…';
}

export function canvas(columns) {
  // Reserve the rightmost physical column to prevent VT autowrap bleed.
  const available = Math.max(1, columns - 1);
  const compact = columns <= 56;
  const margin = compact ? 0 : 1;
  const width = Math.min(104, Math.max(1, available - margin * 2));
  return { width, inset: Math.floor((available - width) / 2), compact };
}
