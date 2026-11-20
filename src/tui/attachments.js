import { existsSync, statSync } from 'node:fs';
import { basename, extname, isAbsolute, resolve } from 'node:path';
import { clean, segments } from './layout.js';

function localFile(input) {
  if (!input || /[\x00-\x1f]/u.test(input) || /^\\\\/u.test(input)) return;
  // Require a complete local file, not a shell expression; never execute the pasted string.
  const path = isAbsolute(input) ? input : resolve(input);
  try { if (existsSync(path) && statSync(path).isFile()) return path; } catch { /* unchanged text */ }
}

function unquote(value) {
  const wrapped = /^(["'])([\s\S]*)\1$/u.exec(value);
  if (!wrapped) return value;
  return wrapped[1] === "'" ? wrapped[2].replace(/'"'"'|'\\''|''/gu, "'") : wrapped[2];
}

function pastedPaths(raw) {
  const text = raw.trim().replace(/^&[ \t]+/u, '');
  const direct = localFile(unquote(text)) ?? localFile(text);
  if (direct) return [direct];
  // Zed shell-quotes each individual path; accept a list only if every token is a file.
  const quote = /(?:"[^"]*"|'[^']*'|[^\s'"]+)(?=\s|$)/gyu;
  const paths = [];
  for (let i = 0; i < text.length;) {
    quote.lastIndex = i;
    const match = quote.exec(text);
    const path = match && localFile(unquote(match[0]));
    if (!path) return;
    paths.push(path);
    i = quote.lastIndex;
    while (/\s/u.test(text[i] ?? '')) i++;
  }
  if (paths.length) return paths;
}

const typeOf = (path) => /^\.(?:png|jpe?g|webp)$/iu.test(extname(path)) ? 'image' :
  /^\.(?:pdf|pptx?)$/iu.test(extname(path)) ? 'doc' : 'file';

function fileChip(path, next, clipboard = false) {
  const type = clipboard ? 'image' : typeOf(path);
  const ref = type + ' #' + next(type);
  const name = clean(basename(path)).replace(/\n/gu, ' ');
  return { type, ref, path, label: '[' + ref + (clipboard ? '' : ' · ' + name) + ']' };
}

export function pastedUnits(raw, next, { files = true } = {}) {
  const paths = files && pastedPaths(raw);
  if (paths) return paths.map((path) => fileChip(path, next));
  const lines = raw.split(/\r\n?|\n/u).length;
  if (lines > 5 || Array.from(raw).length > 300) {
    return [{ type: 'paste', text: raw, label: '[paste #' + next('paste') + ' · ' + lines + ' lines]' }];
  }
  return segments(raw.replace(/\r\n?/gu, '\n'));
}

export function clipboardUnits(payload, next, options) {
  switch (payload.type) {
    case 'image': return options?.files === false ? [] : [fileChip(payload.path, next, true)];
    case 'files': return options?.files === false ? [] : payload.paths.flatMap((path) => {
      const valid = localFile(path);
      return valid ? [fileChip(valid, next)] : [];
    });
    case 'text': return pastedUnits(payload.text, next, options);
    default: return [];
  }
}

export const unitLabel = (unit) => typeof unit === 'string' ? clean(unit) : unit.label;

export function serializeDraft(units) {
  const attachments = [];
  let display = '', text = '';
  for (const unit of units) {
    if (typeof unit === 'string') display += unit, text += unit;
    else {
      display += unit.label;
      if (unit.type === 'paste') text += unit.text;
      else {
        text += '[' + unit.ref + ']';
        attachments.push({ ref: unit.ref, type: unit.type, path: unit.path });
      }
    }
  }
  return { text, display, attachments };
}
