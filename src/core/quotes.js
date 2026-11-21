import { appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const controls = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;
const globalPath = (workspace) => join(workspace, 'global', 'quotes.md');
const modulePath = (module) => join(module.directory, 'quotes.md');

export function parseQuote(line) {
  line = line.replace(/\t+/gu, ' ');
  if (controls.test(line)) return;
  const bar = line.indexOf('|');
  const text = (bar === -1 ? line : line.slice(0, bar)).trim();
  if (!text) return;
  const attribution = bar === -1 ? '' : line.slice(bar + 1).trim();
  const key = text.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu, '');
  if (key) return { text, attribution, key };
}

export function parseQuotes(source) {
  const quotes = new Map();
  for (const line of source.replace(/^\uFEFF/u, '').split(/\r\n?|\n/u)) {
    const item = /^-[ \t]+(.+)$/u.exec(line.trim());
    const quote = item && parseQuote(item[1]);
    if (quote && !quotes.has(quote.key)) quotes.set(quote.key, quote);
  }
  return [...quotes.values()];
}

async function readOptional(path) {
  try { return await readFile(path, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return ''; }
}

export async function readQuotePools(workspace, module) {
  const [global, local] = await Promise.all([readOptional(globalPath(workspace)),
    module && readOptional(modulePath(module))]);
  return { global: parseQuotes(global), local: parseQuotes(local ?? '') };
}

export async function addQuote(workspace, module, { global, quote }) {
  const path = global ? globalPath(workspace) : modulePath(module);
  const [shared, local] = await Promise.all([readOptional(globalPath(workspace)),
    module && readOptional(modulePath(module))]);
  const pools = { global: parseQuotes(shared), local: parseQuotes(local ?? '') };
  if ([...pools.global, ...pools.local].some(({ key }) => key === quote.key)) {
    throw new Error('已有相同语录，未写入。');
  }
  const existing = global ? shared : local;
  const eol = existing?.includes('\r\n') ? '\r\n' : '\n';
  const newline = existing && !/[\r\n]$/u.test(existing) ? eol : '';
  await appendFile(path, `${newline}- ${quote.text}${quote.attribution ? ' | ' + quote.attribution : ''}${eol}`, 'utf8');
  pools[global ? 'global' : 'local'].push(quote);
  return pools;
}
