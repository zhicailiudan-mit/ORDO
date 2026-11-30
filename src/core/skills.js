import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createHash } from 'node:crypto';
import { readScopedText, snapshotFile, casEdit } from './cas-store.js';

// Product defaults seed missing methods only. A user's installed method always wins.
export async function installDefaultSkills(workspace) {
  for (const id of ['goal-architect', 'first-principles', 'critical-audit', 'active-gate']) {
    const root = join(workspace, 'global'), key = `skills/${id}/SKILL.md`;
    const flat = await optional(() => lstat(join(root, 'skills', id + '.md')), null);
    if (flat) continue;
    if ((await snapshotFile(root, key)).bytes !== null) continue;
    const content = await readFile(new URL(`../methods/${id}/SKILL.md`, import.meta.url), 'utf8');
    await casEdit(root, key, null, () => content, { global: true }).catch(e => { if (e.code !== 'STALE') throw e; });
  }
}

// A revision identifies the actual method delivered, including after a manual edit.
export const skillVersion = (text) => createHash('sha256').update(text.replace(/^\uFEFF/u, '').trim()).digest('hex').slice(0, 20);

async function optional(read, fallback) {
  try {
    return await read();
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

export function parseSkillFrontmatter(text) {
  const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(text);
  if (!match) return {};
  const meta = {};
  for (const line of match[1].split(/\r?\n/u)) {
    const pair = /^([A-Za-z0-9_-]+)\s*:\s*(.+?)\s*$/u.exec(line);
    if (!pair) continue;
    const key = pair[1].toLowerCase();
    if (key === 'name' || key === 'description') {
      meta[key] = pair[2].replace(/^(['"])(.*)\1$/u, '$2').trim();
    }
  }
  return meta;
}

async function scanDirectory(root, scope) {
  const info = await optional(() => lstat(root), null);
  if (!info?.isDirectory()) return [];
  const entries = await readdir(root, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    let file, path, stem;
    if (entry.isFile() && /\.md$/iu.test(entry.name)) {
      file = entry.name;
      path = join(root, entry.name);
      stem = entry.name.replace(/\.md$/iu, '');
    } else if (entry.isDirectory()) {
      const candidate = join(root, entry.name, 'SKILL.md');
      const child = await optional(() => lstat(candidate), null);
      if (!child?.isFile()) continue;
      file = `${entry.name}/SKILL.md`;
      path = candidate;
      stem = entry.name;
    } else continue;
    const candidate=await lstat(path);
    if(!candidate.isFile()||candidate.nlink!==1)continue;
    const content = (await readScopedText(root,file)).content;
    const meta = parseSkillFrontmatter(content);
    const name = (meta.name || stem).trim();
    results.push({
      id: name.toLowerCase(),
      name,
      description: meta.description || '',
      scope,
      file,
      path,
      contextPath: scope === 'module' ? `skills/${file}` : `global/skills/${file}`,
    });
  }
  return results;
}

export async function scanSkills(workspace, moduleDirectory) {
  const [globalSkills, moduleSkills] = await Promise.all([
    scanDirectory(join(workspace, 'global', 'skills'), 'global'),
    moduleDirectory ? scanDirectory(join(moduleDirectory, 'skills'), 'module') : [],
  ]);
  const manifest=moduleDirectory ? await optional(()=>readFile(join(moduleDirectory,'module.yaml'),'utf8'),null) : null;
  const disabled=manifest ? parse(manifest)?.disabledSkillFiles??[] : [];
  const merged = new Map();
  for (const skill of globalSkills) merged.set(skill.id, skill);
  for (const skill of moduleSkills) if(!disabled.includes('skills/'+skill.file)) merged.set(skill.id, skill);
  return [...merged.values()].sort((a, b) => a.scope === b.scope
    ? a.name.localeCompare(b.name)
    : a.scope === 'module' ? -1 : 1);
}

export function formatSkillInventory(skills) {
  if (!skills.length) return '无';
  return skills.map((skill) => {
    const label = skill.scope === 'module'
      ? skill.contextPath
      : `[global] ${skill.name} (${skill.path})`;
    return `${label} · id=${skill.id}${skill.description ? ' — ' + skill.description : ''}`;
  }).join('\n');
}

export async function readSkillByName(workspace, moduleDirectory, name) {
  const target = name.trim().toLowerCase();
  const skills = await scanSkills(workspace, moduleDirectory);
  const found = skills.find((skill) => skill.id === target);
  if (!found) return null;
  const root=found.scope==='module'?moduleDirectory:join(workspace,'global');
  const content = (await readScopedText(root,'skills/'+found.file)).content;
  return { skill: found, content: content.replace(/^\uFEFF/u, '').trim() };
}

export async function skillStampTargets(workspace, moduleDirectory) {
  const roots = [join(workspace, 'global', 'skills'), ...(moduleDirectory ? [join(moduleDirectory, 'skills')] : [])];
  const targets = [...roots];
  for (const root of roots) {
    const info = await optional(() => lstat(root), null);
    if (!info?.isDirectory()) continue;
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (entry.isFile() && /\.md$/iu.test(entry.name)) targets.push(join(root, entry.name));
      else if (entry.isDirectory()) targets.push(join(root, entry.name), join(root, entry.name, 'SKILL.md'));
    }
  }
  return targets;
}
