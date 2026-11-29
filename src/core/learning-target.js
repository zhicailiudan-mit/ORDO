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

export const learningProtocol = [
  '先用已有地图定位当前问题，再按本人的目标推进；相关专门方法按需加载。',
  '实作由本人判断和动手，Agent 给地图、线索与审阅；已有产物直接核对，不强迫同义复述。',
  '闭卷仅在本人显式使用 /exam 时进行；讲过、观察过和独立通过分别记录，不制造掌握结论。',
  '闲问、全景和自然收束直接回应，不硬塞任务、目标或练习。',
].join('\n');

export function targetExamContext(target) {
  if (!target) return '';
  return '[本场冻结的能力目标，仅为范围和标准]\n' + JSON.stringify(target) + '\n' +
    '以 ability 为考察能力、criterion 为通过标准、boundary 为不考范围；遵守 goal.md 的禁考项，若冲突或标准缺项先确认，不扩考。先核对本场闭卷能否验证该标准：若目标依赖实际代码运行、实验现象或实物产出，不得把它偷换成口头背诵或另一个更容易的标准；应说明限制，请本人另选可闭卷范围或取消，不给实作发 PASS。可闭卷时由你给出同一范围的新情境，让本人独立作答；不要复用学习时的原问题、答案或提示，不因之前讲过、练对或助手的总结判通过。裁决只依据本场独立作答，无作答不得 PASS。';
}
