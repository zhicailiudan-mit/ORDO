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
  const privateModule = module.foreground?.provider === 'agy';
  const allowedSkills = privateModule ? skills.filter(s => s.scope === 'module') : skills;
  const context = [
    `[当前模块]\n${id} · ${name}`,
    !privateModule && `[全局工作提示词：operator.md]\n${operator.trimEnd()}`,
    !privateModule && `[全局焦点：focus.md]\n${focus.trimEnd()}`,
    !privateModule && `[全局工程卫生：hygiene.md]\n${hygiene.trimEnd()}`,
    !privateModule && hygieneSignals && hygieneProtocol(join(global, 'incidents.json')),
    managed && '[当前运行契约] 普通对话与收尾均由你承担；/evolve 是查看和回应，不需要先 on，无后台模型代办。旧操作笔记里若有其他说法，以此为准。',
    managed && '你负责本模块的判断与提炼。先对照本轮目标、实际交付和已加载方法，有偏差先修当前答复；方法已写明而漏做就改执行，不重复堆规则。沉默或追问不表示掌握、满意或偏好。仅在明确且值得保留时可用 ordo_note 留本轮原话候选；没有就不记。不要在答复附总结协议或自行写学习资产。收到本线程收尾请求才回顾整场，只提交可核验的变化。需要使用某个模块或全局 Skill 时，每一轮都先用 ordo_load_skill 选择并取得当前版本（包含已熟悉的 Skill）；不要自行读路径代替加载。无关时不调用。',
    privateModule && '个人资料只有本人明确表达的事实可以提出记录（ordo_note kind=profile）；助手建议、推断不是用户事实。若本人想结合档案聊，选一个相关类别（身体、心情、学业或生活），用 ordo_note kind=profile_read，text 引本人本轮原话、topic 指明类别；请本人核对本机即将显示的节选，未同意前你还没读到，不能假装记得。若已收到本人选择的节选，直接结合它回答，不再申请。不要声称候选已经写入。不得尝试访问本地其他档案或其他模块。',
    privateModule ? goal?.digest && '[本模块目标与身份]\n' + goal.digest : formatGoal(goal),
    `[模块状态：state.md]\n${state.trimEnd()}`,
    memory && `[模块记忆：memory.md]\n${memory.trimEnd()}`,
    `[可用 Skill 清单（同名时模块优先，正文按需读取）]\n${formatSkillInventory(allowedSkills)}`,
    !privateModule && `[外部资料路径]\n${Object.entries(resources).map(([label, path]) => `${label}: ${path}`).join('\n') || '无'}`,
  ].filter(Boolean).join('\n\n');
  return { context, state, memory, status, focus, goal, hasMemory: Boolean(memory), skills:allowedSkills };
}

export async function assembleContext(workspace, module, options) {
  return (await loadModuleContext(workspace, module, options)).context;
}
