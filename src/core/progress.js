import { readArchiveFile, saveArchive } from './archive-files.js';
import { stateSummary } from './modules.js';

export const progressProtocol = [
  '[ORDO 按轮自动保存状态与记忆]',
  '在每次常规对话的最终答复末尾，另起一行添加 [[ORDO_PROGRESS: {"state":null,"memory":[]}]]。不加代码围栏，不在正文解释这行。EXAM、结构化归档或裁决不发这行。',
  '由 Core 验证并写入当前模块，不能自行调用工具改 state.md、memory.md 或 Skill。operator.md 中旧的 /close 审批约定不适用于这条状态/记忆自动保存协议。',
  'state：有可接续的新进度时给完整 Markdown（用 JSON 的 \\n 表示换行），首行 STATUS: 非空短摘要，全文最多 30 行。保留仍有效的背景和未完成事项；写清本轮已经讲到哪，并用独立的「下一步：」一行注明接续点，不把已经讲过的当作下一步，也不把讲过当作用户已掌握。无新进度则 null，不复抄旧状态。',
  'memory：只追加本轮用户明确表达或有具体证据支持、下次仍有用的偏好、误区和纠偏，至多 3 条单行文字；无新增则 []。不记临时步骤、猜测、对话流水、密钥、口令或隐私。不要提议改其他文件。',
].join('\n');

const unsafe = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u;

export async function saveProgress(directory, before, raw) {
  if (raw === undefined) throw new Error('Codex 未返回接续信息，保留上次保存的进度。');
  let draft;
  try {
    if (raw.length <= 12_000) draft = JSON.parse(raw);
  } catch {
    // A malformed control line must never cause any file to be rewritten.
  }
  if (!draft || Object.keys(draft).length !== 2 ||
      !(draft.state === null || typeof draft.state === 'string' && !unsafe.test(draft.state)) ||
      !Array.isArray(draft.memory) || draft.memory.length > 3 || draft.memory.some((line) =>
        typeof line !== 'string' || !line.trim() || line.length > 400 || unsafe.test(line) || /[\r\n]/u.test(line))) {
    throw new Error('Codex 返回的接续信息无效，保留上次保存的进度。');
  }

  const changes = [];
  const state = draft.state?.replace(/\r\n?/gu, '\n').trimEnd();
  if (state !== undefined) {
    stateSummary(state);
    const old = before.state.replace(/\r\n/gu, '\n').trimEnd();
    if (state !== old) changes.push({
      file: 'state.md', before: before.state,
      after: (state + '\n').replace(/\n/gu, before.state.includes('\r\n') ? '\r\n' : '\n'),
    });
  }
  const normalize = (line) => line.trim().replace(/^[-*]\s+/u, '');
  const memory = before.memory ?? '';
  const known = new Set(memory.split(/\r?\n/u).map(normalize));
  const added = [...new Set(draft.memory.map(normalize))].filter((line) => line && !known.has(line));
  if (added.length) {
    const eol = memory.includes('\r\n') ? '\r\n' : '\n';
    const gap = !memory || memory.endsWith(eol + eol) ? '' : memory.endsWith(eol) ? eol : eol + eol;
    changes.push({ file: 'memory.md', before: before.memory, after: memory + gap + added.map((line) => '- ' + line + eol).join('') });
  }

  if (!changes.length) return { changed: false };
  const warning = await saveArchive({ directory, changes, conflict: '在本轮对话期间已被修改，保留磁盘上的版本。' });
  return { changed: true, warning };
}

export async function savedProgress(directory) {
  const [state, memory] = await Promise.all([
    readArchiveFile(directory, 'state.md'), readArchiveFile(directory, 'memory.md'),
  ]);
  if (state === null) throw new Error('当前模块缺少 state.md。');
  return ['已保存的状态与记忆', '状态\n' + state.trimEnd(), '记忆\n' + (memory?.trimEnd() || '暂无'),
    '需要手工校订时可在模块内用 /open state 或 /open memory。'].join('\n\n');
}
