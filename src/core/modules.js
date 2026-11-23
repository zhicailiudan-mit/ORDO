import { readFile, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { parse } from 'yaml';

export function stateSummary(state, path = 'state.md') {
  const lines = state.replace(/\r?\n$/, '').split(/\r?\n/);
  const status = lines[0].replace(/^\uFEFF/, '');
  if (!/^STATUS:[ \t]*\S/.test(status) || lines.length > 30) {
    throw new Error(`${path}：首行须为非空的 STATUS: 摘要，全文最多 30 行。`);
  }
  return status;
}

export async function readState(directory) {
  const path = join(directory, 'state.md');
  const state = await readFile(path, 'utf8');
  return { state, status: stateSummary(state, path) };
}

function readManifest(source, path) {
  let manifest;
  try {
    manifest = parse(source);
  } catch (error) {
    throw new Error(`${path}：YAML 解析失败：${error.message}`);
  }
  const nonempty = (value) => typeof value === 'string' && value.trim() !== '';
  const { name, aliases = [], resources = {}, foreground } = manifest ?? {};
  if (!nonempty(name) || !Array.isArray(aliases) || !aliases.every(nonempty)) {
    throw new Error(`${path}：name 须为非空字符串，aliases 须为字符串列表。`);
  }
  if (!resources || typeof resources !== 'object' || Array.isArray(resources) ||
      !Object.entries(resources).every(([key, value]) => nonempty(key) && nonempty(value))) {
    throw new Error(`${path}：resources 须为名称到路径的映射。`);
  }
  if (foreground !== undefined && (!foreground || typeof foreground !== 'object' ||
      !nonempty(foreground.model) || /\s/u.test(foreground.model) ||
      (foreground.effort !== undefined && (!nonempty(foreground.effort) || /\s/u.test(foreground.effort))) ||
      Object.keys(foreground).some(key => !['model', 'effort'].includes(key)))) {
    throw new Error(`${path}：foreground 仅接受模型标识 model 与可选强度 effort，标识不能含空白。`);
  }
  return { name, aliases, resources, ...(foreground && { foreground }) };
}

export async function readModule(directory) {
  const path = join(directory, 'module.yaml');
  let source;
  try { source = await readFile(path, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  const manifest = readManifest(source, path);
  const { status } = await readState(directory);
  return { id: basename(directory), directory, ...manifest, status };
}

export async function scanModules(workspace) {
  const root = join(workspace, 'modules');
  const entries = await readdir(root, { withFileTypes: true });
  const modules = [];
  for (const entry of entries.filter((entry) => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const module = await readModule(join(root, entry.name));
    if (module) modules.push(module);
  }
  return modules;
}
