export const turnStateProtocol = [
  '普通回答（非 EXAM、非收尾结构化请求）末尾另起一行静默附带 [[STATE: layer=overview|mechanism|local|skeleton | assumed=<本轮默认已知的1个具体前提，或none>]]。layer 只选四个枚举之一；assumed 为 1～80 字可证伪的技术或上下文前提，不填 clarify/followup/continue 等动作预测。',
  '下一轮先对照上一轮 STATE 与本轮真实输入。输入直接推翻 assumed 时，在回答开头立即换讲法，并在尾部另起一行静默附带 [[EPISODE: kind=mismatch|shift|transfer | reason=<1～120字客观原因>]]：mismatch 仅真实前提错位；shift 仅本人显式临时换展示粒度，不固化；transfer 仅本人独立推演出可核验新结论。普通顺推、笔误纠正不附 EPISODE，不预测下一轮动作。',
].join('\n');

const line = (value, max) => value && value.length <= max &&
  !/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]|\[\[|\]\]/u.test(value);

export function parseTurnControl(type, value) {
  if (type === 'STATE') {
    const m = /^layer=(overview|mechanism|local|skeleton)\s*\|\s*assumed=(.*?)$/u.exec(value);
    const assumed = m?.[2].trim();
    return m && line(assumed, 80) && !/\b(?:clarify|followup|follow-up|continue)\b/iu.test(assumed)
      ? { layer:m[1], assumed } : undefined;
  }
  const m = /^kind=(mismatch|shift|transfer)\s*\|\s*reason=(.*?)$/u.exec(value);
  const reason = m?.[2].trim();
  return m && line(reason, 120) ? { kind:m[1], reason } : undefined;
}
