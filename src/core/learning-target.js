import { stat } from 'node:fs/promises';
import { join } from 'node:path';

const fields = ['ability', 'criterion', 'boundary'];

// Changes to another module or a waiting quote do not change this learning scope.
export async function learningMaterialStamp(directory, skills) {
  const files = ['module.yaml', 'goal.md', 'state.md', 'memory.md'].map(f => join(directory, f));
  return JSON.stringify(await Promise.all([...files, ...skills.map(s => s.path)].map(async file => {
    try {
      const s = await stat(file, {bigint:true});
      return [file, String(s.mtimeNs), String(s.ctimeNs), String(s.size)];
    } catch (e) { if (e.code === 'ENOENT') return [file, null]; throw e; }
  })));
}

export function learningTarget(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== fields.length || fields.some(k => !Object.hasOwn(value, k)))
    throw Error('学习目标须包含 ability、criterion、boundary 三项。');
  const result = {};
  for (const key of fields) {
    const text = value[key];
    if (typeof text !== 'string' || !text.trim() || text.length > 600 ||
        /[\x00-\x1f\x7f-\x9f]/u.test(text) || !/\p{Script=Han}/u.test(text))
      throw Error('学习目标三项须为非空的单行中文短句。');
    result[key] = text.trim();
  }
  return result;
}

export function sameLearningTarget(a, b) {
  try {
    const x = learningTarget(a), y = learningTarget(b);
    return fields.every(k => x[k] === y[k] && a[k] === b[k]);
  } catch { return false; }
}

export const learningTargetTool = {
  type: 'function', name: 'ordo_learning_target', deferLoading: false,
  description: '报告本轮仍在学习的本人能力目标，或以 null 清除。成功完成回复才生效；不是掌握证明，不写盘。',
  inputSchema: { type: 'object', properties: { target: { anyOf: [
    { type: 'null' }, { type: 'object', properties: Object.fromEntries(fields.map(k => [k, { type: 'string' }])),
      required: fields, additionalProperties: false },
  ] } }, required: ['target'], additionalProperties: false },
};

export const learningProtocol = [
  '[日常带读与当前能力目标]',
  '读真实源码、论文或进行其他具体学习任务时，若本模块清单有匹配的方法，先用 ordo_load_skill 加载当轮版本再采用；教学细节遵循模块已有方法，不凭熟悉程度跳过加载。',
  '进入一个值得深读的新问题时，结合本模块目标、这次实际材料和本人意图，用自然中文先说明：本人要能独立做什么、做到什么可停、这次不深入什么。ability 是本人的具体能力，criterion 是可观察的停读线，boundary 是这次不深入和不考的范围；不把 state 流水账、助手将讲的话题或已经讲过冒充能力。三项只写范围与标准，不放原答案、提示或解题步骤。',
  '机制阅读可在关键转折留一次预测；设计讨论可留一次取舍及理由；排障可留一次观察对照。挑真正需要本人判断的位置，不每轮测验，不强迫练习，已经作出的判断直接沿用。全景、闲问、单个术语先直接回答，不硬套带读；本人暂停、收束或换题时尊重，不继续追问。讲过、练对与闭卷独立通过分别对待，普通练习不写 PASS/GAP 或考核记录。',
  '仅普通对话使用 ordo_learning_target：新深读目标报告三字段 target，有实质范围变化才更新；同一问题的普通追问、自然作答或练习仍沿用目标，不必重复调用或在正文重复。本人暂停、换题、结束学习，或总览/闲问已取代原深读时须显式 target=null。目标只在成功回复后更新，中断不发布未完成的新目标。不得从旧 state 或历史助手回复补造目标。EXAM 不用此工具。它只更新临时学习视图，不写状态、记忆或档案。',
].join('\n');

export function targetExamContext(target) {
  if (!target) return '';
  return '[本场冻结的能力目标，仅为范围和标准]\n' + JSON.stringify(target) + '\n' +
    '以 ability 为考察能力、criterion 为通过标准、boundary 为不考范围；遵守 goal.md 的禁考项，若冲突或标准缺项先确认，不扩考。由你给出同一范围的新情境，让本人独立作答；不要复用学习时的原问题、答案或提示，不因之前讲过、练对或助手的总结判通过。裁决只依据本场独立作答，无作答不得 PASS。';
}
