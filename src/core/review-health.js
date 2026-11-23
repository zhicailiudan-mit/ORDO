import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readEvolution } from './evolution-store.js';
import { lockActive } from './file-lock.js';
import { readModule } from './modules.js';

// Only project identifiers and enumerated outcomes leave this reader. Quotes, state,
// goals, file contents, model prose and parser error text can contain private data.
const identifier = /^[\p{L}\p{N}_-]{1,80}$/u;
const skillFile = /^skills\/[\p{L}\p{N}_-]{1,80}(?:\.md|\/SKILL\.md)$/u;
const checks = {
  held: '复盘暂停', not_loaded: '已采纳版本未投放', recurred: '已投放仍复发',
};
async function inspect(directory, flag) {
  let book = await readEvolution(directory);
  const owner = await lockActive(directory,'review'), lines=[];
  if (owner) lines.push('模块事务仍在处理，不按失败统计。');
  else if (book.applying) lines.push('查归档：有待恢复事务，核对本模块磁盘文件，不回放模型。');
  else if (book.permit === 'held') { flag('held'); lines.push('旧后台复盘曾暂停，历史未重放。'); }
  else lines.push('显式结束时由原会话收尾，不另开后台模型。');
  const closures = Object.values(book.closures ?? {});
  const incomplete=closures.filter(c=>c.status==='incomplete').length;
  if (incomplete) lines.push('有 '+incomplete+' 场收尾未完成，原话保留，未自动重试。');
  const started=closures.filter(c=>c.status==='closing').length;
  if (started) lines.push('有 '+started+' 场已开始收尾、未见完成回执（可能仍在处理），不重发模型请求。');
  if (closures.some(c=>c.status==='done')) lines.push('已有原会话收尾回执。');
  if (book.pending) lines.push('有待审批提案；等待决定是正常状态。');
  const latest = new Map();
  for (const h of book.history) {
    if (!h || !['accepted','rejected'].includes(h.decision)) throw Error('history');
    if (h.decision === 'accepted' && !h.undoneAt && skillFile.test(h.file)) latest.set(h.file, h);
  }
  for (const [file, h] of latest) {
    const o = h.observation;
    let result;
    if (!h.version || !o?.turn) result = h.version ? '暂无可比回合，不能判断效果。' : '未记载采纳版本，不能判断投放或效果。';
    else if (o.status === 'not_loaded') { flag(o.status); result = '查加载：可比回合未投放采纳版本；先查方法选择与交付，不改写正文。'; }
    else if (o.status === 'recurred') { flag(o.status); result = '查执行：投放后记录到问题复发；复核任务与应有行为，再定是否需工程修复。'; }
    else if (o.status === 'behavior_changed') result = '可比回合有已记录的行为变化；不等于体验改善。';
    else result = '回看证据不足，不判成败。';
    const modelKnown = r => Boolean(r?.requestedModel && r.requestedEffort);
    if (o && (!modelKnown(o.modelRun) || !h.evidence?.length || !h.evidence.every(e => modelKnown(e?.modelRun)))) {
      result += ' 模型条件不全，不能归因。';
    }
    lines.push(file + '：' + result);
  }
  return lines;
}

export async function reviewHealth(workspace) {
  const root = join(workspace, 'modules'), lines = [], groups = new Map();
  for (const entry of (await readdir(root, {withFileTypes:true})).sort((a,b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const id = identifier.test(entry.name) ? entry.name : '〔模块标识未展示〕', directory = join(root, entry.name);
    try { if (!await readModule(directory)) continue; }
    catch { lines.push(id + ' · 模块清单或状态无效，检查 module.yaml / state.md。'); continue; }
    try {
      const signals = new Set(), rows = await inspect(directory, key => signals.add(key));
      lines.push(id + ' · ' + rows.join('\n  '));
      for (const key of signals) {
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(id);
      }
    } catch { lines.push(id + ' · 账本或游标不可核验，检查 sessions/evolution.json 与 active.jsonl；不判学习成败。'); }
  }
  for (const [key, ids] of groups) if (ids.length > 1) {
    lines.push('跨模块同类现象：' + checks[key] + '（' + ids.join('、') + '）；不据此认定同一根因。');
  }
  return lines.join('\n') || '没有已登记模块。';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(await reviewHealth(process.argv[2] ?? fileURLToPath(new URL('../../workspace/', import.meta.url)))); }
  catch { console.error('无法读取此工作区的 modules 目录。'); process.exitCode = 1; }
}
