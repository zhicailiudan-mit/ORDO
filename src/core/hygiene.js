import { readGlobalArchiveFile } from './archive-files.js';

const prefix = '[[HYGIENE_FLAG:';
const protocolLine = /^ {0,3}\[\[HYGIENE_FLAG:[ \t]*(.*?)\]\][ \t]*$/;
export const hygieneProtocol = '仅当你高度确信操作者本人出现了 hygiene.md 中的真实盲区时，在回复末尾另起一行静默附带 [[HYGIENE_FLAG: <简短客观描述>]]；平时禁止主动说教打断心流。';

export async function readHygiene(workspace) {
  const value = await readGlobalArchiveFile(workspace, 'hygiene.md');
  if (!value?.trim()) throw new Error('缺少有效的 workspace/global/hygiene.md。');
  return value;
}

// Possible control lines never enter the live transcript. Only a completed
// assistant answer's unfenced suffix is eligible to create an Incident.
export function filterHygieneReply(input, partial = false) {
  const lines = input.replace(/\r\n/g, '\n').split('\n');
  const visible = [];
  let flags = [];
  let fence;
  for (const [i, line] of lines.entries()) {
    const boundary = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (boundary) {
      const token = boundary[1];
      if (!fence) fence = token;
      else if (token[0] === fence[0] && token.length >= fence.length && !boundary[2].trim()) fence = undefined;
      visible.push(line);
      flags = [];
      continue;
    }
    const indent = /^ {0,3}(?=\[)/.exec(line);
    if (!fence && indent) {
      const content = line.slice(indent[0].length);
      const match = protocolLine.exec(line);
      if (match) {
        const description = match[1].trim();
        if (description && !/\[\[|\]\]|[\x00-\x1f\x7f-\x9f]/.test(description)) flags.push(description);
        else flags = [];
        continue;
      }
      if (content.startsWith(prefix)) {
        flags = [];
        continue;
      }
      if (partial && i === lines.length - 1 && prefix.startsWith(content)) break;
    }
    if (line.trim()) flags = [];
    visible.push(line);
  }
  return { text: visible.join('\n'), flags: partial ? [] : flags };
}

export function calibrateHygiene(before, proposal) {
  const { action, anchor, sample, reason } = proposal ?? {};
  const singleLine = (value) => typeof value === 'string' && value.trim() && !/[\r\n\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(value);
  if (!['append', 'replace'].includes(action) || ![anchor, sample, reason].every(singleLine) ||
      !/^- \S/.test(sample) || (action === 'replace' && !/^- \S/.test(anchor))) {
    throw new Error('卫生校准只允许定位一行并新增或替换一条样本。');
  }
  const eol = before.includes('\r\n') ? '\r\n' : '\n';
  const lines = before.split(/\r?\n/);
  const matches = lines.flatMap((line, index) => line === anchor ? [index] : []);
  if (matches.length !== 1) throw new Error('卫生样本锚点不存在或不唯一，请重新 /close。');
  if (lines.includes(sample)) return null;
  const index = matches[0];
  lines.splice(index + (action === 'append' ? 1 : 0), action === 'replace' ? 1 : 0, sample);
  return {
    scope: 'global', file: 'hygiene.md', before, after: lines.join(eol), reason,
    preview: action === 'replace' ? `原样本：${anchor}\n拟写：${sample}` : `在此行之后：${anchor}\n新增：${sample}`,
  };
}
