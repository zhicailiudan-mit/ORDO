import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { findModule, readModule } from './modules.js';
import { snapshotFile, casEdit, failure } from './cas-store.js';
import { projectCheckpoint, writeCheckpoint } from './checkpoint.js';
import { readGoal } from './goal.js';
import { parsePersona, savePersona } from './persona.js';
import { skillVersion, parseSkillFrontmatter } from './skills.js';

// Inventory may read an existing safe Unicode Skill; creating/editing names uses the narrower ASCII convention.
export const assetKey = key => /^(?:state\.md|goal\.md|memory\.md|persona\.md|memory\/[a-z0-9][a-z0-9-]{0,47}\.md|skills\/[a-zA-Z0-9_-]+(?:\.md|\/SKILL\.md))$/u.test(key);
const readableKey = key => assetKey(key) || /^skills\/[^./\\:\x00-\x1f][^/\\:\x00-\x1f]{0,126}(?:\.md|\/SKILL\.md)$/u.test(key);

async function location(workspace, query) {
  if (!readableKey(query.key)) throw failure(400, 'INVALID', '不是受管资产键。');
  if (query.scope === 'global' && query.moduleId === undefined && /^(?:persona\.md|memory\.md|skills\/)/u.test(query.key)) {
    return { root: join(workspace, 'global'), module: null };
  }
  if (query.scope === 'module' && query.moduleId && query.key !== 'persona.md') {
    const module = await findModule(workspace, query.moduleId);
    return { root: module.directory, module };
  }
  throw failure(400, 'INVALID', '资产范围无效。');
}

export async function readAsset(workspace, query) {
  const { root, module } = await location(workspace, query);
  const file = await snapshotFile(root, query.key);
  if (file.bytes?.length > 512 * 1024) throw failure(413, 'TOO_LARGE', '资产最多 512 KiB，请从外部整理。');
  const isSkill = query.key.startsWith('skills/');
  const stem = query.key.slice(7).replace(/\/SKILL\.md$|\.md$/u, '');
  const skillId = isSkill ? (parseSkillFrontmatter(file.content ?? '').name || stem).trim().toLowerCase() : null;
  return {
    key: query.key, scope: query.scope, moduleId: module?.id ?? null, label: query.key,
    exists: file.bytes !== null, editable: !module?.archivedAt && assetKey(query.key), version: file.version,
    skillId, skillVersion: isSkill && file.content !== null ? skillVersion(file.content) : null,
    enabled: isSkill ? !(module?.disabledSkillFiles ?? []).includes(query.key) : null, content: file.content,
    projection: query.key === 'state.md' && file.content !== null ? projectCheckpoint(file.content, module.name, await readGoal(root)) : null,
    persona: query.scope === 'global' && query.key === 'persona.md' ? parsePersona(file.content ?? '') : null,
  };
}

function protectedGaps(source) {
  const blocks = source.match(/<!--\s*ORDO:EXAM_GAP\b[\s\S]*?<!--\s*\/ORDO:EXAM_GAP\s*-->/gu) ?? [];
  const starts = source.match(/<!--\s*ORDO:EXAM_GAP\b/gu) ?? [];
  const ends = source.match(/<!--\s*\/ORDO:EXAM_GAP\s*-->/gu) ?? [];
  if (blocks.length !== starts.length || blocks.length !== ends.length) throw failure(400, 'INVALID', '考核保护区语法不完整，未覆盖正本。');
  return blocks;
}

function editableText(source, input) {
  const before = protectedGaps(source), requested = protectedGaps(input);
  const normalize = text => text.replaceAll('\r\n', '\n');
  if (JSON.stringify(before.map(normalize)) !== JSON.stringify(requested.map(normalize))) {
    throw failure(403, 'FORBIDDEN', '不能伪造、修改或擦除已确认考核保护区。');
  }
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  let result = input.replace(/\r?\n/gu, eol).replace(/(?:\r?\n)*$/u, '') + eol;
  const normalizedBlocks = protectedGaps(result);
  for (let index = 0; index < before.length; index++) result = result.replace(normalizedBlocks[index], before[index]);
  return result;
}

export async function writeAsset(workspace, query, input, guard = () => {}) {
  const { root, module } = await location(workspace, query);
  if (!assetKey(query.key)) throw failure(403, 'FORBIDDEN', '此存量资产可读但不可由受管编辑器覆盖。');
  await casEdit(root, query.key, input.expectedVersion, async source => {
    await guard();
    if (module && (await readModule(module.directory)).archivedAt) throw failure(409, 'CONFLICT', '归档模块不可编辑。');
    if (query.key === 'state.md') {
      if (input.mode !== 'state') throw failure(400, 'INVALID', '断点须结构化保存。');
      return writeCheckpoint(source, input);
    }
    if (query.scope === 'global' && query.key === 'persona.md') {
      if (input.mode !== 'persona') throw failure(400, 'INVALID', '画像须按条保存。');
      return savePersona(source, input.entries, workspace);
    }
    if (input.mode !== 'text' || typeof input.content !== 'string') throw failure(400, 'INVALID', '文本保存格式无效。');
    const content = editableText(source, input.content);
    const effectiveLines = content.replace(/<!--[\s\S]*?-->/gu, '').split(/\r?\n/u).filter(line => line.trim()).length;
    if (query.scope === 'global' && query.key === 'memory.md' && effectiveLines > 35) throw failure(400, 'INVALID', '全局公理最多 35 个有效非空行。');
    return content;
  }, { global: query.scope === 'global' });
  return readAsset(workspace, query);
}

export async function listAssets(workspace, query) {
  const keys = query.scope === 'global' ? ['persona.md', 'memory.md'] : ['state.md', 'goal.md', 'memory.md'];
  const { root } = await location(workspace, { ...query, key: keys[0] });
  for (const directory of query.scope === 'global' ? ['skills'] : ['memory', 'skills']) {
    const entries = await readdir(join(root, directory), { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const key = directory + '/' + entry.name;
      if (entry.isFile() && readableKey(key)) keys.push(key);
      else if (directory === 'skills' && entry.isDirectory() && readableKey(key + '/SKILL.md')) keys.push(key + '/SKILL.md');
    }
  }
  const items = [];
  for (const key of keys) {
    const { content, projection, persona, ...item } = await readAsset(workspace, { ...query, key });
    items.push(item);
  }
  return { items };
}
