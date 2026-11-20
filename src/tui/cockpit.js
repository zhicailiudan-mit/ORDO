import { skillName } from './cockpit-data.js';
import { center, clean, clip, pad, widthOf } from './layout.js';
import { renderText } from './markdown.js';
import { divider, ink, palette as p } from './theme.js';

const bold = { bold: true };
const heading = (title) => ink(title, p.primary, bold);
const muted = (text) => ink(text, p.muted);
const rail = (length) => ink(divider.repeat(length), p.rail);
const badge = (text, color) => ink(text, color, bold);
const inline = (text) => clean(text).replace(/\n/gu, ' ');

function age(mtime, now) {
  const minutes = Math.floor(Math.max(0, now - mtime) / 60_000);
  if (minutes < 1) return ['刚刚', 'just now'];
  if (minutes < 60) return [minutes + ' 分钟前', minutes + 'm ago'];
  if (minutes < 1440) return [Math.floor(minutes / 60) + ' 小时前', Math.floor(minutes / 60) + 'h ago'];
  return [Math.floor(minutes / 1440) + ' 天前', Math.floor(minutes / 1440) + 'd ago'];
}

function item(mark, text, width, accent, color = p.body, markdown = false) {
  const measure = widthOf(mark);
  if (width <= measure) return [clip(inline(text), width)];
  return renderText(inline(text), width - measure, { color, markdown }).map((line, index) =>
    (index ? ' '.repeat(measure) : ink(mark, accent, bold)) + clip(line, width - measure));
}

function left(board, width, incidents) {
  if (board.id === 'ops') return [
    heading('ACTIVE INCIDENTS · 待根治债务'),
    ...(incidents.length ? incidents.flatMap(({ id, description, source }) =>
      item('▲ ', id + ' · ' + source + ' · ' + description, width, p.dirty)) :
      item('● ', '暂无未结债务', width, p.clean)),
    '', heading('GATE RULE · 结案红线'),
    ...item('┃ ', '在 ops/evidence/ 留存验证回执，用 /incident close <ID> <回执文件> 结案。未结债务清空后恢复 CLEAN。', width, p.amber),
  ];
  return [
    heading('MISSION · 当前断点'),
    ...board.mission.flatMap((line) => item('┃ ', line, width, p.rail, p.body, true)),
    '', heading('WATCHOUT · 记忆提示'),
    ...(board.watchouts.length ? board.watchouts.flatMap((entry) => item('! ', entry, width, p.amber, p.body, true)) :
      item('· ', '暂无长期记忆，可通过 /close 沉淀', width, p.meta, p.muted)),
  ];
}

function right(board, width, shortAge) {
  const files = ['state.md (' + board.stateLines + (board.stateLines === 1 ? ' line' : ' lines') + ' · ' + shortAge + ')',
    'operator.md', 'focus.md', 'hygiene.md (自动嗅探已开启)', ...(board.hasMemory ? ['memory.md (' + board.memoryCount + ' 条)'] : [])];
  const filled = Math.min(4, board.evidenceCount);
  return [heading('MOUNTED CONTEXT'),
    ...files.flatMap((file) => item('✓ ', file, width, p.clean, p.muted)),
    '', heading('ARSENAL & EVIDENCE'),
    ...item('· ', board.skills.length ? board.skills.map((file) => '[' + skillName(file) + ']').join(' ') : '暂无 Skill', width, p.ice, p.muted),
    ...board.resources.flatMap(([name, path]) => item('· ', name + ': ' + path, width, p.file, p.muted)),
    ...(board.resources.length ? [] : item('· ', '未配置外部资料根', width, p.meta, p.muted)),
    ...item('■'.repeat(filled) + '□'.repeat(4 - filled) + '  ', board.evidenceCount + ' 份回执', width, filled ? p.ice : p.rail, p.muted),
  ];
}

export function renderCockpit(board, { width, dual, incidents = [], now = Date.now() }) {
  const dirty = board.id === 'ops' && incidents.length > 0;
  const [longAge, shortAge] = age(board.mtime, now);
  const icon = dirty ? ['╱▲╲', '▕ ! ▏', '╲ ╱'] : ['▄█▄', '▄█▒█▄', '▀█▀'];
  const hues = dirty ? [p.dirty, p.amber, p.dirty] : [p.white, p.ice, p.mist];
  const labels = [dirty ? badge('INCIDENT COCKPIT · ' + incidents.length + ' OPEN DEBT', p.dirty) :
    heading(inline(board.name)), dirty ? heading(inline(board.name)) + muted(' · GATE') :
    badge(inline(board.id), p.ice) + muted(' · EXPLORE'), muted('上次推进 ' + longAge)];
  const top = icon.map((line, index) => clip(ink(pad(center(line, 5), 5), hues[index], bold) + '   ' + labels[index], width));
  if (!dual) return [...top, '', ...left(board, width, incidents).map((line) => clip(line, width)), '',
    ...right(board, width, shortAge).map((line) => clip(line, width))];
  const lhs = Math.floor(width * 0.56);
  const rhs = width - lhs - 2;
  const a = left(board, lhs - 1, incidents), b = right(board, rhs, shortAge);
  return [...top, '', ...Array.from({ length: Math.max(a.length, b.length) }, (_, i) =>
    pad(clip(a[i] ?? '', lhs - 1), lhs) + ink('│', p.rail) + ' ' + clip(b[i] ?? '', rhs))];
}

export function quickStart(board, width, incidents) {
  const half = Math.floor((width - 3) / 2);
  const separator = width >= 8 ? [rail(half) + ink(' ◈ ', p.rail) + rail(width - half - 3)] : [];
  return [...separator,
    clip(heading('QUICK START') + muted('   ') + badge('[Enter]', p.ice) +
      muted(board.id === 'ops' && incidents.length ? ' 继续第一条债务' : ' 从断点续播'), width),
    clip(badge('[1]', p.ice) + muted(board.skills.length
      ? ' 使用 [' + inline(skillName(board.skills[0])) + ']' : ' 梳理本模块学习起点'), width),
    clip(badge('[2]', p.ice) + muted(' 打开随手笔记'), width),
  ];
}
