import { lstat, readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

async function optional(read) {
  try { return await read(); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

const withoutComments = (text) => text.replace(/^\uFEFF/u, '').replace(/<!--[\s\S]*?-->/gu, '');
const effective = (text) => withoutComments(text).split(/\r?\n/u).map((line) => line.trim())
  .filter((line) => line && !/^(?:#{1,6}(?:\s|$)|[-*_]{3,}$)/u.test(line))
  .map((line) => line.replace(/^(?:[-*+]\s+|\d+[.)]\s+)/u, '').trim()).filter(Boolean);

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

export async function readCockpit(module, { state, hasMemory }) {
  const { directory, resources } = module;
  const [mtime, memory, skills, evidence] = await Promise.all([
    stat(join(directory, 'state.md')).then(({ mtimeMs }) => mtimeMs),
    hasMemory ? optional(() => readFile(join(directory, 'memory.md'), 'utf8')) : undefined,
    names(join(directory, 'skills')),
    names(join(directory, 'evidence')),
  ]);
  const mission = effective(state);
  const next = mission.find((line) => /^(?:\*\*)?(?:下一步|接续点)\s*[：:]/u.test(line));
  const records = memory === undefined ? [] : memoryEntries(memory);
  return { mtime, stateLines: state.replace(/\r?\n$/u, '').split(/\r?\n/u).length,
    mission: mission.slice(0, 3), next: next ?? mission.slice(0, 3).join('；'),
    memoryCount: records.length, watchouts: records.slice(-2).reverse(),
    skills: skills.filter((name) => /\.md$/iu.test(name)).sort(),
    resources: Object.entries(resources), evidenceCount: evidence.length };
}

export const skillName = (file) => file.replace(/\.md$/iu, '');
const sentence = (text) => /[。！？.!?]$/u.test(text) ? text : text + '。';

export function openingPrompt(board, incidents, key) {
  if (key === '1') return board.skills.length
    ? '请先读取并按本模块的 ' + JSON.stringify('skills/' + board.skills[0]) + ' Skill 开始；需要我决定时先问我。'
    : '请帮我梳理本模块的学习起点，给出一个现在可以着手的问题。';
  const first = board.id === 'ops' && incidents[0];
  if (first) return '继续处理第一条未结债务：' + first.id + ' · ' + sentence(first.description.trim()) +
    '先核对现有证据，再给出可验证的下一步。';
  return '从 state.md 的断点接着推进。' + sentence(board.next) + '请简短说明现在该做什么。';
}
