import { skillName } from './cockpit-data.js';
import { clean, clip, pad, spaces, spread, widthOf } from './layout.js';
import { renderText } from './markdown.js';
import { markLink } from './reference-links.js';
import { ink, palette as p } from './theme.js';

const inline = (text) => clean(text ?? '').replace(/\n/gu, ' ').trim();

function age(mtime, now) {
  const minutes = Math.floor(Math.max(0, now - mtime) / 60_000);
  if (minutes < 1) return ['刚刚', 'just now'];
  if (minutes < 60) return [minutes + ' 分钟前', minutes + 'm ago'];
  if (minutes < 1440) return [Math.floor(minutes / 60) + ' 小时前', Math.floor(minutes / 60) + 'h ago'];
  return [Math.floor(minutes / 1440) + ' 天前', Math.floor(minutes / 1440) + 'd ago'];
}

function row(tag, text, width, { tagColor = p.graphite, color = p.silver, markdown = false, compact = false } = {}) {
  const prefix = widthOf(tag);
  if (width <= prefix + 2) return [clip(inline(text), width)];
  const wrapped = renderText(inline(text), width - prefix, { color, markdown, compact });
  return wrapped.map((line, i) => (i ? spaces(prefix) : ink(tag, tagColor)) + clip(line, width - prefix));
}

function compactMount(board, width, compact) {
  const parts = [board.hasGoal ? '[goal.md](goal)' : '无 goal.md'];
  const localCount = board.skills.length;
  const globalCount = board.globalSkills?.length ?? 0;
  if (localCount && globalCount) parts.push(`${localCount + globalCount} skills (${globalCount} global)`);
  else if (localCount) parts.push(`${localCount} skill${localCount > 1 ? 's' : ''}`);
  else if (globalCount) parts.push(`${globalCount} global skill${globalCount > 1 ? 's' : ''}`);
  for (const [key] of board.resources) {
    const name = inline(key);
    parts.push(`[${name}](<${name}:.>)`);
  }
  if (board.hasMemory) parts.push(`memory(${board.memoryCount})`);
  parts.push(`${board.evidenceCount} evidence`);
  if (!compact) return row('挂载  ', parts.join(' · '), width, { color: p.graphite, markdown: true }).slice(0, 1);
  let line = ink('挂载  ', p.graphite);
  for (const part of parts) {
    const candidate = renderText(part, width, { color: p.graphite, compact });
    const gap = widthOf(line) === 6 ? '' : '  ';
    if (candidate.length === 1 && widthOf(line + gap + candidate[0]) <= width) line += gap + candidate[0];
  }
  return [line];
}

function leftColumn(board, width, incidents, dual, compact = false) {
  if (board.id === 'ops') {
    const out = [];
    if (incidents.length) {
      incidents.forEach(({ id, description, source }, i) => {
        const tag = i === 0 ? '债务  ' : '      ';
        const lead = ink(compact ? '! ' : '▪ ', p.dirty) + ink(compact ? `${id} ${source} ` : `${id} · ${source} · `, p.graphite);
        const body = inline(description);
        const room = width - widthOf(tag);
        if (compact) {
          out.push(clip(ink(tag, p.graphite) + lead, width));
          out.push(...row('      ', body, width, { color: p.bone }));
          return;
        }
        const lines = renderText(body, Math.max(8, room - widthOf(lead)), { color: p.bone, markdown: false });
        lines.forEach((line, j) => {
          out.push((j === 0 ? ink(tag, p.graphite) + lead : spaces(widthOf(tag) + widthOf(lead))) + line);
        });
      });
    } else {
      out.push(ink('债务  ', p.graphite) + (compact ? '' : ink('• ', p.clean)) + ink('暂无未结债务', p.silver));
    }
    out.push(...row('闸门  ', '在 ops/evidence/ 留存回执，用 /incident close <ID> <回执文件> 结案。',
      width, { tagColor: p.amber, color: p.graphite }));
    if (!dual) out.push(...compactMount(board, width, compact));
    return out;
  }

  const out = [];
  if (board.statusLine) out.push(...row('状态  ', board.statusLine, width, { color: p.bone, markdown: true, compact }));
  if (board.checkpoint) out.push(...row('续接  ', board.checkpoint, width, { color: p.silver, markdown: true, compact }));
  if (board.watchouts.length) {
    board.watchouts.forEach((entry, i) => {
      const label = i === 0 ? '雷区  ' : '      ';
      const leadWidth = widthOf(label) + 2;
      const wrapped = renderText(inline(entry), Math.max(8, width - leadWidth), { color: p.silver, markdown: true, compact });
      wrapped.forEach((line, j) => {
        out.push((j === 0 ? ink(label, p.graphite) + ink('! ', p.amber, { bold: true }) : spaces(leadWidth)) + line);
      });
    });
  }
  if (!dual) out.push(...compactMount(board, width, compact));
  return out;
}

function rightColumn(board, width, shortAge) {
  const lines = [
    ink('CONTEXT', p.graphite, { bold: true }),
    clip(ink('· ', p.dim) + (board.hasGoal ? markLink(ink('goal.md', p.file, { underline: true }), 'goal') : ink('无 goal.md', p.graphite)), width),
    clip(ink('· ', p.dim) + markLink(ink('state.md', p.file, { underline: true }), 'state') + ink(` (${board.stateLines} lines · ${shortAge})`, p.graphite), width),
    ...(board.hasMemory ? [clip(ink('· ', p.dim) + markLink(ink('memory.md', p.file, { underline: true }), 'memory') + ink(` (${board.memoryCount} 条)`, p.graphite), width)] : []),
  ];
  const skills = board.skills.length
    ? board.skills.map((file) => '[' + inline(skillName(file)) + ']').join(' ')
    : (board.globalSkills?.length ? '' : '暂无 Skill');
  if (skills) lines.push(...row('· ', skills, width, { tagColor: p.brass, color: p.silver }));
  if (board.globalSkills?.length) {
    const globals = 'global: ' + board.globalSkills.map((name) => '[' + inline(name) + ']').join(' ');
    lines.push(...row('· ', globals, width, { tagColor: p.dim, color: p.graphite }));
  }
  for (const [name, path] of board.resources) {
    const source = row('· ', `${inline(name)}: ${inline(path)}`, width, { tagColor: p.dim, color: p.graphite });
    lines.push(...source.map((line) => markLink(line, `${name}:.`)));
  }
  lines.push(clip(ink('· ', p.dim) + ink(`${board.evidenceCount} 份回执`, p.graphite), width));
  return lines;
}

export function renderCockpit(board, { width, dual, incidents = [], now = Date.now(), compact = false }) {
  const dirty = board.id === 'ops' && incidents.length > 0;
  const [, shortAge] = age(board.mtime, now);
  const title = dirty
    ? ink(compact ? `GATE / ${incidents.length} open` : `▪ GATE · ${incidents.length} OPEN DEBT`, p.dirty, { bold: true }) + ink((compact ? ' ' : '  ·  ') + inline(board.name), p.bone)
    : ink(inline(board.id), p.bone, { bold: true }) + ink((compact ? ' / ' : '  ·  ') + inline(board.name), p.silver);
  const stamp = ink(compact ? shortAge : `state · ${shortAge}`, p.dim);
  const header = widthOf(title) + widthOf(stamp) + 2 <= width ? spread(title, stamp, width) : clip(title, width);
  if (!dual) return [header, ...leftColumn(board, width, incidents, false, compact).map((line) => clip(line, width))];

  const lhs = Math.floor(width * 0.58);
  const rhs = width - lhs - 3;
  const a = leftColumn(board, lhs - 1, incidents, true);
  const b = rightColumn(board, rhs, shortAge);
  return [
    header,
    '',
    ...Array.from({ length: Math.max(a.length, b.length) }, (_, i) =>
      pad(clip(a[i] ?? '', lhs - 1), lhs) + ink('│', p.rule) + '  ' + clip(b[i] ?? '', rhs)),
  ];
}

export function quickStart(board, width, incidents, compact = false) {
  const resume = board.id === 'ops' && incidents.length ? '继续第一条债务' : '续播断点';
  const skill = board.skills.length ? inline(skillName(board.skills[0])) : '学习起点';
  const items = [
    ink('Enter', p.brass, { bold: true }) + ink(' ' + resume, p.graphite),
    ink('1', p.brass, { bold: true }) + ink(' ' + skill, p.graphite),
    ink('2', p.brass, { bold: true }) + ink(' 随手笔记', p.graphite),
  ];
  const sep = ink(compact ? ' / ' : ' · ', p.dim);
  const lead = ink('开局  ', p.graphite);
  const single = lead + items.join(sep);
  if (widthOf(single) <= width) return [single];
  const first = lead + items[0] + sep + items[1];
  if (widthOf(first) <= width) return [first, spaces(6) + items[2]];
  return items.map((item, i) => clip((i === 0 ? lead : spaces(6)) + item, width));
}
