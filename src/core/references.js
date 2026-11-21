import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const locator = /#(?:L(\d+)(?:(?:-L?\d+)|(?::(\d+)))?|page=(\d+))$/iu;
const colon = /:(\d+)(?::(\d+)|[-–]\d+)?$/u;
const forbidden = /[\p{Cc}\p{Cf}]/u;

export function webURL(text) {
  if (!/^https?:\/\//iu.test(text) || forbidden.test(text)) return;
  try {
    const url = new URL(text);
    if (url.hostname && !url.username && !url.password) return url.href;
  } catch {}
}

export function reference(text) {
  const value = text.trim().replace(/^([<"'])(.*)[>"']$/u, (whole, left, inside) =>
    whole.at(-1) === (left === '<' ? '>' : left) ? inside : whole);
  if (!value || forbidden.test(value)) return;
  const url = webURL(value);
  if (url) return { url };
  if (/^(?:\\\\|\/\/)/u.test(value)) return;
  const fragment = locator.exec(value);
  const suffix = fragment ?? colon.exec(value);
  let path = suffix ? value.slice(0, suffix.index) : value;
  if (/^file:/iu.test(path)) {
    try {
      const address = new URL(path);
      if (address.host || address.search || address.hash) return;
      path = fileURLToPath(address);
    } catch { return; }
  } else {
    if (path.includes('://') || /^(?:javascript|data|mailto|tel|ssh|vscode|zed|shell):/iu.test(path)) return;
  }
  if (!path || forbidden.test(path) || /^[\\/]{2}/u.test(path)) return;
  if (!suffix) return { path };
  if (suffix.slice(1).filter(Boolean).some((n) => !Number.isSafeInteger(Number(n)) || Number(n) < 1)) return;
  if (suffix[3]) return extname(path).toLowerCase() === '.pdf' ? { path, page: Number(suffix[3]) } : undefined;
  if (!fragment && !suffix[2] && extname(path).toLowerCase() === '.pdf') return { path, page: Number(suffix[1]) };
  return { path, line: Number(suffix[1]), ...(suffix[2] && { column: Number(suffix[2]) }) };
}
