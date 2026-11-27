import { link, lstat, mkdir, mkdtemp, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readArchiveFile } from './archive-files.js';
import { targetExamContext } from './learning-target.js';

export const DEFAULT_EXAM_MS = 30 * 60_000;
const MIN_EXAM_MS = 10_000;
const MAX_EXAM_MS = 4 * 3600_000;

const verdictSchema = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['PASS', 'GAP', 'UNASSESSED'] },
    topic: { type: 'string' },
    summary: { type: 'string' },
    verified_points: { type: 'array', items: { type: 'string' } },
    gaps: { type: 'array', items: { type: 'string' } },
  },
  required: ['verdict', 'topic', 'summary', 'verified_points', 'gaps'],
  additionalProperties: false,
};

function parseDurationToken(token) {
  const hm = /^(\d+)h(\d+)m$/iu.exec(token);
  if (hm) return (Number(hm[1]) * 60 + Number(hm[2])) * 60_000;
  const h = /^(\d+(?:\.\d+)?)h$/iu.exec(token);
  if (h) return Math.round(Number(h[1]) * 3600_000);
  const m = /^(\d+)m$/iu.exec(token);
  if (m) return Number(m[1]) * 60_000;
  const s = /^(\d+)s$/iu.exec(token);
  if (s) return Number(s[1]) * 1000;
  return null;
}

export function formatDurationLabel(ms) {
  const totalSec = Math.round(Math.max(0, ms) / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours && mins) return `${hours}h${mins}m`;
  if (hours) return `${hours}h`;
  return secs ? `${mins}m${secs}s` : `${mins}m`;
}

export function formatCountdown(remainingMs) {
  const overdue = remainingMs <= 0;
  const totalSec = overdue ? Math.floor(Math.abs(remainingMs) / 1000) : Math.ceil(remainingMs / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad2 = (n) => String(n).padStart(2, '0');
  const clock = h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`;
  return overdue ? `+${clock}` : clock;
}

export function parseExamArgs(raw) {
  const text = raw.trim();
  if (!text) return { action: 'start', durationMs: DEFAULT_EXAM_MS, durationLabel: '30m', topic: '' };
  if (/^end$/iu.test(text)) return { action: 'end' };
  if (/^abort$/iu.test(text)) return { action: 'abort' };
  const [, first, rest = ''] = /^(\S+)(?:\s+([\s\S]+))?$/u.exec(text) ?? [];
  const parsed = parseDurationToken(first);
  if (parsed !== null) {
    if (parsed < MIN_EXAM_MS || parsed > MAX_EXAM_MS) {
      return { error: '考核时长需在 10s 至 4h 之间（默认 30m，如 /exam 30m、/exam 45m、/exam 1h）。' };
    }
    return { action: 'start', durationMs: parsed, durationLabel: formatDurationLabel(parsed), topic: rest.trim() };
  }
  return { action: 'start', durationMs: DEFAULT_EXAM_MS, durationLabel: '30m', topic: text };
}

export function buildExamContext(activeGateContent, { module, topic, durationLabel, goal, scope, learningTarget }) {
  return [
    `[EXAM 闭卷考核模式已激活 · ${module.id} · 时长 ${durationLabel}]`,
    learningTarget ? targetExamContext(learningTarget) : topic ? `考核主题：${topic}` : '考核主题：以当前模块 state.md 的最新进度与断点为考核对象。',
    '你现在处于严格闭卷考核状态，必须全程遵守下方 active-gate 协议。禁止直接代答、禁止客套迎合、禁止自行写盘；当用户结束考核时，Core 会单独向你请求结构化裁决（PASS 或 GAP；范围不适用则不裁决）。',
    '本场只检验闭卷实际能覆盖的能力。标准依赖代码运行、实验现象或真实产物时，不能改成背诵、降低 criterion 或给实作发 PASS；先说明限制，请本人另选闭卷范围或取消。普通已完成的产物不能代替本场独立作答，也不因缺少闭卷证据否定其实际工程结果。',
    goal ? '出题和裁决均须先按 goal.md 行号索引局部读取考核蓝图与禁考项、当前阶段标准；禁止凭摘要脑补细则。若纲领没有明确侧重、禁考边界或及格线，开考前用一句话确认缺项。'
      : scope ? `模块没有 goal.md；用户确认的本场侧重与禁考边界：${scope}` : '',
    '[强绑定 Skill：active-gate]\n' + activeGateContent,
  ].filter(Boolean).join('\n\n');
}

export function examOpeningPrompt({ topic, learningTarget }) {
  if (learningTarget) return '进入 EXAM 闭卷考核。按本场冻结的能力、通过标准和不考范围，换一个同范围的新情境让本人独立作答；不要复述原答案或给提示。' + '\n' + targetExamContext(learningTarget);
  return topic
    ? `进入 EXAM 闭卷考核，主题：${topic}。请按 active-gate 协议直接开考，不要寒暄，先抛出明确要求或第一题。`
    : '进入 EXAM 闭卷考核。请依据当前模块 state.md 的最新断点确定核心考察点，按 active-gate 协议直接开考，不要寒暄。';
}

export function examOpeningDisplay({ durationLabel, topic, learningTarget }) {
  topic = learningTarget?.ability ?? topic;
  return `开始闭卷考核（${durationLabel}${topic ? ' · ' + topic : ' · 按当前断点'}）`;
}

function cleanLine(value, label) {
  if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f\x7f-\x9f\r\n]/u.test(value)) {
    throw new Error(`${label} 无效。`);
  }
  return value.trim();
}

function slugifyTopic(topic, now) {
  const safe = topic.normalize('NFKC').toLowerCase()
    .replace(/[<>:"/\\|?*\x00-\x1f`~!@#$%^&()+=[\]{};',.，。！？；：、（）【】《》]/gu, ' ')
    .trim().replace(/\s+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 44);
  if (!safe || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu.test(safe)) {
    return `exam-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
  }
  return safe;
}

function localDate(now) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

async function uniqueEvidenceFile(directory, slug, now) {
  const evidenceDir = join(directory, 'evidence');
  const dirInfo = await lstat(evidenceDir).catch((e) => e.code === 'ENOENT' ? null : Promise.reject(e));
  if (dirInfo && !dirInfo.isDirectory()) throw new Error('evidence 必须是模块内的普通目录。');
  const date = localDate(now);
  for (let n = 1; n <= 99; n++) {
    const name = `${date}-${slug}${n === 1 ? '' : '-' + n}.md`;
    const exists = await lstat(join(evidenceDir, name)).then(() => true, (e) => e.code === 'ENOENT' ? false : Promise.reject(e));
    if (!exists) return `evidence/${name}`;
  }
  throw new Error('当日同名回执文件过多，请更换主题后重试。');
}

function verdictPrompt(exam, module, state, memory, transcript) {
  return [
    'ORDO EXAM 闭卷考核结案裁决。你只输出结构化 JSON，不运行写入命令。',
    '严格依据 active-gate 协议和下方本场考核完整对话给出客观裁决：',
    '保持开考范围与标准：不能闭卷验证的实作，不得通过口头复述宣称已验证，不能给实作发 PASS；普通产出与本场闭卷证据隔离。',
    '本场冻结标准若依赖闭卷内无法取得的实际运行、实验现象或产物，verdict 必须 UNASSESSED，summary 说明不能裁决的具体原因，verified_points 和 gaps 均为空；不偷换为记忆或口述标准，也不因此给实作记 GAP。只有范围适合闭卷时，才按下列标准裁决 PASS/GAP；未答对适用的闭卷问题仍按原规则处理。',
    exam.goalRequired
      ? '- verdict：按最新 goal.md 索引重新读取考核蓝图、禁考项和当前阶段标准，依据本场适用的及格线和现场独立作答给出 PASS/GAP，结论指出对应标准与证据。不因未答禁考细节判 GAP；缺少及格证据不得判 PASS。若纲领在考核中改动或没写及格线，只采用本场开考时适用或已与用户确认的标尺，不事后换题或补设要求。'
      : '- verdict：按本场确认的侧重与禁考边界；仅当用户独立讲通核心因果链、关键前提与主要边界且无致命漏洞时判 PASS。未作答、明显断层或依赖提示仍未闭环时判 GAP。',
    exam.scope && `[本场确认的边界] ${exam.scope}`,
    targetExamContext(exam.learningTarget),
    '- topic：简短明确的考核主题（单行）。',
    '- summary：2 句话以内的客观结论（单行，禁止客套夸奖）。',
    '- verified_points：若 PASS，给 3~5 条验证通过的关键点（单行）；若 GAP 可为空数组。',
    '- gaps：若 GAP，给 1~3 条精确的认知盲区及下一次需要核对的具体位置（单行）；若 PASS 可为空数组。',
    `[模块] ${module.id} · ${module.name}`,
    exam.topic && `[原定主题] ${exam.topic}`,
    '[当前 state.md]\n' + state,
    '[当前 memory.md]\n' + (memory ?? '无'),
    '[本场 EXAM 对话记录]\n' + JSON.stringify(transcript),
  ].filter(Boolean).join('\n\n');
}

function appendMemory(previous, lines, topic, date, requestedTopic) {
  const existing = new Set((previous ?? '').split(/\r?\n/).map((line) => line.trim().replace(/^[-*]\s+/, '')));
  const added = [...new Set(lines)].filter((line) => !existing.has(line)).map((line) => '- ' + line).join('\n');
  if (!added) return { added: '', after: previous };
  const crlf = /\r\n/.test(previous ?? '');
  const gap = /\n\r?\n$/.test(previous ?? '') ? '' : /\n$/.test(previous ?? '') ? '\n' : '\n\n';
  // Keep confirmed GAP bullets recognizable without classifying earlier free-form memories.
  const requested = requestedTopic ? ' requested=' + encodeURIComponent(requestedTopic) : '';
  const block = (previous ? gap : '') + '<!-- ORDO:EXAM_GAP ' + date + ' ' + encodeURIComponent(topic) + requested + ' -->\n'
    + added + '\n<!-- /ORDO:EXAM_GAP -->\n';
  return { added, after: (previous || '') + (crlf ? block.replace(/\n/g, '\r\n') : block) };
}

export async function proposeExamSettlement({ module, exam, session, transcript, now = new Date() }) {
  if (exam.learningTarget && !transcript.slice(1).some(t => t.role === 'user' && !t.interrupted && t.text?.trim()))
    throw Error('本场还没有独立作答，不能裁决；请先作答或 /exam abort 取消。');
  const [state, memory] = await Promise.all([
    readArchiveFile(module.directory, 'state.md'),
    readArchiveFile(module.directory, 'memory.md'),
  ]);
  if (state === null) throw new Error('当前模块缺少 state.md。');
  const raw = await session.send(verdictPrompt(exam, module, state, memory, transcript), undefined, { outputSchema: verdictSchema });
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw new Error('Codex 未返回可解析的考核裁决，请重试 /exam end。'); }
  const verdict = parsed?.verdict;
  if (verdict === 'UNASSESSED') {
    if (!Array.isArray(parsed.verified_points) || parsed.verified_points.length || !Array.isArray(parsed.gaps) || parsed.gaps.length)
      throw Error('未裁决不能同时登记通过点或盲区，请重新核对本场范围。');
    return {kind:'exam-unassessed',summary:cleanLine(parsed.summary,'未裁决原因')};
  }
  if (verdict !== 'PASS' && verdict !== 'GAP') throw new Error('考核裁决缺少有效 verdict（PASS / GAP）。');
  const topic = cleanLine(parsed.topic || exam.topic || module.name, '考核主题');
  // A route selects an intended scope; the verdict can legitimately name a narrower task.
  const requestedTopic = typeof exam.topic === 'string' && !/[\x00-\x1f\x7f-\x9f]/u.test(exam.topic) ? exam.topic.trim() : '';
  const summary = cleanLine(parsed.summary, '裁决结论');
  const elapsedLabel = formatDurationLabel(Date.now() - exam.startedAt);
  if (verdict === 'PASS') {
    const points = (Array.isArray(parsed.verified_points) ? parsed.verified_points : [])
      .map((item) => cleanLine(item, '验收要点')).slice(0, 5);
    if (!points.length) throw new Error('PASS 裁决缺少验证通过的关键点，请重试 /exam end。');
    const file = await uniqueEvidenceFile(module.directory, slugifyTopic(topic, now), now);
    const after = [
      `# EXAM PASS · ${topic}`, '',
      `- Date: ${localDate(now)}`, `- Module: ${module.id} · ${module.name}`,
      `- Elapsed: ${elapsedLabel} / ${exam.durationLabel}`, '- Verdict: PASS',
      ...(requestedTopic ? ['- Requested topic: '+requestedTopic] : []), '',
      '## Summary', summary, '', '## Verified Points', ...points.map((point) => `- ${point}`), '',
    ].join('\n');
    return { kind: 'exam', verdict, topic, requestedTopic, summary, points, elapsedLabel, directory: module.directory, file, before: null, after };
  }
  const gaps = (Array.isArray(parsed.gaps) ? parsed.gaps : []).map((item) => cleanLine(item, '认知盲区')).slice(0, 3);
  if (!gaps.length) throw new Error('GAP 裁决缺少具体认知盲区，请重试 /exam end。');
  const { added, after } = appendMemory(memory, gaps, topic, localDate(now), requestedTopic);
  return { kind: 'exam', verdict, topic, requestedTopic, summary, points: gaps, added, elapsedLabel, directory: module.directory, file: 'memory.md', before: memory, after };
}

export function examSettlementPreview(settlement) {
  const { verdict, topic, summary, points, file, added, elapsedLabel } = settlement;
  const header = verdict === 'PASS' ? 'EXAM 结案裁决 · PASS（验证通过 · 尚未写入）' : 'EXAM 结案裁决 · GAP（存在盲区 · 尚未写入）';
  const target = verdict === 'PASS'
    ? `── ${file} · 新建证据回执 ──`
    : `── memory.md · ${added ? '追加盲区至记忆（下次进模块显示在雷区）' : '记忆中已存在相同条目'} ──`;
  return [
    header,
    ...(settlement.requestedTopic && settlement.requestedTopic!==topic ? ['原选主题：'+settlement.requestedTopic] : []),
    `主题：${topic}  ·  耗时 ${elapsedLabel}`,
    `结论：${summary}`,
    '',
    target,
    ...points.map((item) => `- ${item}`),
  ].join('\n');
}

export async function saveExamSettlement(settlement) {
  const { directory, file, before, after, verdict, added } = settlement;
  if (verdict === 'GAP' && !added) return 'memory.md 已有相同记录，未重复写入。';
  if (verdict === 'GAP') {
    const current = await readArchiveFile(directory, 'memory.md');
    if (current !== before) throw new Error('memory.md 在结算期间已变化，请重新 /exam end。');
  }
  const stage = await mkdtemp(join(directory, '.ordo-exam-'));
  let createdDir = false;
  try {
    const staged = join(stage, 'next');
    await writeFile(staged, after, { flag: 'wx' });
    if (verdict === 'PASS') {
      const evidenceDir = join(directory, 'evidence');
      const dirInfo = await lstat(evidenceDir).catch((e) => e.code === 'ENOENT' ? null : Promise.reject(e));
      if (dirInfo && !dirInfo.isDirectory()) throw new Error('evidence 必须是模块内的普通目录。');
      if (!dirInfo) { await mkdir(evidenceDir); createdDir = true; }
      await link(staged, join(directory, file));
    } else if (before === null) {
      await link(staged, join(directory, file));
    } else {
      await rename(staged, join(directory, file));
    }
  } catch (error) {
    if (createdDir) await rmdir(join(directory, 'evidence')).catch(() => {});
    throw error;
  } finally {
    await rm(stage, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
  return verdict === 'PASS' ? `考核通过，已写入 ${file}。` : '已将盲区写入 memory.md（下次进模块将提示在雷区）。';
}
