import { join } from 'node:path';
import { blocks, metadata, quoted, unquoted } from './managed-blocks.js';
import { readScopedText, failure } from './cas-store.js';
import { isPrivateModule, engineOf, scanModules } from './modules.js';

export const localDay = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const validDay = value => value === null || typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(value) &&
  !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

function validateEntry(entry) {
  if (typeof entry.id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/u.test(entry.id) || !['cognition', 'focus', 'role'].includes(entry.kind) ||
      typeof entry.text !== 'string' || !entry.text.trim() || entry.text.length > 600 ||
      !Array.isArray(entry.moduleIds) || entry.moduleIds.some(id => typeof id !== 'string' || !id || id === '*') ||
      new Set(entry.moduleIds).size !== entry.moduleIds.length || !Array.isArray(entry.engines) ||
      entry.engines.some(engine => !['codex', 'claude'].includes(engine)) || new Set(entry.engines).size !== entry.engines.length ||
      !validDay(entry.validFrom) || !validDay(entry.validUntil) || entry.validFrom && entry.validUntil && entry.validFrom > entry.validUntil) {
    throw failure(400, 'INVALID', '画像条目的类型、适用范围或日期无效。');
  }
  return entry;
}

function personaBlocks(source) {
  return blocks(source, 'PERSONA', body => {
    const { meta, lines } = metadata(body);
    return validateEntry({ ...meta, text: unquoted(lines.join('\n')) });
  });
}

export const parsePersona = source => personaBlocks(source).map(block => block.item);

function renderEntry({ text, ...meta }, eol) {
  return ['<!-- ORDO:PERSONA:1 -->', 'meta: ' + JSON.stringify(meta), quoted(text), '<!-- /ORDO:PERSONA -->', '']
    .join('\n').replace(/\n/gu, eol);
}

export async function savePersona(source, entries, workspace) {
  const existing = personaBlocks(source);
  const allowed = new Set((await scanModules(workspace, { includeArchived: true })).filter(module => !isPrivateModule(module)).map(module => module.id));
  const next = new Map();
  const now = new Date().toISOString();
  for (const input of entries) {
    validateEntry(input);
    if (next.has(input.id) || input.moduleIds.some(id => !allowed.has(id))) {
      throw failure(400, 'INVALID', '画像 ID 重复或包含不存在、未授权的模块。');
    }
    const prior = existing.find(block => block.item.id === input.id)?.item;
    const unchanged = prior && Object.keys(input).every(key => JSON.stringify(prior[key]) === JSON.stringify(input[key]));
    next.set(input.id, { ...input, updatedAt: unchanged ? prior.updatedAt : now });
  }
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  let result = source;
  for (const block of existing.toReversed()) {
    const entry = next.get(block.item.id);
    const unchanged = entry && Object.keys(entry).every(key => JSON.stringify(entry[key]) === JSON.stringify(block.item[key]));
    if (!unchanged) result = result.slice(0, block.start) + (entry ? renderEntry(entry, eol) : '') + result.slice(block.end);
    next.delete(block.item.id);
  }
  for (const entry of next.values()) {
    result += (result && !result.endsWith('\n') ? eol : '') + renderEntry(entry, eol);
  }
  return result;
}

export async function personaContext(workspace, module, now = new Date()) {
  if (isPrivateModule(module)) return '';
  const file = await readScopedText(join(workspace, 'global'), 'persona.md');
  const day = localDay(now), engine = engineOf(module);
  return parsePersona(file.content ?? '').filter(entry => entry.moduleIds.includes(module.id) && entry.engines.includes(engine) &&
    (!entry.validFrom || entry.validFrom <= day) && (!entry.validUntil || day <= entry.validUntil))
    .map(entry => `[本人确认画像 ${entry.id} · ${entry.kind}]\n${entry.text}`).join('\n\n');
}
