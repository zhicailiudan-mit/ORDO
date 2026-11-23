import { clean, spaces, widthOf, wrapColumns } from './layout.js';
import { activityMs, ink, palette as p, stages } from './theme.js';

export function elapsedTime(ms) {
  const s = Math.floor(Math.max(0, ms) / 1000);
  const digits = (number) => String(number).padStart(2, '0');
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${digits(s % 60)}s`;
  return `${Math.floor(s / 3600)}h ${digits(Math.floor(s / 60) % 60)}m ${digits(s % 60)}s`;
}

export function waitingLines(view, width, room, now, quote, narrow = false) {
  const { at, lastEvent, phase, activity: detail, cancelled } = view.waiting;
  const elapsed = now - at;
  const lit = Math.floor(Math.max(0, elapsed) / activityMs) % 2 === 0;
  const [step, stage] = stages[phase];
  const pulse = ink(narrow ? '*' : '▪', lit ? p.bone : p.dim);
  const providerStage = phase === 'reasoning' && view.mounted?.foreground?.provider === 'agy' ? 'agy reasoning' : stage;
  const title = cancelled ? '正在中止' : clean(detail || providerStage).replace(/\n/gu, ' ');
  const time = ink(elapsedTime(elapsed), p.graphite);
  const hint = cancelled ? '' : ink('Esc 中止', p.dim);
  const stalled = hint && now - (lastEvent ?? at) >= 90_000 ? ink('近期未收到进展 · ', p.amber) : '';
  const right = [time, stalled + hint].filter(Boolean).join('  ');
  const fullLeft = pulse + ink(` ${step}/03  `, p.dim) + ink(title, p.silver);
  const spreadFull = widthOf(fullLeft) + widthOf(right) + 2 <= width
    ? fullLeft + spaces(width - widthOf(fullLeft) - widthOf(right)) + right
    : undefined;
  const shortStage = cancelled ? title : { mounting: '挂载', reasoning: '推理', checking: '检查' }[phase];
  const compact = (label) => pulse + ' ' + ink(label, p.silver) + ink(' · ', p.dim) + right;
  const tight = [pulse, ink(shortStage, p.silver), time, hint].filter(Boolean).join(' ');
  const progress = [
    spreadFull,
    compact(title),
    compact(shortStage),
    tight,
    pulse + ' ' + right,
    right,
    [time, hint].filter(Boolean).join(' '),
    hint ? time + ' Esc' : time,
    time,
    pulse,
  ].find((line) => line !== undefined && widthOf(line) <= width) ?? '';

  if (!quote || width < 26 || room < 2) return [progress];
  const maxLines = Math.min(3, room - 1);
  const body = clean(quote.text).trim();
  const byline = clean(quote.attribution ?? '').trim();
  const track = ink(narrow ? '| ' : '│ ', p.rule);
  const textWidth = width - 2;
  const lines = [...wrapColumns(body, textWidth)].map(({ text }) => ink(text.trim(), p.graphite));
  if (lines.length > maxLines) return [progress];
  if (byline && lines.length) {
    const free = textWidth - widthOf(lines.at(-1)) - 2;
    const source = (narrow ? '- ' : '─ ') + byline;
    const separate = [...wrapColumns(source, textWidth)];
    const inline = widthOf(source) <= free || (free >= 12 && lines.length + separate.length > maxLines);
    const tail = inline ? [...wrapColumns(source, free, textWidth)] : separate;
    if (inline) lines[lines.length - 1] += '  ' + ink(tail.shift().text.trim(), p.dim);
    lines.push(...tail.map(({ text }) => ink(text.trim(), p.dim)));
  }
  return lines.length <= maxLines ? [progress, ...lines.map((line) => track + line)] : [progress];
}
