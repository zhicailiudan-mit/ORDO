import { randomUUID } from 'node:crypto';
import { lstat, open, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const indexPath = (workspace) => join(workspace, 'global', 'incidents.json');

export async function readIndex(workspace) {
  const path = indexPath(workspace);
  const global = join(workspace, 'global');
  if (!(await lstat(global)).isDirectory() || !(await lstat(path)).isFile()) {
    throw new Error('卫生索引必须是 global/ 下的普通 incidents.json 文件。');
  }
  let contents;
  let entries;
  try {
    contents = utf8.decode(await readFile(path));
    entries = JSON.parse(contents.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`读取 incidents.json 失败：${error.message}`, { cause: error });
  }
  if (!Array.isArray(entries)) throw new Error('incidents.json 必须是数组。');
  const incidents = entries.map((entry, i) => {
    const id = `LEGACY-${i + 1}`;
    if (typeof entry === 'string') return { id, description: entry };
    if (entry && typeof entry.description === 'string' && !Object.hasOwn(entry, 'id')) return { ...entry, id };
    return entry;
  }).map((entry) => entry && { source: 'manual', status: 'open', ...entry });
  const valid = incidents.every((entry) => entry && typeof entry.id === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(entry.id) &&
    typeof entry.description === 'string' && entry.description.trim() &&
    ['auto', 'manual'].includes(entry.source) && ['open', 'dismissed'].includes(entry.status) &&
    (entry.status !== 'dismissed' || typeof entry.dismissal?.reason === 'string' && entry.dismissal.reason.trim()));
  if (!valid || new Set(incidents.map(({ id }) => id.toUpperCase())).size !== incidents.length) {
    throw new Error('incidents.json 有无效或重复的 Incident，未修改索引。');
  }
  return { contents, incidents };
}

export async function readIncidents(workspace) {
  return (await readIndex(workspace)).incidents;
}

export const openIncidents = (incidents) => incidents.filter(({ status }) => status !== 'dismissed');
export const serializeIncidents = (incidents) => JSON.stringify(incidents, null, 2) + '\n';

function newRecord(incidents, description, source) {
  let id;
  do {
    id = 'INC-' + randomUUID().slice(0, 8).toUpperCase();
  } while (incidents.some((incident) => incident.id.toUpperCase() === id));
  return { id, description, source, status: 'open' };
}

export function planAutoIncidents(previous, descriptions, origin) {
  const normalize = (value) => value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
  const seen = new Set(previous.map(({ description }) => normalize(description)));
  const incidents = [...previous];
  const added = [];
  for (const description of descriptions) {
    const key = normalize(description);
    if (seen.has(key)) continue;
    seen.add(key);
    const incident = { ...newRecord(incidents, description, 'auto'), origin };
    incidents.push(incident);
    added.push(incident);
  }
  return { incidents, added };
}

export async function recordAutoIncidents(workspace, descriptions) {
  const baseline = await readIndex(workspace);
  const proposed = planAutoIncidents(baseline.incidents, descriptions, 'live');
  if (proposed.added.length) await writeIndex(workspace, baseline.contents, proposed.incidents);
  return proposed;
}

async function verifyReceipt(workspace, name) {
  if (!name || /[\\/:*?"<>|\x00-\x1f]/u.test(name) || /[. ]$/.test(name)) {
    throw new Error('请提供 ops/evidence/ 下的回执文件名，不要传入目录或外部路径。');
  }
  const ops = join(workspace, 'modules', 'ops');
  const evidence = join(ops, 'evidence');
  const path = join(evidence, name);
  try {
    if (!(await lstat(ops)).isDirectory() || !(await lstat(evidence)).isDirectory() ||
        !(await lstat(path)).isFile() || !utf8.decode(await readFile(path)).trim()) {
      throw new Error('回执须是 ops/evidence/ 内非空的 UTF-8 普通文件。');
    }
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`未找到回执 ops/evidence/${name}，未结案。`);
    throw error;
  }
}

async function writeIndex(workspace, before, incidents) {
  const path = indexPath(workspace);
  const stage = path + `.${randomUUID()}.tmp`;
  const file = await open(stage, 'wx');
  try {
    try {
      await file.writeFile(serializeIncidents(incidents));
    } finally {
      await file.close();
    }
    if ((await readIndex(workspace)).contents !== before) {
      throw new Error('卫生索引已被其他操作修改，请重新 /list 后再试。');
    }
    await rename(stage, path);
  } catch (error) {
    try {
      await unlink(stage);
    } catch (cleanup) {
      if (cleanup.code !== 'ENOENT') {
        throw new Error(`${error.message}；未能清理临时文件 ${stage}：${cleanup.message}`, { cause: error });
      }
    }
    throw error;
  }
}

export async function changeIncidents(workspace, action) {
  const { contents, incidents } = await readIndex(workspace);
  if (action.kind === 'list') return { incidents };
  if (action.kind === 'add') {
    const record = newRecord(incidents, action.description, 'manual');
    const updated = [...incidents, record];
    await writeIndex(workspace, contents, updated);
    return { incidents: updated, message: `已记债 ${record.id}：${action.description}` };
  }
  const match = openIncidents(incidents).find((incident) => incident.id.toUpperCase() === action.id.toUpperCase());
  if (!match) throw new Error(`未找到未结案的 ${action.id}。`);
  if (action.kind === 'dismiss') {
    const reason = action.reason?.trim();
    if (!reason) throw new Error('驳回需要非空理由。');
    const dismissed = { ...match, status: 'dismissed', dismissal: { reason, at: new Date().toISOString() } };
    const updated = incidents.map((entry) => entry === match ? dismissed : entry);
    await writeIndex(workspace, contents, updated);
    return { incidents: updated, message: `已驳回 ${match.id}（原记录保留）：${reason}` };
  }
  await verifyReceipt(workspace, action.receipt);
  const updated = incidents.filter((incident) => incident !== match);
  await writeIndex(workspace, contents, updated);
  return { incidents: updated, message: `已结案 ${match.id} · 回执：ops/evidence/${action.receipt}` };
}
