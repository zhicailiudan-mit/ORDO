import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { hygieneProtocol, readHygiene } from './hygiene.js';
import { readState } from './modules.js';

async function ifMissing(read, empty) {
  try {
    return await read();
  } catch (error) {
    if (error.code === 'ENOENT') return empty;
    throw error;
  }
}

export async function readFocus(workspace) {
  const file = join(workspace, 'global', 'focus.md');
  const focus = await readFile(file, 'utf8');
  if (focus.replace(/\r?\n$/, '').split(/\r?\n/).length > 20) {
    throw new Error(`${file}：全文最多 20 行。`);
  }
  return focus;
}

export async function loadModuleContext(workspace, module, { hygieneSignals = true } = {}) {
  const { directory, id, name, resources } = module;
  const global = join(workspace, 'global');
  const [operator, focus, hygiene, { state, status }, memory, skills] = await Promise.all([
    readFile(join(global, 'operator.md'), 'utf8'),
    readFocus(workspace),
    readHygiene(workspace),
    readState(directory),
    ifMissing(() => readFile(join(directory, 'memory.md'), 'utf8'), ''),
    ifMissing(() => readdir(join(directory, 'skills'), { withFileTypes: true }), []),
  ]);
  const context = [
    `你正在 ORDO 的 ${id} 模块（${name}）内对话。仅执行用户授权的操作；状态、记忆和 Skill 由 ORDO 的 /close 归档，不要直接改写。`,
    '只在用户明确指定时借用其他模块的材料。按需局部读取当前模块的 Skill 与外部资料。',
    '回复默认不用 Markdown 表格；比较多项内容时用简短小标题或列表逐项说明，除非用户明确要求表格。用 Markdown 标题划分主题，正文适当分段，文件路径与文件名用反引号标出。不要在正文铺开裸 URL，用短而有意义的链接标题。',
    `[全局规则：operator.md]\n${operator.trimEnd()}`,
    `[全局焦点：focus.md]\n${focus.trimEnd()}`,
    `[全局工程卫生：hygiene.md]\n${hygiene.trimEnd()}`,
    hygieneSignals && hygieneProtocol,
    `[模块状态：state.md]\n${state.trimEnd()}`,
    memory && `[模块记忆：memory.md]\n${memory.trimEnd()}`,
    `[Skill 文件名（相对模块目录）]\n${skills.filter((entry) => entry.isFile()).map((entry) => `skills/${entry.name}`).sort().join('\n') || '无'}`,
    `[外部资料路径]\n${Object.entries(resources).map(([label, path]) => `${label}: ${path}`).join('\n') || '无'}`,
  ].filter(Boolean).join('\n\n');
  return { context, state, status, focus, hasMemory: Boolean(memory) };
}

export async function assembleContext(workspace, module, options) {
  return (await loadModuleContext(workspace, module, options)).context;
}
