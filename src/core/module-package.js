import { mkdir, readdir, writeFile, rename, rm, lstat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { stringify } from 'yaml';
import { isPrivateModule, recipeOf, readModule, moduleDetail } from './modules.js';
import { snapshotFile, assertVersion, assetLock, failure } from './cas-store.js';
import { listAssets } from './asset-store.js';
import { listResources, resourceId, resourceKey } from './resources.js';
import { readPackage, validateFiles, validatePayload, packageDirectory, redactText } from './package-validation.js';

async function sourceKeys(workspace, module) {
  const keys = (await listAssets(workspace, { scope: 'module', moduleId: module.id })).items.map(asset => asset.key);
  keys.push('notes.md');
  const evidence = await readdir(join(module.directory, 'evidence')).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const name of evidence) if (/^[a-zA-Z0-9_-]+\.md$/u.test(name)) keys.push('evidence/' + name);
  return [...new Set(keys)].sort();
}

export async function prepareExport(workspace, module, destination, expectedVersion) {
  if (isPrivateModule(module)) throw failure(403, 'FORBIDDEN', '私域不能导出。');
  assertVersion((await snapshotFile(module.directory, 'module.yaml')).version, expectedVersion);
  const identity = await packageDirectory(destination, workspace);
  const keys = await sourceKeys(workspace, module);
  const originals = (await listResources(module)).items;
  const resources = originals.map(resource => ({ id: resourceId(randomUUID()), label: redactText(resource.label) ?? '资料', kind: resource.kind }));
  const files = [], snapshots = [], omitted = ['全局资产、私域、原始对话、凭据与外部资料字节'];
  for (const key of keys) {
    const file = await snapshotFile(module.directory, key);
    snapshots.push({ key, version: file.version });
    if (file.content === null) continue;
    let content = redactText(file.content);
    if (content === null) { omitted.push(key + '（含敏感配置）'); continue; }
    for (const [index, original] of originals.entries()) content = content.replaceAll(original.id, resources[index].id);
    const preview = { path: 'module/' + key, content, bytes: Buffer.byteLength(content) };
    try { validatePayload(preview); }
    catch (error) { if (key === 'state.md') throw error; omitted.push(key + '（无法安全保留格式）'); continue; }
    files.push(preview);
  }
  const manifest = {
    format: 'ordo-module', formatVersion: 1, createdAt: new Date().toISOString(),
    module: { id: module.id, name: redactText(module.name) ?? '模块', recipe: recipeOf(module) },
    files: files.map(({ path, bytes }) => ({ path, bytes })), resources, omitted,
  };
  validateFiles(files, Buffer.byteLength(JSON.stringify(manifest, null, 2) + '\n'));
  const folderName = `ordo-${module.id}-${new Date().toISOString().replace(/[-:.]/gu, '')}-${randomUUID().slice(0, 8)}`;
  return { destination, identity, expectedVersion, keys, snapshots,
    public: { manifest, files, folderName, warnings: ['请核对全部最终内容中的未知私人信息。'] } };
}

async function publishDirectory(staging, target) {
  const existing = await lstat(target).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (existing) throw failure(409, 'CONFLICT', '目标目录已经存在，未覆盖。');
  await rename(staging, target);
}

async function writeFiles(staging, files) {
  for (const file of files) {
    const path = join(staging, file.path);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, file.content, { flag: 'wx' });
  }
}

export async function commitExport(workspace, module, plan, guard) {
  return assetLock(module.directory, async () => {
    await guard(module);
    if (isPrivateModule(await readModule(module.directory))) throw failure(403, 'FORBIDDEN', '私域不能导出。');
    assertVersion((await snapshotFile(module.directory, 'module.yaml')).version, plan.expectedVersion);
    if (JSON.stringify(await sourceKeys(workspace, module)) !== JSON.stringify(plan.keys)) throw failure(409, 'STALE', '源文件清单已变。');
    for (const file of plan.snapshots) assertVersion((await snapshotFile(module.directory, file.key)).version, file.version);
    if (await packageDirectory(plan.destination, workspace) !== plan.identity) throw failure(409, 'STALE', '目标目录身份已变。');
    const staging = join(plan.destination, '.export-' + randomUUID());
    const { files, manifest, folderName } = plan.public;
    await mkdir(staging);
    try {
      await writeFiles(staging, files);
      await writeFile(join(staging, 'ordo-export.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
      await publishDirectory(staging, join(plan.destination, folderName));
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
    return { folderName, filesWritten: files.length + 1 };
  });
}

export async function prepareImport(workspace, directory, newId, name) {
  if (typeof newId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,47}$/u.test(newId) ||
      /^(evolution|con|prn|aux|nul|com\d|lpt\d)$/iu.test(newId) || typeof name !== 'string' || !name.trim() || name.length > 80) {
    throw failure(400, 'INVALID', '新模块 ID 或名称无效；私域不能导入。');
  }
  const identity = await packageDirectory(directory, workspace);
  const data = await readPackage(directory);
  return { directory, identity, version: data.version, public: { newId, name, manifest: data.manifest, files: data.files,
    warnings: ['引擎关闭、自动复盘暂停，导入方法逐项启用，外部资料需重新绑定。'] } };
}

export async function commitImport(workspace, plan, guard) {
  const root = join(workspace, 'modules');
  await mkdir(root, { recursive: true });
  return assetLock(root, async () => {
    await guard();
    let identity, current;
    try {
      identity = await packageDirectory(plan.directory, workspace);
      current = await readPackage(plan.directory);
    } catch (error) {
      if (!error.status && !['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
      throw failure(409, 'STALE', '模块包已变化，请重新选择并预览。');
    }
    if (identity !== plan.identity || current.version !== plan.version) {
      throw failure(409, 'STALE', '模块包已变化。');
    }
    const { newId, name, files, manifest } = plan.public;
    if ((await readdir(root)).some(id => id.toLowerCase() === newId.toLowerCase())) throw failure(409, 'CONFLICT', 'ID 已存在。');
    const staging = join(root, '.import-' + randomUUID());
    await mkdir(staging);
    try {
      await writeFiles(staging, files.map(file => ({ ...file, path: file.path.slice(7) })));
      const resourceMeta = Object.fromEntries(manifest.resources.map(resource => [resourceKey(resource.id), { label: resource.label, kind: resource.kind }]));
      const configuration = { name, recipe: manifest.module.recipe, private: false, engine: null, evolvePaused: true, resourceMeta,
        disabledSkillFiles: files.filter(file => file.path.startsWith('module/skills/')).map(file => file.path.slice(7)) };
      await writeFile(join(staging, 'module.yaml'), stringify(configuration));
      await readModule(staging);
      await publishDirectory(staging, join(root, newId));
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
    return moduleDetail(await readModule(join(root, newId)));
  });
}
