import { lstat, readdir, realpath } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { snapshotFile, failure, versionOf } from './cas-store.js';
import { assetKey } from './asset-store.js';
import { stateSummary } from './modules.js';
import { noteBlocks } from './notes.js';
import { resourceKey } from './resources.js';

export const payloadKey = path => typeof path === 'string' && path.startsWith('module/') &&
  (assetKey(path.slice(7)) && path !== 'module/persona.md' || /^module\/(?:notes\.md|evidence\/[a-zA-Z0-9_-]+\.md)$/u.test(path));

export function redactText(text) {
  if (/-----BEGIN .*PRIVATE KEY|ORDO:PROFILE_V1|(?:api[_-]?key|authorization|password|access[_-]?token)\s*[=:]/iu.test(text)) return null;
  return text.split(/\r?\n/u).map(line => {
    if (/(?:[A-Za-z]:[\\/]|\\\\|file:\/\/|\/(?:home|Users|root)\/)/u.test(line)) {
      const prefix = /^(\s*(?:> |STATUS:\s*))/u.exec(line)?.[1] ?? '';
      return prefix + '[含本机路径的内容已隐去]';
    }
    return line.replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,})\b/gu, '[凭据已隐去]')
      .replace(/https?:\/\/[^\s]*(?:token|key|secret)=[^\s]*/giu, '[敏感链接已隐去]');
  }).join(text.includes('\r\n') ? '\r\n' : '\n');
}

export function validateFiles(files, manifestBytes = 0) {
  if (files.length > 200 || files.reduce((size, file) => size + file.bytes, manifestBytes) > 8 * 1024 * 1024) {
    throw failure(413, 'TOO_LARGE', '模块包最多 200 个文件、8 MiB。');
  }
  const seen = new Set();
  for (const file of files) {
    validatePayload(file);
    if (seen.has(file.path.toLowerCase())) throw failure(400, 'INVALID', '包文件大小写不唯一。');
    seen.add(file.path.toLowerCase());
  }
  if (!seen.has('module/state.md')) throw failure(400, 'INVALID', '模块包缺少 state.md。');
}

export function validatePayload(file) {
  if (!payloadKey(file.path) || !Number.isSafeInteger(file.bytes) || file.bytes < 0 || file.bytes > 512 * 1024 ||
      typeof file.content !== 'string' || Buffer.byteLength(file.content) !== file.bytes) {
    throw failure(400, 'INVALID', '包文件范围或大小无效。');
  }
  if (file.path === 'module/state.md') stateSummary(file.content);
  if (file.path === 'module/notes.md') noteBlocks(file.content);
  if (redactText(file.content) !== file.content) throw failure(400, 'INVALID', '模块包仍包含本机路径、私档标记或凭据。');
}

export async function packageDirectory(path, workspace) {
  const full = resolve(path), info = await lstat(full);
  if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(full)).toLowerCase() !== full.toLowerCase()) {
    throw failure(403, 'FORBIDDEN', '包目录必须是非链接的普通目录。');
  }
  const contains = (parent, child) => {
    const local = relative(resolve(parent), resolve(child));
    return !local || local !== '..' && !local.startsWith('..\\') && !local.startsWith('../') && !local.includes(':');
  };
  const protectedRoots = [workspace, fileURLToPath(new URL('../../', import.meta.url))];
  const inTmp = contains(resolve(tmpdir()), full);
  if (protectedRoots.some(root => contains(root, full) || contains(full, root)) ||
      /(?:^|[\\/])(?:\.ssh|\.codex|\.claude|resident)(?:[\\/]|$)/iu.test(full) ||
      (!inTmp && /AppData[\\/]Roaming[\\/]/iu.test(full))) {
    throw failure(403, 'FORBIDDEN', '包目录不能与应用、工作区或敏感位置重叠。');
  }
  return `${info.dev}:${info.ino}`;
}

function validateManifest(manifest) {
  const permitted = ['format', 'formatVersion', 'createdAt', 'module', 'files', 'resources', 'omitted'];
  if (!manifest || Object.keys(manifest).some(key => !permitted.includes(key)) ||
      manifest.format !== 'ordo-module' || manifest.formatVersion !== 1 ||
      !['study', 'reading', 'project'].includes(manifest.module?.recipe) || manifest.module?.id === 'evolution' ||
      typeof manifest.module?.id !== 'string' || !manifest.module.id || /[\\/\x00-\x1f]/u.test(manifest.module.id) ||
      typeof manifest.createdAt !== 'string' || Number.isNaN(Date.parse(manifest.createdAt)) ||
      typeof manifest.module?.name !== 'string' || !manifest.module.name.trim() ||
      Object.keys(manifest.module).some(key => !['id', 'name', 'recipe'].includes(key)) ||
      !Array.isArray(manifest.files) || !Array.isArray(manifest.resources) || !Array.isArray(manifest.omitted)) {
    throw failure(400, 'INVALID', '不支持此模块包格式或私域来源。');
  }
  if (redactText(JSON.stringify(manifest)) !== JSON.stringify(manifest)) throw failure(400, 'INVALID', '包清单包含敏感路径或凭据。');
  const resources = new Set();
  for (const resource of manifest.resources) {
    if (!resource || typeof resource.label !== 'string' || !resource.label.trim() ||
        !['file', 'directory'].includes(resource.kind) || Object.keys(resource).some(key => !['id', 'label', 'kind'].includes(key)) ||
        resources.has(resource.id) || redactText(resource.label) !== resource.label) {
      throw failure(400, 'INVALID', '待重绑资料清单无效。');
    }
    try { resourceKey(resource.id); } catch { throw failure(400, 'INVALID', '资料 ID 编码无效。'); }
    resources.add(resource.id);
  }
}

export async function readPackage(path) {
  const manifestFile = await snapshotFile(path, 'ordo-export.json');
  if (!manifestFile.content || manifestFile.bytes.length > 512 * 1024) throw failure(400, 'INVALID', '缺少有效清单。');
  let manifest;
  try { manifest = JSON.parse(manifestFile.content); } catch { throw failure(400, 'INVALID', '清单 JSON 无效。'); }
  validateManifest(manifest);
  const files = [], allowed = new Set(['ordo-export.json']);
  for (const entry of manifest.files) {
    if (!entry || !payloadKey(entry.path) || Object.keys(entry).some(key => !['path', 'bytes'].includes(key))) {
      throw failure(400, 'INVALID', '清单包含越权或非法项。');
    }
    const file = await snapshotFile(path, entry.path);
    if (file.bytes === null || file.bytes.length !== entry.bytes) throw failure(400, 'INVALID', '包文件字节数不符。');
    files.push({ ...entry, content: file.content });
    allowed.add(entry.path);
  }
  validateFiles(files, manifestFile.bytes.length);
  async function walk(root, prefix = '') {
    for (const child of await readdir(root, { withFileTypes: true })) {
      const key = prefix + child.name, info = await lstat(join(root, child.name));
      if (info.isSymbolicLink() || info.isFile() && info.nlink !== 1) throw failure(400, 'INVALID', '包不能包含链接。');
      if (child.isDirectory()) {
        if (![...allowed].some(file => file.startsWith(key + '/'))) throw failure(400, 'INVALID', '包包含意外目录。');
        await walk(join(root, child.name), key + '/');
      } else if (!child.isFile() || !allowed.has(key)) throw failure(400, 'INVALID', '包包含未声明文件。');
    }
  }
  await walk(path);
  return { manifest, files, version: versionOf(Buffer.from(JSON.stringify({ manifest, files }))) };
}
