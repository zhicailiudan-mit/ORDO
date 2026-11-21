import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readArchiveFile } from './archive-files.js';
import { formatGoal, readGoal } from './goal.js';
import { hygieneProtocol, readHygiene } from './hygiene.js';
import { readState } from './modules.js';
import { formatSkillInventory, scanSkills } from './skills.js';

export async function readFocus(workspace) {
  const file = join(workspace, 'global', 'focus.md');
  const focus = await readFile(file, 'utf8');
  if (focus.replace(/\r?\n$/, '').split(/\r?\n/).length > 20) {
    throw new Error(`${file}：全文最多 20 行。`);
  }
  return focus;
}

export async function loadModuleContext(workspace, module, { hygieneSignals = true, managed = false } = {}) {
  const { directory, id, name, resources } = module;
  const global = join(workspace, 'global');
  const [operator, focus, hygiene, goal, { state, status }, memory, skills] = await Promise.all([
    readFile(join(global, 'operator.md'), 'utf8'),
    readFocus(workspace),
    readHygiene(workspace),
    readGoal(directory),
    readState(directory),
    managed ? readArchiveFile(directory, 'memory.md') :
      readFile(join(directory, 'memory.md'), 'utf8').catch((error) => {
        if (error.code === 'ENOENT') return '';
        throw error;
      }),
    scanSkills(workspace, directory),
  ]);
  const context = [
    `[当前模块]\n${id} · ${name}`,
    `[全局工作提示词：operator.md]\n${operator.trimEnd()}`,
    `[全局焦点：focus.md]\n${focus.trimEnd()}`,
    `[全局工程卫生：hygiene.md]\n${hygiene.trimEnd()}`,
    hygieneSignals && hygieneProtocol(join(global, 'incidents.json')),
    managed && '状态、记忆及方法由 ORDO 另行整理；不要直接修改，也不要在答复附加进度协议。需要使用某个模块或全局 Skill 时，每一轮都先用 ordo_load_skill 选择并取得当前版本（包含已熟悉的 Skill）；不要自行读路径代替加载。无关时不调用。',
    formatGoal(goal),
    `[模块状态：state.md]\n${state.trimEnd()}`,
    memory && `[模块记忆：memory.md]\n${memory.trimEnd()}`,
    `[可用 Skill 清单（同名时模块优先，正文按需读取）]\n${formatSkillInventory(skills)}`,
    `[外部资料路径]\n${Object.entries(resources).map(([label, path]) => `${label}: ${path}`).join('\n') || '无'}`,
  ].filter(Boolean).join('\n\n');
  return { context, state, memory, status, focus, goal, hasMemory: Boolean(memory), skills };
}

export async function assembleContext(workspace, module, options) {
  return (await loadModuleContext(workspace, module, options)).context;
}
