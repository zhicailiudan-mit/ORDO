import { lstat, readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { clip, plain, widthOf } from './layout.js';

async function optional(read) {
  try { return await read(); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

const withoutComments = (text) => text.replace(/^\uFEFF/u, '').replace(/<!--[\s\S]*?-->/gu, '');
const effective = (text) => withoutComments(text).split(/\r?\n/u).map((line) => line.trim())
  .filter((line) => line && !/^(?:#{1,6}(?:\s|$)|[-*_]{3,}$)/u.test(line))
  .map((line) => line.replace(/^(?:[-*+]\s+|\d+[.)]\s+)/u, '').trim()).filter(Boolean);

const checkpointPattern = /^(?:\*\*)?(?:下次接续|下一步|接续点|当前断点|待续|next)\s*(?:\*\*)?[：:]\s*(.*)$/iu;
const statusPattern = /^STATUS\s*:\s*/iu;

// /close appends bullets; also keep hand-written paragraphs as one item each.
function memoryEntries(text) {
  const items = [];
  let paragraph = '';
  const flush = () => { if (paragraph) items.push(paragraph); paragraph = ''; };
  for (const raw of withoutComments(text).split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line || /^(?:#{1,6}(?:\s|$)|[-*_]{3,}$)/u.test(line)) { flush(); continue; }
    const bullet = /^(?:[-*+]\s+|\d+[.)]\s+)(.+)$/u.exec(line);
    if (bullet) { flush(); paragraph = bullet[1]; }
    else paragraph += (paragraph ? ' ' : '') + line;
  }
  flush();
  return items;
}

async function names(directory) {
  const entry = await optional(() => lstat(directory));
  if (!entry?.isDirectory()) return [];
  return (await readdir(directory, { withFileTypes: true }))
    .filter((file) => file.isFile()).map((file) => file.name);
}

function distill(text, maxWidth = 84) {
  const cleanText = text
    .replace(/`([^`]+)`/gu, '$1')
    .replace(/\*\*([^*\n]+)\*\*/gu, '$1')
    .replace(/\s+/gu, ' ')
    .trim();
  const firstSentence = cleanText.split(/(?<=[。！？])/u)[0]?.trim() || cleanText;
  const candidate = firstSentence.length >= 16 ? firstSentence : cleanText;
  if (widthOf(candidate) <= maxWidth) return candidate;
  const raw = plain(clip(candidate, maxWidth)).slice(0, -1);
  const safe = raw.replace(/[A-Za-z0-9_.\-/(]+$/u, '').replace(/[，、；：,; 的]+$/u, '');
  return (widthOf(safe) >= maxWidth * 0.55 ? safe : raw.trimEnd()) + '…';
}

export async function readCockpit(module, { state, hasMemory, loadedSkills = [] }) {
  const { directory, resources } = module;
  const [mtime, memory, skills, evidence] = await Promise.all([
    stat(join(directory, 'state.md')).then(({ mtimeMs }) => mtimeMs),
    hasMemory ? optional(() => readFile(join(directory, 'memory.md'), 'utf8')) : undefined,
    names(join(directory, 'skills')),
    names(join(directory, 'evidence')),
  ]);
  const lines = effective(state);
  const statusLine = (lines[0] ?? '').replace(statusPattern, '').trim();
  const matched = lines.find((line) => checkpointPattern.test(line));
  const checkpointBody = matched ? checkpointPattern.exec(matched)[1].trim() : (lines[1] ?? '');
  const next = matched ?? lines.slice(0, 2).join('；');
  const mission = [statusLine, checkpointBody && distill(checkpointBody)].filter(Boolean);
  const records = memory === undefined ? [] : memoryEntries(memory);
  const globalSkills = loadedSkills.filter(({ scope }) => scope === 'global').map(({ name }) => name);
  return {
    mtime,
    stateLines: state.replace(/\r?\n$/u, '').split(/\r?\n/u).length,
    statusLine,
    checkpoint: checkpointBody ? distill(checkpointBody) : '',
    mission,
    next,
    memoryCount: records.length,
    watchouts: records.slice(-2).reverse(),
    skills: skills.filter((name) => /\.md$/iu.test(name)).sort(),
    globalSkills,
    resources: Object.entries(resources),
    evidenceCount: evidence.length,
  };
}

export const skillName = (file) => file.replace(/\.md$/iu, '');
const sentence = (text) => /[。！？.!?]$/u.test(text) ? text : text + '。';

export function openingPrompt(board, incidents, key) {
  if (key === '1') return board.skills.length
    ? '请先用 ordo_load_skill 加载并按本模块的 ' + JSON.stringify('skills/' + board.skills[0]) + ' 方法开始；需要我决定时先问我。'
    : '请帮我梳理本模块的学习起点，给出一个现在可以着手的问题。';
  const first = board.id === 'ops' && incidents[0];
  if (first) return '继续处理第一条未结债务：' + first.id + ' · ' + sentence(first.description.trim()) +
    '先核对现有证据，再给出可验证的下一步。';
  if (board.recent) return '请从最近的实际对话接续，优先于较旧的 state.md；若上次回复未完成，先指出停点，不擅自重做未完成的操作。';
  return '从 state.md 的断点接着推进。' + sentence(board.next) + '请简短说明现在该做什么。';
}

export function openingDisplay(board, incidents, key) {
  if (key === '1') return board.skills.length
    ? `使用 [${skillName(board.skills[0])}]`
    : '梳理本模块学习起点';
  const first = board.id === 'ops' && incidents[0];
  if (first) return `继续处理 ${first.id} · ${clip(first.description.trim(), 48)}`;
  return '从当前断点续播';
}
