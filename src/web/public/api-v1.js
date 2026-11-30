import { apiRequest } from './api.js';

let cmModPromise = null;
export const loadCodeMirror = () => (cmModPromise ??= import('./vendor/codemirror.js'));

const enc = v => encodeURIComponent(String(v));

// Modules & Configuration
export const listModules = (includeArchived = false, signal) =>
  apiRequest('GET', '/api/modules', { query: includeArchived ? { includeArchived: 'true' } : null, signal, fallback: '读取模块列表失败' });
export const createModule = body =>
  apiRequest('POST', '/api/modules', { body, fallback: '创建模块失败' });
export const getModuleDetail = (m, signal) =>
  apiRequest('GET', `/api/modules/${enc(m)}`, { signal, fallback: '读取模块详情失败' });
export const getModuleGoalMap = (m, signal) =>
  apiRequest('GET', `/api/modules/${enc(m)}/goal-map`, { signal, fallback: '读取学习路线失败' });
export const getMemoryWorkbench = (m, signal) =>
  apiRequest('GET', `/api/modules/${enc(m)}/memory-workbench`, { signal, fallback: '读取记忆工作集失败' });
export const previewGoalMap = (m, content, signal) =>
  apiRequest('POST', `/api/modules/${enc(m)}/goal-preview`, { body: { content }, signal, fallback: '预览学习路线失败' });
export const renameModule = (m, body) =>
  apiRequest('PATCH', `/api/modules/${enc(m)}`, { body, fallback: '重命名模块失败' });
export const archiveModule = (m, body) =>
  apiRequest('PUT', `/api/modules/${enc(m)}/archive`, { body, fallback: '归档状态更新失败' });
export const previewEngineSwitch = (m, body) =>
  apiRequest('POST', `/api/modules/${enc(m)}/engine-preview`, { body, fallback: '预览引擎切换失败' });
export const applyEngineSwitch = (m, body) =>
  apiRequest('POST', `/api/modules/${enc(m)}/engine-apply`, { body, fallback: '应用引擎切换失败' });
export const setReviewPolicy = (m, body) =>
  apiRequest('PUT', `/api/modules/${enc(m)}/review-policy`, { body, fallback: '更新自动复盘开关失败' });
export const setProfileBinding = (m, body) =>
  apiRequest('PUT', `/api/modules/${enc(m)}/profile-binding`, { body, fallback: '更新档案绑定失败' });
export const setMethodPolicy = (m, body) =>
  apiRequest('PUT', `/api/modules/${enc(m)}/method-policy`, { body, fallback: '更新方法启用状态失败' });

// Managed Assets (state, goal, memory, memory/<topic>, skills/*, global/persona, global/memory)
export const listAssets = (scope, moduleId = null, signal) =>
  apiRequest('GET', '/api/assets', { query: scope === 'module' ? { scope, moduleId } : { scope }, signal, fallback: '读取资产列表失败' });
export const getAsset = (scope, key, moduleId = null, signal) =>
  apiRequest('GET', '/api/asset', { query: scope === 'module' ? { scope, moduleId, key } : { scope, key }, signal, fallback: '读取资产失败' });
export const putAsset = (scope, key, body, moduleId = null) =>
  apiRequest('PUT', '/api/asset', { query: scope === 'module' ? { scope, moduleId, key } : { scope, key }, body, fallback: '保存资产失败' });

// Local Resources & Reader
export const listResources = (m, signal) =>
  apiRequest('GET', `/api/modules/${enc(m)}/resources`, { signal, fallback: '读取资料列表失败' });
export const addResource = (m, body) =>
  apiRequest('POST', `/api/modules/${enc(m)}/resources`, { body, fallback: '登记资料失败' });
export const deleteResource = (m, r, body) =>
  apiRequest('DELETE', `/api/modules/${enc(m)}/resources/${enc(r)}`, { body, fallback: '解绑资料失败' });
export const listEntries = (m, r, entry = '', cursor = null, signal) =>
  apiRequest('GET', `/api/modules/${enc(m)}/resources/${enc(r)}/entries`, { query: cursor ? { entry, cursor } : { entry }, signal, fallback: '读取目录失败' });
export const readTextPage = (m, r, { entry = '', startLine = 1, limit = 200 } = {}, signal) =>
  apiRequest('GET', `/api/modules/${enc(m)}/resources/${enc(r)}/text`, { query: { entry, startLine: String(startLine), limit: String(limit) }, signal, fallback: '读取文本失败' });
export const resolveRef = (m, ref, signal) =>
  apiRequest('GET', `/api/modules/${enc(m)}/resolve-ref`, { query: { ref: String(ref) }, signal, fallback: '解析引用失败' });
export const pdfResourceUrl = (m, r, entry = '', page = 1) =>
  `/api/modules/${enc(m)}/resources/${enc(r)}/pdf?${new URLSearchParams({ entry })}${page > 0 ? `#page=${page}` : ''}`;

// Notes & Excerpt Preview
export const listNotes = (m, signal) =>
  apiRequest('GET', `/api/modules/${enc(m)}/notes`, { signal, fallback: '读取笔记失败' });
export const createNote = (m, body) =>
  apiRequest('POST', `/api/modules/${enc(m)}/notes`, { body, fallback: '保存笔记失败' });
export const editNote = (m, n, body) =>
  apiRequest('PATCH', `/api/modules/${enc(m)}/notes/${enc(n)}`, { body, fallback: '更新笔记失败' });
export const deleteNote = (m, n, body) =>
  apiRequest('DELETE', `/api/modules/${enc(m)}/notes/${enc(n)}`, { body, fallback: '删除笔记失败' });
export const previewExcerpt = (m, body) =>
  apiRequest('POST', `/api/modules/${enc(m)}/excerpt-preview`, { body, fallback: '生成摘录预览失败' });

// Weekly Review, Source Jump & GAP Reminders
export const fetchGrowth = signal =>
  apiRequest('GET', '/api/growth', { signal, fallback: '读取成长记录失败' });
export const fetchModuleGaps = (m, signal) =>
  apiRequest('GET', `/api/modules/${enc(m)}/gaps`, { signal, fallback: '读取复验提醒失败' });
export const fetchWeeklyReview = (weekOf = null, signal) =>
  apiRequest('GET', '/api/weekly-review', { query: weekOf ? { weekOf } : null, signal, fallback: '读取本周回顾失败' });
export const fetchWeeklyNote = (m, weekOf, signal) =>
  apiRequest('GET', `/api/modules/${enc(m)}/weekly-note`, { query: { weekOf }, signal, fallback: '读取周复盘失败' });
export const saveWeeklyNote = (m, weekOf, body) =>
  apiRequest('PUT', `/api/modules/${enc(m)}/weekly-note`, { query: { weekOf }, body, fallback: '保存周复盘失败' });
export const fetchReviewSource = (m, key, id = null, signal) =>
  apiRequest('GET', `/api/modules/${enc(m)}/review-source`, { query: id ? { key, id } : { key }, signal, fallback: '读取出处片段失败' });
export const updateGapReminder = (m, g, body) =>
  apiRequest('PUT', `/api/modules/${enc(m)}/gaps/${enc(g)}`, { body, fallback: '更新复验提醒失败' });

// Export / Import Module Packages
export const previewExport = (m, body) =>
  apiRequest('POST', `/api/modules/${enc(m)}/export-preview`, { body, fallback: '预览导出失败' });
export const commitExport = (m, body) =>
  apiRequest('POST', `/api/modules/${enc(m)}/export`, { body, fallback: '导出模块包失败' });
export const previewImport = body =>
  apiRequest('POST', '/api/import-preview', { body, fallback: '预览导入失败' });
export const commitImport = body =>
  apiRequest('POST', '/api/import', { body, fallback: '导入模块包失败' });

// Simple line-level diff for Skill/Asset editors & 409 STALE comparison
export function computeLineDiff(beforeText, afterText) {
  const a = String(beforeText ?? '').replace(/\r\n?/g, '\n').split('\n');
  const b = String(afterText ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { out.push({ kind: 'same', text: a[i++] }); j++; continue; }
    const nextInB = i < a.length ? b.indexOf(a[i], j) : -1;
    const nextInA = j < b.length ? a.indexOf(b[j], i) : -1;
    if (nextInB !== -1 && (nextInA === -1 || nextInB - j <= nextInA - i)) {
      while (j < nextInB) out.push({ kind: 'add', text: b[j++] });
    } else if (nextInA !== -1) {
      while (i < nextInA) out.push({ kind: 'del', text: a[i++] });
    } else {
      if (i < a.length) out.push({ kind: 'del', text: a[i++] });
      if (j < b.length) out.push({ kind: 'add', text: b[j++] });
    }
  }
  return out;
}
