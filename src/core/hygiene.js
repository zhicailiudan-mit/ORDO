import { readGlobalArchiveFile } from './archive-files.js';
import { parseTurnControl } from './turn-state.js';

const prefixes = ['[[HYGIENE_FLAG:', '[[INCIDENT_REOPEN:', '[[STATE:', '[[EPISODE:'];
const protocolLine = /^ {0,3}\[\[(HYGIENE_FLAG|INCIDENT_REOPEN|STATE|EPISODE):[ \t]*(.*?)\]\][ \t]*$/;
export const hygieneProtocol = (ledger) => [
  '仅当高度确信操作者本人出现了 hygiene.md 中的真实盲区时，在回复末尾另起一行静默附带 [[HYGIENE_FLAG: <简短客观描述>]]；平时禁止主动说教打断心流。',
  `全局卫生台账：${ledger}。任何模块聊到具体故障、修复或复测时，才按需核对相关 Incident 与回执；不巡检无关问题。未结案且未根治就保留原债；若本轮有新的失败证据，简短指出原 ID 和没通过的验证，不重复记账。`,
  '仅当本轮有具体的新报错或复测证据、且能确认是同一条已结案 Incident 复发时，在回复末尾另起一行静默附带 [[INCIDENT_REOPEN: <原ID> | <简短客观复发证据>]]，不为同一复发再附 HYGIENE_FLAG。驳回的条目不能自动重开。没有新证据、仅疑似同类问题，就不重开；不擅自切模块、修环境或结案。',
].join('\n');

export async function readHygiene(workspace) {
  const value = await readGlobalArchiveFile(workspace, 'hygiene.md');
  if (!value?.trim()) throw new Error('缺少有效的 workspace/global/hygiene.md。');
  return value;
}

// Hide control lines as they stream. Only a completed answer's unfenced
// suffix can update Incidents.
export function filterHygieneReply(input, partial = false) {
  const lines = input.replace(/\r\n/g, '\n').split('\n');
  const visible = [];
  let flags = [];
  let reopens = [];
  let turnState, episode;
  let fence;
  const clear = () => { flags = []; reopens = []; turnState = episode = undefined; };
  for (const [i, line] of lines.entries()) {
    const boundary = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (boundary) {
      const token = boundary[1];
      if (!fence) fence = token;
      else if (token[0] === fence[0] && token.length >= fence.length && !boundary[2].trim()) fence = undefined;
      visible.push(line);
      clear();
      continue;
    }
    const indent = /^ {0,3}(?=\[)/.exec(line);
    if (!fence && indent) {
      const content = line.slice(indent[0].length);
      const match = protocolLine.exec(line);
      if (match) {
        const value = match[2].trim();
        if (match[1] === 'STATE') turnState = parseTurnControl('STATE', value);
        else if (match[1] === 'EPISODE') episode = parseTurnControl('EPISODE', value);
        else if (!value || /\[\[|\]\]|[\x00-\x1f\x7f-\x9f]/u.test(value)) clear();
        else if (match[1] === 'HYGIENE_FLAG') flags.push(value);
        else {
          const reopen = /^([A-Za-z0-9][A-Za-z0-9_-]{0,63})\s*\|\s*(\S.{0,299})$/u.exec(value);
          if (reopen) reopens.push({ id: reopen[1], reason: reopen[2] });
          else clear();
        }
        continue;
      }
      if (prefixes.some((prefix) => content.startsWith(prefix))) {
        if (content.startsWith('[[STATE:')) turnState = undefined;
        else if (content.startsWith('[[EPISODE:')) episode = undefined;
        else clear();
        continue;
      }
      if (/^\[\[(?:STATE|EPISODE)\b/u.test(content)) continue;
      if (partial && i === lines.length - 1 && prefixes.some((prefix) => prefix.startsWith(content))) break;
      if (!partial && i === lines.length - 1 && content.startsWith('[[') && prefixes.some(prefix=>prefix.startsWith(content))) break;
    }
    if (line.trim()) clear();
    visible.push(line);
  }
  return { text: visible.join('\n'), flags: partial ? [] : flags, reopens: partial ? [] : reopens,
    ...(!partial && turnState && {turnState}), ...(!partial && episode && {episode}) };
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
