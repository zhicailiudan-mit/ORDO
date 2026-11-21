import { clean, widthOf, wrapColumns } from './layout.js';
import { activityMs, ink, palette as p, stages } from './theme.js';

export function elapsedTime(ms) {
  const s = Math.floor(Math.max(0, ms) / 1000);
  const digits = (number) => String(number).padStart(2, '0');
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${digits(s % 60)}s`;
  return `${Math.floor(s / 3600)}h ${digits(Math.floor(s / 60) % 60)}m ${digits(s % 60)}s`;
}

export function waitingLines(view, width, room, now, quote) {
  const { at, lastEvent, phase, activity: detail, cancelled } = view.waiting;
  const elapsed = now - at;
  const lit = Math.floor(Math.max(0, elapsed) / activityMs) % 2 === 0;
  const [step, stage] = stages[phase];
  const track = ink('│ ', p.rail);
  const dot = ink('◈', lit ? p.activityLit : p.activityDim);
  const title = cancelled ? '正在中止' : clean(detail || stage).replace(/\n/gu, ' ');
  const time = ink(elapsedTime(elapsed), p.activityDim);
  const hint = cancelled ? '' : ink('Esc 中止', p.activityDim);
  const stalled = hint && now - (lastEvent ?? at) >= 90_000 ? ink('近期未收到进展 · ', p.activityDim) : '';
  const suffix = time + (hint ? '   ' + hint : '');
  const withTitle = (value) => dot + '  ' + ink(value, p.activityLit) + ink(' · ', p.activityDim) + suffix;
  const shortStage = cancelled ? title : { mounting: '挂载', reasoning: '推理', checking: '检查' }[phase];
  const tight = [dot, ink(shortStage, p.activityLit), time, hint].filter(Boolean).join(' ');
  const progress = [track + dot + ink(`  ${step}/03`, p.activityDim) +
    ink(`  ${view.module}  ·  ${title}`, p.activityLit) + ink(' · ', p.activityDim) + time +
    (hint ? '   ' + stalled + hint : ''), track + withTitle(title), track + withTitle(shortStage),
    withTitle(shortStage), tight, dot + ' ' + suffix, suffix, [time, hint].filter(Boolean).join(' '),
    hint ? time + ' Esc' : time, time, dot].find((line) => widthOf(line) <= width) ?? '';
  if (!quote || width < 26 || room < 2) return [progress];
  const maxLines = Math.min(3, room - 1);
  const body = clean(quote.text).trim();
  const byline = clean(quote.attribution ?? '').trim();
  const textWidth = width - 2;
  const lines = [...wrapColumns(body, textWidth)].map(({ text }) => ink(text.trim(), p.quote));
  if (lines.length > maxLines) return [progress];
  if (byline && lines.length) {
    const free = textWidth - widthOf(lines.at(-1)) - 1;
    const source = '— ' + byline;
    const separate = [...wrapColumns(source, textWidth)];
    const inline = widthOf(source) <= free || free >= 12 && lines.length + separate.length > maxLines;
    const tail = inline ? [...wrapColumns(source, free, textWidth)] : separate;
    if (inline) lines[lines.length - 1] += ' ' + ink(tail.shift().text.trim(), p.quoteSource);
    lines.push(...tail.map(({ text }) => ink(text.trim(), p.quoteSource)));
  }
  return lines.length <= maxLines ? [progress, ...lines.map((line) => track + line)] : [progress];
}
