import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseDocument, stringify } from 'yaml';
import { projectCheckpoint, shortTitle } from './checkpoint.js';
import { assetLock, snapshotFile, readScopedText, assertVersion, replaceFile, failure } from './cas-store.js';
import { readGoal } from './goal.js';

const engines = ['codex', 'claude', 'agy'];
const recipes = ['study', 'reading', 'project', 'private-life'];
const topics = ['身体', '心情', '学业', '生活'];
const nonempty = value => typeof value === 'string' && Boolean(value.trim());
const reservedName = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/iu;

// Every consumer uses the same union; an explicit false never removes another private marker.
export function isPrivateModule(module) {
  return !module || module.invalid === true || module.private === true ||
    module.recipe === 'private-life' || module.id === 'evolution' || Boolean(module.profile) ||
    module.engine === 'agy' || module.foreground?.provider === 'agy';
}

export const engineOf = module => Object.hasOwn(module, 'engine')
  ? module.engine : module.foreground?.provider ?? (isPrivateModule(module) ? null : 'codex');
export const recipeOf = module => module.recipe ??
  (isPrivateModule(module) ? 'private-life' : module.id === 'os' ? 'study' : 'project');
export const trustedEngineering = module => !module.recipe && ['os', 'ops'].includes(module.id);
export function permissionLabel(module) {
  const engine = engineOf(module);
  if (engine === null) return '纯本地记录与阅读（不连接模型）';
  if (engine === 'agy') return '私域授权读取（仅白名单资料与本轮输入）';
  if (engine === 'claude') return '受限只读对话（无工具，仅显式装配材料）';
  return trustedEngineering(module) ? '本机受信工程权限（与当前系统账户同权）'
    : '受限只读工作方式（仅显式装配材料）';
}

function yamlMapping(source, path) {
  const document = parseDocument(source, { uniqueKeys: true });
  if (document.errors.length || document.warnings.length) {
    throw failure(400, 'INVALID', `${path}：YAML 解析失败，不接受重复键或自定义标签。`);
  }
  const mapping = document.toJS();
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) {
    throw failure(400, 'INVALID', `${path}：须为单个 YAML 映射。`);
  }
  return mapping;
}

export function readManifest(source, path = 'module.yaml', id) {
  const manifest = yamlMapping(source, path);
  const { name, aliases = [], resources = {}, foreground, profile } = manifest;
  const invalid = message => { throw failure(400, 'INVALID', `${path}：${message}`); };
  if (!nonempty(name) || !Array.isArray(aliases) || !aliases.every(nonempty)) {
    invalid('name 须为非空字符串，aliases 须为字符串列表。');
  }
  if (!resources || typeof resources !== 'object' || Array.isArray(resources) ||
      !Object.entries(resources).every(([key, value]) => nonempty(key) && nonempty(value))) {
    invalid('resources 须为名称到路径的映射。');
  }
  if (foreground !== undefined && (!foreground || typeof foreground !== 'object' ||
      !nonempty(foreground.model) || /\s/u.test(foreground.model) ||
      foreground.effort !== undefined && (!nonempty(foreground.effort) || /\s/u.test(foreground.effort)) ||
      foreground.provider !== undefined && !engines.includes(foreground.provider) ||
      Object.keys(foreground).some(key => !['provider', 'model', 'effort'].includes(key)))) {
    invalid('foreground 须指定有效 model、可选 effort 与 provider。');
  }
  if (profile !== undefined && (!nonempty(profile) || !isAbsolute(profile) || !/\.md$/iu.test(profile))) {
    invalid('profile 须为单个 Markdown 文件的绝对路径。');
  }
  for (const key of ['private', 'evolvePaused']) {
    if (manifest[key] !== undefined && typeof manifest[key] !== 'boolean') invalid(`${key} 须为布尔值。`);
  }
  if (manifest.recipe !== undefined && !recipes.includes(manifest.recipe)) invalid('配方无效。');
  if (manifest.engine !== undefined && manifest.engine !== null && !engines.includes(manifest.engine)) invalid('引擎无效。');
  if (Object.hasOwn(manifest, 'engine') && foreground?.provider !== undefined && manifest.engine !== foreground.provider) {
    invalid('engine 与旧 foreground.provider 冲突。');
  }
  const module = { ...manifest, id };
  const engine = engineOf(module);
  if (engine !== null && !(isPrivateModule(module) ? ['agy'] : ['codex', 'claude']).includes(engine)) {
    invalid('私域与引擎不匹配。');
  }
  if (engine === 'agy' && !foreground?.model) invalid('agy 必须显式选择模型。');
  const archived = manifest.archivedAt;
  if (archived !== undefined && archived !== null &&
      (typeof archived !== 'string' || !/^\d{4}-\d\d-\d\dT/u.test(archived) || Number.isNaN(Date.parse(archived)))) {
    invalid('归档时间无效。');
  }
  const grant = manifest.privateGrant;
  if (grant !== undefined && (!grant || typeof grant.allowImages !== 'boolean' ||
      !Array.isArray(grant.profileTopics) || grant.profileTopics.some(topic => !topics.includes(topic)) ||
      new Set(grant.profileTopics).size !== grant.profileTopics.length)) invalid('私域资料白名单无效。');
  const disabled = manifest.disabledSkillFiles;
  if (disabled !== undefined && (!Array.isArray(disabled) || disabled.some(key =>
    typeof key !== 'string' || !/^skills\/[a-zA-Z0-9_-]+(?:\.md|\/SKILL\.md)$/u.test(key)))) {
    invalid('方法启用策略无效。');
  }
  const metadata = manifest.resourceMeta;
  if (metadata !== undefined && (!metadata || Array.isArray(metadata) || typeof metadata !== 'object' ||
      Object.values(metadata).some(resource => !resource || !nonempty(resource.label) || !['file', 'directory'].includes(resource.kind)))) {
    invalid('资料显示信息无效。');
  }
  return { ...manifest, name, aliases, resources };
}

export function stateSummary(state, path = 'state.md') {
  const lines = state.replace(/\r?\n$/u, '').split(/\r?\n/u);
  const status = lines[0].replace(/^\uFEFF/u, '');
  if (!/^STATUS:[ \t]*\S/u.test(status) || lines.length > 30) {
    throw failure(400, 'INVALID', `${path}：首行须为非空的 STATUS: 摘要，全文最多 30 行。`);
  }
  return status;
}

export async function readState(directory) {
  const file = await readScopedText(directory, 'state.md');
  if (file.content === null) throw failure(404, 'NOT_FOUND', '模块缺少 state.md。');
  return { state: file.content, status: stateSummary(file.content, file.path) };
}

export async function readModule(directory) {
  const file = await readScopedText(directory, 'module.yaml');
  if (file.content === null) return;
  const id = basename(directory);
  const manifest = readManifest(file.content, file.path, id);
  const { state } = await readState(directory);
  const module = { ...manifest, id, directory };
  module.status = isPrivateModule(module) ? 'STATUS: 进入后继续本次交流。'
    : 'STATUS: ' + projectCheckpoint(state, module.name).title;
  return module;
}

export async function scanModules(workspace, { includeArchived = false } = {}) {
  const root = join(workspace, 'modules');
  const entries = await readdir(root, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const modules = [], problems = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
    try {
      const module = await readModule(join(root, entry.name));
      if (module && (includeArchived || !module.archivedAt)) modules.push(module);
    } catch {
      problems.push({ label: entry.name, error: '模块配置不可读或损坏，已隔离。' });
    }
  }
  Object.defineProperty(modules, 'problems', { value: problems });
  return modules;
}

export async function findModule(workspace, id) {
  const module = (await scanModules(workspace, { includeArchived: true })).find(item => item.id === id);
  if (!module) throw failure(404, 'NOT_FOUND', '模块不存在。');
  return module;
}

export async function moduleDetail(module) {
  const file = await snapshotFile(module.directory, 'module.yaml');
  const privateModule = isPrivateModule(module);
  const checkpoint = privateModule ? null : projectCheckpoint(
    (await readState(module.directory)).state, module.name, await readGoal(module.directory));
  const legacyGrant = module.foreground?.provider === 'agy'
    ? { allowImages: true, profileTopics: [...topics] } : null;
  return {
    id: module.id, name: module.name, status: checkpoint?.title ?? '', locked: privateModule, live: false,
    recipe: recipeOf(module), engine: engineOf(module), evolvePaused: module.evolvePaused ?? false,
    permissionLabel: permissionLabel(module),
    version: file.version, private: privateModule, archivedAt: module.archivedAt ?? null,
    model: module.foreground?.model ?? null, effort: module.foreground?.effort ?? null,
    privateGrant: module.privateGrant ?? legacyGrant, profileBound: Boolean(module.profile), checkpoint,
  };
}

export async function createModule(workspace, { id, name, recipe, goalText }) {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,47}$/u.test(id) || reservedName.test(id) ||
      !nonempty(name) || name.length > 80 || !recipes.includes(recipe) || id === 'evolution' && recipe !== 'private-life') {
    throw failure(400, 'INVALID', '模块 ID、名称或配方无效。');
  }
  const root = join(workspace, 'modules');
  await mkdir(root, { recursive: true });
  return assetLock(root, async () => {
    if ((await readdir(root)).some(existing => existing.toLowerCase() === id.toLowerCase())) {
      throw failure(409, 'CONFLICT', '此 ID 已存在。');
    }
    const staging = join(root, '.create-' + randomUUID());
    await mkdir(staging);
    try {
      const manifest = {
        name: name.trim(), recipe, private: recipe === 'private-life',
        engine: recipe === 'private-life' ? null : 'codex', evolvePaused: false, archivedAt: null,
      };
      readManifest(stringify(manifest), 'module.yaml', id);
      await writeFile(join(staging, 'module.yaml'), stringify(manifest));
      await writeFile(join(staging, 'state.md'), 'STATUS: ' + shortTitle(name) + '\n');
      if (goalText !== undefined) await writeFile(join(staging, 'goal.md'), goalText.replace(/\r?\n$/u, '') + '\n');
      await rename(staging, join(root, id));
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
    return moduleDetail(await readModule(join(root, id)));
  });
}

export async function changeModule(module, expectedVersion, edit, { allowArchived = false, guard = () => {} } = {}) {
  return assetLock(module.directory, async () => {
    const before = await snapshotFile(module.directory, 'module.yaml');
    assertVersion(before.version, expectedVersion);
    const current = await readModule(module.directory);
    if (current.archivedAt && !allowArchived) throw failure(409, 'CONFLICT', '归档模块为只读。');
    await guard(current);
    const next = await edit(yamlMapping(before.content, 'module.yaml'), current);
    readManifest(stringify(next), 'module.yaml', module.id);
    if (isPrivateModule(current) && !isPrivateModule({ ...next, id: module.id })) {
      throw failure(403, 'FORBIDDEN', '不能将私域降级为公域。');
    }
    await replaceFile(module.directory, 'module.yaml', before, stringify(next));
    return moduleDetail(await readModule(module.directory));
  });
}
