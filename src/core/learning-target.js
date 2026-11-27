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
  description: '可选地报告本轮临时学习下一步与观察办法，或以 null 清除；不是提交要求、掌握证明或开考，不写盘。',
  inputSchema: { type: 'object', properties: { target: { anyOf: [
    { type: 'null' }, { type: 'object', properties: Object.fromEntries(fields.map(k => [k, { type: 'string' }])),
      required: fields, additionalProperties: false },
  ] } }, required: ['target'], additionalProperties: false },
};

export const learningProtocol = [
  '[学习定位与可选下一步]',
  '读真实源码、论文或进行其他具体学习任务时，若本模块清单有匹配的方法，先用 ordo_load_skill 加载当轮版本再采用；教学细节遵循模块已有方法，不凭熟悉程度跳过加载。',
  '先用已有地图定位：结合 goal.md、当前材料和本人意图，看清现在的问题在整体哪里，再按目标做真实的事。地图允许留白，读到足以支持下一步就可以动手；不把先读完整、先讲透或阶段考试作为行动前提。闲问、全景或纯浏览直接回应，不硬塞任务与目标。',
  '需要具体推进时可给一个临时 learningTarget：ability 是本人的具体能力与下一件能做的小事，criterion 说明怎样从产物或现象看出结果，boundary 说明当前先略过什么。由模块按目的选择事情和产物，不统一要求个人输出考核。三项只写行动范围与观察办法，不放原答案或解题步骤，不把 state 流水账、助手话题或已经讲过冒充本人能力。',
  '实作学习由本人判断和写代码，Agent 给地图、线索与审阅；可用小实验、故障现象或设计决定观察结果。论文可写自己的理解，备考可做题，不一律改成机制复述。已经有的代码、实验现象、笔记或判断直接引用，不再要求同义复述或重新提交。不每轮测验，不强迫练习，不要求额外提交表单、证明或报告；可以自然结束，不以未提交、暂停或没闭卷记为欠账或认知缺口。',
  '闭卷仅在本人显式要求时通过已有 /exam 入口进行，日常推进不默认导向自测；请求看看产物、核对现象或讨论设计不等于要求闭卷。讲过、做过、已观察的产物和闭卷独立通过分别记录，普通产出不制造掌握结论，不写 PASS/GAP 或考核回执。不能闭卷验证的实作，不得偷换成背诵并给实作发 PASS。',
  '仅普通对话使用可选的 ordo_learning_target：有具体下一步时报告三字段 target，有实质范围变化才更新；同一问题的普通追问、自然作答或动手仍沿用目标，不必重复调用或在正文重复。本人暂停、换题、结束学习，或总览/闲问已取代原行动时须显式 target=null，尊重收束，不强留作业。目标只在成功回复后更新，中断不发布未完成的新目标。不得从旧 state 或历史助手回复补造目标。EXAM 不用此工具。它只更新临时学习视图，不写状态、记忆或档案。',
].join('\n');

export function targetExamContext(target) {
  if (!target) return '';
  return '[本场冻结的能力目标，仅为范围和标准]\n' + JSON.stringify(target) + '\n' +
    '以 ability 为考察能力、criterion 为通过标准、boundary 为不考范围；遵守 goal.md 的禁考项，若冲突或标准缺项先确认，不扩考。先核对本场闭卷能否验证该标准：若目标依赖实际代码运行、实验现象或实物产出，不得把它偷换成口头背诵或另一个更容易的标准；应说明限制，请本人另选可闭卷范围或取消，不给实作发 PASS。可闭卷时由你给出同一范围的新情境，让本人独立作答；不要复用学习时的原问题、答案或提示，不因之前讲过、练对或助手的总结判通过。裁决只依据本场独立作答，无作答不得 PASS。';
}
