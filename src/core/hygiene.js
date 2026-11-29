import { readGlobalArchiveFile } from './archive-files.js';
export async function readHygiene(workspace) {
  const value = await readGlobalArchiveFile(workspace, 'hygiene.md');
  if (!value?.trim()) throw new Error('缺少有效的 workspace/global/hygiene.md。');
  return value;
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
  if (matches.length !== 1) throw new Error('卫生样本锚点不存在或不唯一，请重新 /close review。');
  if (lines.includes(sample)) return null;
  const index = matches[0];
  lines.splice(index + (action === 'append' ? 1 : 0), action === 'replace' ? 1 : 0, sample);
  return {
    scope: 'global', file: 'hygiene.md', before, after: lines.join(eol), reason,
    preview: action === 'replace' ? `原样本：${anchor}\n拟写：${sample}` : `在此行之后：${anchor}\n新增：${sample}`,
  };
}
