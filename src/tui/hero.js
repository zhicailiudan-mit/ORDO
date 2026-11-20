import { center, clip, pad, spaces, widthOf } from './layout.js';
import { badge, breathMs, divider, heroColor, ink, palette } from './theme.js';

const prism = [
  '        ·   ▄█▄   ·',
  '           ▄█▓█▄',
  '    ░     ▄█▓▒▓█▄     ░',
  '         ▄█▓▒░▒▓█▄',
  '  ▒     ▄█▓▒░█░▒▓█▄     ▒',
  '──┼────▄█▓▒░███░▒▓█▄────┼──',
  '──┼────▀█▓▒░███░▒▓█▀────┼──',
  '  ▒     ▀█▓▒░█░▒▓█▀     ▒',
  '         ▀█▓▒░▒▓█▀',
  '    ░     ▀█▓▒▓█▀     ░',
  '           ▀█▓█▀',
  '        ·   ▀█▀   ·',
];

const wordmark = [
  ' ██████╗  ██████╗  ██████╗   ██████╗',
  '██╔═══██╗ ██╔══██╗ ██╔══██╗ ██╔═══██╗',
  '██║   ██║ ██████╔╝ ██║  ██║ ██║   ██║',
  '██║   ██║ ██╔══██╗ ██║  ██║ ██║   ██║',
  '╚██████╔╝ ██║  ██║ ██████╔╝ ╚██████╔╝',
  ' ╚═════╝  ╚═╝  ╚═╝ ╚═════╝   ╚═════╝',
];

const title = 'Order  /  Harness  /  Hygiene';
const resolution = 'ENTER ops TO RESOLVE';
const shift = 4;
const pillarGap = 3;
const wordWidth = Math.max(...wordmark.map(widthOf), 37);
const wordColumn = Math.max(...prism.map(widthOf)) + shift + pillarGap;

function prismArt(count, now) {
  const lit = Math.floor(now / breathMs) % 2 === 0;
  return prism.map((line, i) => {
    const shade = heroColor(i / 11);
    let left = ink(line, shade);
    if ([2, 4, 7, 9].includes(i)) {
      const edge = i === 2 || i === 9 ? '░' : '▒';
      const start = line.indexOf(edge);
      const end = line.lastIndexOf(edge);
      const glow = lit ? palette.mist : palette.mistDim;
      left = line.slice(0, start) + ink(edge, glow) + ink(line.slice(start + 1, end), shade) + ink(edge, glow);
    }
    if (count && i === 5) {
      left = ink(line.slice(0, 10), shade) + ink('░  ▲  ░', lit ? palette.dirty : palette.ember) + ink(line.slice(17), shade);
    }
    return count && i >= 6 ? spaces(shift) + left : left;
  });
}

export function hero(width, room, count = 0, modules = 0, now = 0) {
  const sideBySide = width >= wordColumn + wordWidth && room >= prism.length + 1;
  // A vertically stacked hero keeps the same artwork when width is the only constraint.
  const stacked = !sideBySide && width >= wordWidth &&
    room >= prism.length + wordmark.length + 7;
  if (!sideBySide && !stacked) return { animated: false, lines: [
    ink('   ▄█▄', palette.white),
    ink('──▄█▓█▄──', palette.ice) + ink('   O R D O', palette.primary, { bold: true }),
    ink('   ▀█▀', palette.bottom),
  ].map((line) => clip(line, width)) };

  const pane = Math.min(sideBySide ? width - wordColumn : width, Math.max(wordWidth,
    widthOf(badge(Math.max(1, count)) + '  ·  ' + resolution)));
  const status = badge(count);
  const suffix = ink(count ? resolution : `${modules} MODULES READY`, palette.muted);
  const statusRows = widthOf(status + '  ·  ' + suffix) <= pane
    ? [status + ink('  ·  ', palette.muted) + suffix] : [status, suffix];
  const word = [...wordmark.map((line, i) => ink(line, heroColor(i / (wordmark.length - 1)))), '',
    ink(title, palette.muted), ink(divider.repeat(wordWidth), palette.rail), ...statusRows];
  const art = prismArt(count, now);
  if (stacked) {
    const anchor = (size) => spaces(Math.floor((width - size) / 2));
    return { animated: true, lines: [...art.map((line) => anchor(wordColumn - pillarGap) + line), '',
      ...word.map((line) => anchor(pane) + line)] };
  }
  const inset = spaces(Math.floor((width - wordColumn - pane) / 2));
  const right = ['', '', ...word];
  return { animated: true, lines: Array.from({ length: Math.max(art.length, right.length) }, (_, i) =>
    inset + pad(art[i] ?? '', wordColumn) + (right[i] ?? '')) };
}
