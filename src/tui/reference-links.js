import { reference, webURL } from '../core/references.js';
import { widthOf } from './layout.js';

const osc = /\x1b\]8;;([^\x1b]*)\x1b\\/gu;
const privateLink = /^ordo-(reference|module):(.+)$/u;

export function markLink(draw, value, kind = 'reference') {
  const url = kind === 'reference' && webURL(value);
  if (!url && kind === 'reference' && !reference(value)) return draw;
  const target = url || `ordo-${kind}:${encodeURIComponent(value.toWellFormed())}`;
  return `\x1b]8;;${target}\x1b\\${draw}\x1b]8;;\x1b\\`;
}

export function linkAt(row = '', column) {
  let active, offset = 0, from = 0;
  for (const match of row.matchAll(osc)) {
    const end = from + widthOf(row.slice(offset, match.index));
    if (active && column >= from && column < end) {
      const privateMatch = privateLink.exec(active);
      return privateMatch
        ? { kind: privateMatch[1], value: decodeURIComponent(privateMatch[2]) }
        : { kind: 'reference', value: active };
    }
    active = match[1];
    from = end;
    offset = match.index + match[0].length;
  }
}

export function terminalLinks(row, allowReferences) {
  return row.replace(osc, (whole, target) => allowReferences && !privateLink.test(target) ? whole : '');
}
