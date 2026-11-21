export const palette = {
  white: '#F8FAFC', primary: '#E2E8F0', body: '#CBD5E1', muted: '#94A3B8',
  meta: '#64748B', rail: '#334155', code: '#1E293B', user: '#243249', ice: '#38BDF8', file: '#60A5FA', bottom: '#475569',
  mist: '#8293A8', mistDim: '#667992', activityLit: '#D4D4D4', activityDim: '#858585',
  quote: '#89919D', quoteSource: '#697384',
  clean: '#2DD4BF', dirty: '#F43F5E', ember: '#A64359', amber: '#F59E0B',
  syntax: { keyword: '#E7AEDE', type: '#8DD7EC', call: '#9DBCFF', string: '#B4D9A1',
    number: '#F2C58D', comment: '#8D99AB', directive: '#E1AD8A' },
};

const rgb = (hex) => hex.match(/[a-f\d]{2}/ig).map((pair) => Number.parseInt(pair, 16));
const sgr = (codes) => '\x1b[' + codes.join(';') + 'm';
const gradient = [palette.white, palette.muted, palette.ice, palette.bottom].map(rgb);

export function ink(text, color, { bold = false, bg } = {}) {
  if (!text) return '';
  return sgr([...(bold ? [1] : []), ...(color ? [38, 2, ...rgb(color)] : []),
    ...(bg ? [48, 2, ...rgb(bg)] : [])]) + text + sgr([0]);
}

export function heroColor(progress) {
  const position = Math.max(0, Math.min(1, progress)) * (gradient.length - 1);
  const stop = Math.min(Math.floor(position), gradient.length - 2);
  const ratio = position - stop;
  return '#' + gradient[stop].map((n, i) => Math.round(n + (gradient[stop + 1][i] - n) * ratio)
    .toString(16).padStart(2, '0')).join('');
}

export const stages = {
  mounting: ['01', 'mounting context'], reasoning: ['02', 'codex reasoning'], checking: ['03', 'checking hygiene'],
};
export const activityMs = 1000;
export const breathMs = 1800;
export const divider = '─';

export function badge(count, short = false) {
  return ink(count ? `▲ ${short ? '' : 'HYGIENE '}DIRTY (${count})` : `● ${short ? '' : 'HYGIENE '}CLEAN`,
    count ? palette.dirty : palette.clean, { bold: true });
}
