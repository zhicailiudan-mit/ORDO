import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const start = '<!-- ORDO:GOAL_DIGEST_START -->';
const end = '<!-- ORDO:GOAL_DIGEST_END -->';

export const goalSkeleton = [
  '# 模块目标纲领', '', '## 一、总体目标', '', '## 二、第一性原理', '',
  '## 三、目标地图与阶段路线', '用地图定位当前问题，允许留白；阶段不是必须逐一考过的关卡。', '',
  '## 四、真实行动与观察办法', '按目的选择下一件小事、已有或将产生的产物与可观察现象，以及当前可略过的范围。不统一要求复述或提交报告。', '',
  '## 五、仅显式闭卷：考核蓝图与禁考项', '只有本人明确要求闭卷时适用；约定可闭卷验证的范围与标准，不把实作偷换成背诵验收。', '',
  '## 六、工程卫生红线', '', '## 七、摘要锚点', '', start, '', end, '',
].join('\n');

function indexOfGoal(lines) {
  const headings = [];
  let anchor;
  let summary;
  let fence;
  let comment = false;
  for (const [i, line] of lines.entries()) {
    if (!fence && (comment || /^ {0,3}<!--/u.test(line))) {
      if (!comment && line.trim() === start) anchor = i;
      if (!comment && line.trim() === end && anchor !== undefined) {
        summary = lines.slice(anchor + 1, i);
        anchor = undefined;
      }
      comment = !line.includes('-->');
      continue;
    }
    const boundary = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (boundary) {
      const token = boundary[1];
      if (!fence) fence = token;
      else if (token[0] === fence[0] && token.length >= fence.length && !boundary[2].trim()) fence = undefined;
      continue;
    }
    if (fence) continue;
    const heading = /^ {0,3}(#{1,2})[ \t]+(\S.*)$/u.exec(line);
    if (heading) headings.push({ line: i + 1, level: heading[1], title: heading[2].trim() });
  }
  return { headings, summary };
}

const boundedLine = (line) => line.length > 360 ? line.slice(0, 360) + '…' : line;
const digestOf = (lines) => lines.map((line) => line.trim()).filter(Boolean).slice(0, 15).map(boundedLine).join('\n');

export async function readGoal(directory) {
  const path = resolve(directory, 'goal.md');
  let bytes;
  try { bytes = await readFile(path); } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
  let source;
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch (error) {
    throw new Error(`${path}：须为有效的 UTF-8 文本。`, { cause: error });
  }
  const lines = source.split(/\r\n?|\n/u);
  const { headings, summary } = indexOfGoal(lines);
  if (summary) {
    const offset=lines.findIndex(l=>l.trim()===start)+1;
    return { path, headings, digest: digestOf(summary), anchored: true,
      digestLines:summary.map((text,i)=>({text,line:offset+i+1})) };
  }
  const section = headings.findLast(({ level }) => level === '##');
  const following = section && headings.find(({ line }) => line > section.line);
  const tail = section && lines.slice(section.line, following ? following.line - 1 : undefined);
  const digest = tail?.some((line) => line.trim() && !/^\s*<!--/u.test(line))
    ? digestOf(lines.slice(section.line - 1, following ? following.line - 1 : undefined)) : digestOf(lines.slice(0, 15));
  const offset=tail?.some(l=>l.trim()&&!/^\s*<!--/u.test(l)) ? section.line-1 : 0;
  return { path, headings, digest, anchored: false,
    digestLines:lines.slice(offset,offset+15).map((text,i)=>({text,line:offset+i+1})) };
}

export function formatGoal(goal) {
  if (!goal) return '';
  const toc = goal.headings.map(({ line, level, title }) => `L${line} ${level} ${boundedLine(title)}`).join('\n');
  return [
    `[模块目标：goal.md]\n路径：${goal.path}`,
    `章节行号：\n${toc || '（暂无）'}`,
    `${goal.anchored ? '摘要锚点' : '摘要兜底（未找到完整锚点）'}：\n${goal.digest || '（尚未填写）'}`,
    '日常先按摘要和地图定位，再按目标做真实的事；地图允许留白，阶段不是先修门禁，不默认导向考试。制定行动、核对产物/现象或调整路线时，按上方行号局部读相关正文，不凭摘要补细则；仅本人显式要求 EXAM 时读取闭卷蓝图、禁考项和适用标准。',
  ].join('\n');
}
