import { openIncidents, readIncidents } from './incidents.js';
import { scanModules } from './modules.js';

export function readOverview(workspace) {
  return Promise.all([scanModules(workspace), readIncidents(workspace)]);
}

export function incidentOverview(incidents, { audit = false } = {}) {
  const active = openIncidents(incidents);
  const summary = active.length ? [
    '未闭环 Incident：',
    ...active.map(({ id, description, source, history }) => {
      const latest = history?.at(-1);
      return `- ${id} · ${description}${audit ? `（${source === 'auto' ? '自动' : '人工'}）` : ''}` +
        (audit && latest?.kind === 'reopen' ? `；返工：${latest.reason}` : '');
    }),
  ].join('\n') : '无未闭环 Incident。';
  if (!audit) return summary;
  const dismissed = incidents.filter(({ status }) => status === 'dismissed');
  const closed = incidents.filter(({ status }) => status === 'closed');
  return [summary, dismissed.length ? '已驳回（保留原记录）：' : '无已驳回记录。',
    ...dismissed.map(({ id, description, dismissal }) => `- ${id} · ${description}；理由：${dismissal.reason}`),
    closed.length ? '已结案（有复发证据可重开）：' : '',
    ...closed.map(({ id, description, history }) => `- ${id} · ${description}；回执：ops/evidence/${history.at(-1).receipt}`),
  ].join('\n');
}

export function overview(modules, incidents) {
  return [
    `已注册模块：${modules.length}`,
    ...modules.map(({ id, name, status }, index) => `${index + 1}  ${id} · ${name}\n  ${status}`),
    '',
    incidentOverview(incidents),
    '',
    '输入编号或 /use <模块 ID> 进入；用 @<模块 ID> <问题> 直接提问。',
    '/list 刷新 · /incident list 查看卫生台账 · /quit 退出。',
  ].join('\n');
}

export function moduleWelcome({ id, name, resources }, { state, status }) {
  const notes = state.split(/\r?\n/).slice(1)
    .map((line) => line.trim().replace(/^(?:#{1,6}\s+|[-*+]\s+)/u, '')).filter(Boolean);
  const next = notes.find((line) => /^(?:\*\*)?(?:下一步|接续点)\s*[：:]/u.test(line));
  const titles = Object.keys(resources);
  const entry = [
    `已进入 ${id} · ${name}`,
    `当前进度：${status.replace(/^STATUS:[ \t]*/, '')}`,
    next ?? (notes.length === 1 ? notes[0] : ''),
    titles.length ? `资料索引：${titles.join('、')}` : '',
  ].filter(Boolean);
  return [...entry, '', '直接提问；对话自动保留。/evolve 查看模块复盘，/close 回大厅。'].join('\n');
}
