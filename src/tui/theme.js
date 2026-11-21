export const palette = {
  bone: '#F0F0EC',
  silver: '#C8C8C2',
  graphite: '#82827C',
  dim: '#5E5E58',
  rule: '#3E3E3A',
  metal: ['#F2F2EE', '#DFDFDA', '#C8C8C2', '#AEAEA8', '#90908A'],
  brass: '#C8A878',
  brassDim: '#7A6A52',
  sand: '#DEC49A',
  file: '#E2DDD2',
  clean: '#7AA889',
  dirty: '#E5484D',
  dirtyDim: '#9E3438',
  amber: '#D49A4A',
  syntax: {
    keyword: '#F0F0EC',
    type: '#D6C7B2',
    call: '#DDDCD5',
    string: '#9AB59A',
    number: '#D4A373',
    comment: '#6B6B65',
    directive: '#C99D6B',
  },
};

const rgb = (hex) => hex.match(/[a-f\d]{2}/ig).map((pair) => Number.parseInt(pair, 16));
const sgr = (codes) => '\x1b[' + codes.join(';') + 'm';

export function ink(text, color, { bold = false, underline = false } = {}) {
  if (!text) return '';
  const codes = [
    ...(bold ? [1] : []),
    ...(underline ? [4] : []),
    ...(color ? [38, 2, ...rgb(color)] : []),
  ];
  return codes.length ? sgr(codes) + text + sgr([0]) : text;
}

export const stages = {
  mounting: ['01', 'mounting context'],
  reasoning: ['02', 'codex reasoning'],
  checking: ['03', 'checking hygiene'],
};

export const activityMs = 1000;
export const breathMs = 2000;
export const divider = '─';
export const faultDivider = '╌';

export function badge(count, short = false, compact = false) {
  if (compact) return count ? ink(`DIRTY (${count})`, palette.dirty, { bold: true }) : ink('CLEAN', palette.clean);
  if (count) {
    return ink(`▪ ${short ? '' : 'HYGIENE '}DIRTY (${count})`, palette.dirty, { bold: true });
  }
  return ink('• ', palette.clean) + ink(`${short ? '' : 'HYGIENE '}CLEAN`, palette.graphite);
}
