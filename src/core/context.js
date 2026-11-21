import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { formatGoal, readGoal } from './goal.js';
import { hygieneProtocol, readHygiene } from './hygiene.js';
import { readState } from './modules.js';
import { formatSkillInventory, scanSkills } from './skills.js';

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
  const [operator, focus, hygiene, goal, { state, status }, memory, skills] = await Promise.all([
    readFile(join(global, 'operator.md'), 'utf8'),
    readFocus(workspace),
    readHygiene(workspace),
    readGoal(directory),
    readState(directory),
    ifMissing(() => readFile(join(directory, 'memory.md'), 'utf8'), ''),
    scanSkills(workspace, directory),
  ]);
  const context = [
    `[当前模块]\n${id} · ${name}`,
    `[全局工作提示词：operator.md]\n${operator.trimEnd()}`,
    `[全局焦点：focus.md]\n${focus.trimEnd()}`,
    `[全局工程卫生：hygiene.md]\n${hygiene.trimEnd()}`,
    hygieneSignals && hygieneProtocol(join(global, 'incidents.json')),
    formatGoal(goal),
    `[模块状态：state.md]\n${state.trimEnd()}`,
    memory && `[模块记忆：memory.md]\n${memory.trimEnd()}`,
    `[可用 Skill 清单（同名时模块优先，正文按需读取）]\n${formatSkillInventory(skills)}`,
    `[外部资料路径]\n${Object.entries(resources).map(([label, path]) => `${label}: ${path}`).join('\n') || '无'}`,
  ].filter(Boolean).join('\n\n');
  return { context, state, status, focus, goal, hasMemory: Boolean(memory), skills };
}

export async function assembleContext(workspace, module, options) {
  return (await loadModuleContext(workspace, module, options)).context;
}
