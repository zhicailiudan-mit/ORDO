const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const segments = text => [...graphemes.segment(text)].map(item => item.segment);
const nextLabels = '下一步|接续点|下次接续|当前断点|待续|next';
const comments = /<!--[\s\S]*?-->/gu;
const withoutComments = text => text.replace(comments, '').trim();
const progressHeading = line => /^## 进展\s*$/u.test(line);
const sectionHeading = line => /^#{1,2}\s/u.test(line);

export function shortTitle(text) {
  const chars = segments(text.trim());
  return chars.length > 40 ? chars.slice(0, 39).join('') + '…' : chars.join('');
}

function clean(text, labels) {
  return text.trim().replace(/^[-*+]\s+|^\d+[.)]\s+/u, '')
    .replace(/^\*\*|\*\*$/gu, '')
    .replace(new RegExp('^(?:' + labels + ')(?:\\*\\*)?[：:]\\s*(?:\\*\\*)?', 'iu'), '').trim();
}

function nextLine(line) {
  return new RegExp('^(?:' + nextLabels + ')(?:\\*\\*)?[：:]', 'iu')
    .test(line.trim().replace(/^[-*+]\s+/u, '').replace(/^\*\*/u, ''));
}

function progressRange(lines) {
  const start = lines.findIndex(progressHeading);
  if (start < 0) return null;
  const next = lines.findIndex((line, index) => index > start && sectionHeading(line));
  return { start, end: next < 0 ? lines.length : next };
}

export function projectCheckpoint(state, name, goal) {
  const lines = state.replace(/^\uFEFF/u, '').split(/\r?\n/u);
  const raw = lines[0].replace(/^STATUS:[ \t]*/u, '').trim();
  const long = segments(raw).length > 40;
  const next = lines.slice(1).find(nextLine), progress = progressRange(lines);
  let summary = withoutComments(progress
    ? lines.slice(progress.start + 1, progress.end).join('\n')
    : lines.slice(1).filter(line => line !== next).join('\n'));
  if (long && !summary.includes(raw)) summary = [raw, summary].filter(Boolean).join('\n\n');
  const first = goal?.digestLines?.find(line => line.text.trim() && !/^(?:#|<!--)/u.test(line.text.trim()));
  return {
    title: long ? shortTitle(name) : raw, summary,
    nextAction: next ? clean(next, nextLabels) || null : null,
    goalRef: first ? { file: 'goal.md', line: first.line } : null,
    goalLabel: first ? clean(first.text, '目标|方向|总体目标') || null : null,
  };
}

export function writeCheckpoint(before, { title, summary, nextAction }) {
  if (typeof title !== 'string' || !title.trim() || segments(title).length > 40 || /[\r\n]/u.test(title) ||
      typeof summary !== 'string' || nextAction !== null &&
      (typeof nextAction !== 'string' || !nextAction.trim() || /[\r\n]/u.test(nextAction))) {
    throw Object.assign(Error('断点标题须为 1–40 字素，下一步须为单行。'), { status: 400, code: 'INVALID' });
  }
  const eol = before.includes('\r\n') ? '\r\n' : '\n';
  const lines = before.replace(/^\uFEFF/u, '').replace(/\r?\n$/u, '').split(/\r?\n/u);
  const oldTitle = lines[0].replace(/^STATUS:[ \t]*/u, '').trim();
  lines[0] = 'STATUS: ' + title.trim();
  const next = lines.findIndex((line, index) => index > 0 && nextLine(line));
  if (next >= 0) lines.splice(next, 1);
  const progress = progressRange(lines);
  if (progress) {
    const section = lines.slice(progress.start + 1, progress.end).join(eol);
    const preserved = (section.match(comments) ?? []).filter(comment => !summary.includes(comment));
    lines.splice(progress.start, progress.end - progress.start, '## 进展',
      ...[summary, ...preserved].filter(Boolean).join(eol).split(/\r?\n/u));
  } else {
    // Unlabelled legacy prose remains untouched. A new managed summary has an explicit home.
    const legacy = projectCheckpoint(before, '').summary;
    if (summary && (summary !== legacy || segments(oldTitle).length > 40)) {
      lines.push('', '## 进展', ...summary.split(/\r?\n/u));
    }
  }
  if (nextAction) lines.splice(1, 0, '下一步：' + nextAction);
  if (lines.length > 30) throw Object.assign(Error('state.md 最多 30 行。'), { status: 400, code: 'INVALID' });
  return (before.startsWith('\uFEFF') ? '\uFEFF' : '') + lines.join(eol) + eol;
}
