import { center, clean, clip, pad, spaces, spread, widthOf, wrapColumns } from './layout.js';
import { renderText } from './markdown.js';
import { markLink } from './reference-links.js';
import { breathMs, divider, faultDivider, ink, palette as p } from './theme.js';

const letters = [
  '▄█████▄   ██████▄   ██████▄   ▄█████▄',
  '██   ██   ██   ██   ██   ██   ██   ██',
  '██   ██   ██████▀   ██   ██   ██   ██',
  '██   ██   ██  ▀█▄   ██   ██   ██   ██',
  '▀█████▀   ██   ██   ██████▀   ▀█████▀',
];

const wordWidth = 37;
const fullWidth = 43;
const shear = 2;
const weight = { bold: true };
const heading = (text) => ink(text, p.graphite, weight);
const subtitle = 'ORDER · HARNESS · HYGIENE';
const cleanScale = '┼─────┴─────┴─────┴─────┴─────┴─────┼';

function middleRow(count, lit) {
  const shade = p.metal[2];
  const bore = count ? ink('▪', lit ? p.dirty : p.dirtyDim, weight) : ink('·', lit ? p.brass : p.brassDim);
  const flank = count ? ink(faultDivider, lit ? p.dirty : p.dirtyDim) : ink('┼', p.rule);
  const inner = ink('██ ', shade) + bore + ink(' ██   ██████▀   ██   ██   ██ ', shade) + bore + ink(' ██', shade);
  return flank + '  ' + inner + '  ' + flank;
}

function monogram(count, lit) {
  return letters.map((row, i) => i === 2
    ? middleRow(count, lit)
    : spaces(count && i >= 3 ? 3 + shear : 3) + ink(row, p.metal[i]));
}

function rulerLine(count, lit) {
  if (!count) return spaces(3) + ink(cleanScale, p.rule);
  return spaces(3) + ink('┼╌╌╌╌╌┴╌╌╌╌╌╌', p.dirtyDim) +
    ink('  ! FAULT  ', lit ? p.dirty : p.dirtyDim, weight) + ink('╌╌╌╌╌╌┴╌╌╌╌╌┼', p.dirtyDim);
}

function captionLine(count, modules) {
  if (count) return spaces(3) + spread(ink(`▪ DIRTY (${count})`, p.dirty, weight), ink('ENTER ops TO RESOLVE', p.graphite), wordWidth);
  return spaces(3) + spread(ink(subtitle, p.graphite), ink(`${modules} MODULES`, p.dim), wordWidth);
}

export function hero(width, room, count = 0, modules = 0, now = 0, compact = false) {
  if (compact) return { animated: false, lines: [] };
  const lit = Math.floor(Math.max(0, now) / breathMs) % 2 === 0;
  const fullNeeded = count ? fullWidth + shear : fullWidth;
  if (width >= fullNeeded && room >= 16) {
    const raw = [...monogram(count, lit), rulerLine(count, lit), captionLine(count, modules)];
    const padLeft = spaces(Math.max(0, Math.floor((width - fullWidth) / 2)));
    const head = room >= 14 ? [''] : [];
    return { animated: true, lines: [...head, ...raw.map((line) => clip(padLeft + line, width))] };
  }
  const mark = ink('O R D O', p.bone, weight);
  const detail = count ? ink(`  ▪ DIRTY (${count}) · ops`, p.dirty, weight) : ink(`  ·  ${modules} MODULES`, p.graphite);
  const rule = ink((count ? faultDivider : divider).repeat(Math.min(width, 32)), count ? p.dirtyDim : p.rule);
  const lines = widthOf(mark + detail) <= width ? [mark + detail, rule] : [clip(mark, width), rule];
  return { animated: false, lines: lines.map((line) => center(line, width)) };
}

function moduleRows(modules, width, compact) {
  const out = [heading(`MODULES  (${modules.length})`)];
  const idWidth = Math.max(3, ...modules.map(({ id }) => widthOf(clean(id))));
  const indent = compact ? 3 : 3 + idWidth + 2;
  modules.forEach(({ id, name, status: stateText }, i) => {
    const label = `${ink(String(i + 1), p.brass, weight)}  ${ink(pad(clean(id), idWidth), p.bone, { ...weight, underline: true })}  ${ink(clean(name ?? '').replace(/\n/gu, ' '), p.silver)}`;
    out.push(clip(markLink(label, id, 'module'), width));
    const summary = clean(stateText ?? '').replace(/\n/gu, ' ').replace(/^STATUS\s*:\s*/iu, '').trim();
    if (summary) {
      const room = Math.max(6, width - indent);
      const all = [...wrapColumns(summary, room)];
      const wrapped = all.slice(0, 2);
      wrapped.forEach(({ text }, lineIndex) => {
        const suffix = lineIndex === 1 && all.length > wrapped.length ? (compact ? '...' : '…') : '';
        out.push(spaces(indent) + clip(ink(text.trim() + suffix, p.graphite), room));
      });
    }
    if (i < modules.length - 1) out.push('');
  });
  return out;
}

function dashboardItem(text, width, mark, color, textColor = p.silver, markdown = false) {
  if (width <= 2) return [clip(clean(text), width)];
  return renderText(text, width - 2, { color: textColor, markdown }).map((line, i) =>
    (i ? '  ' : ink(mark + ' ', color)) + clip(line, width - 2));
}

export function renderLobby(view, width, heroLines, dual, compact = false) {
  const { modules = [], incidents = [], focus = [], count = 0 } = view;
  const left = Math.floor(width * 0.56);
  const right = width - left - 3;
  const moduleWidth = dual ? left - 1 : width;
  const infoWidth = dual ? right : width;
  const modulesList = moduleRows(modules, moduleWidth, compact);
  const info = [
    markLink(ink('FOCUS', p.graphite, { ...weight, underline: true }), 'focus'),
    ...(focus.length ? focus.flatMap((line) => dashboardItem(line, infoWidth, compact ? '-' : '·', p.dim, p.silver, true)) : [ink(compact ? '-' : '—', p.dim)]),
    '',
    heading('HYGIENE'),
    ...(count
      ? incidents.slice(0, 3).flatMap(({ description }) => dashboardItem(description, infoWidth, compact ? '!' : '▪', p.dirty, p.bone))
      : compact ? [ink('0 open incidents', p.clean)]
        : [ink('• ', p.clean) + clip(ink('0 open incidents · 实时嗅探已挂载', p.graphite), Math.max(0, infoWidth - 2))]),
  ];
  const body = dual
    ? Array.from({ length: Math.max(modulesList.length, info.length) }, (_, i) =>
      pad(clip(modulesList[i] ?? '', moduleWidth), left) + ink('│', p.rule) + '  ' + clip(info[i] ?? '', right))
    : [...modulesList, '', ...info];
  const notes = view.note
    ? renderText(view.note, Math.max(4, width - 2), { color: view.archiveReceipt ? p.bone : p.graphite, markdown: false })
      .map((line) => ink(compact ? '| ' : '┃ ', view.archiveReceipt ? p.clean : p.amber) + line)
    : [];
  const dashboard = heroLines.length ? [...heroLines, '', ...body] : body;
  if (!notes.length) return dashboard;
  return view.archiveReceipt ? [...notes, '', ...dashboard] : [...dashboard, '', ...notes];
}
