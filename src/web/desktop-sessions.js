import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { locked } from '../core/file-lock.js';

export const desktopAge = 30 * 24 * 60 * 60;
const digest = token => typeof token === 'string' && /^[a-f0-9]{64}$/u.test(token)
  ? createHash('sha256').update(token).digest('hex') : undefined;

// Only a resident host explicitly supplies its current-user maintenance directory.
// Standalone/test hosts never discover or read the installed user's credentials.
export function desktopSessions(directory, { now = Date.now } = {}) {
  let volatile = [], pending = Promise.resolve();
  async function read() {
    if (!directory) return volatile;
    let book;
    try { book = JSON.parse(await readFile(join(directory, 'desktop-sessions.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    if (book.version !== 1 || !Array.isArray(book.sessions) || book.sessions.length > 32 || book.sessions.some(s =>
      !/^[a-f0-9]{64}$/u.test(s?.digest) || !Number.isSafeInteger(s.issuedAt) || s.issuedAt < 0 ||
      !Number.isSafeInteger(s.expiresAt) || s.expiresAt !== s.issuedAt + desktopAge * 1000)) throw Error('本机桌面凭据无效，请在电脑上检查常驻登记。');
    return book.sessions;
  }
  async function save(sessions) {
    if (!directory) { volatile = sessions; return; }
    const temporary = join(directory, '.desktop-' + randomUUID());
    try {
      const file = await open(temporary, 'wx', 0o600);
      try { await file.writeFile(JSON.stringify({ version: 1, sessions }) + '\n'); await file.sync(); }
      finally { await file.close(); }
      await rename(temporary, join(directory, 'desktop-sessions.json'));
    } finally { await unlink(temporary).catch(e => { if (e.code !== 'ENOENT') throw e; }); }
  }
  const valid = (s, time) => s.issuedAt <= time && time < s.expiresAt;
  return {
    async has(token) {
      const key = digest(token);
      return Boolean(key && (await read()).some(s => s.digest === key && valid(s, now())));
    },
    async issue(previous) {
      const update = async () => {
        const issuedAt = now(), key = digest(previous);
        const sessions = (await read()).filter(s => valid(s, issuedAt) && s.digest !== key).slice(-31);
        const token = randomBytes(32).toString('hex');
        sessions.push({ digest: digest(token), issuedAt, expiresAt: issuedAt + desktopAge * 1000 });
        await save(sessions);
        return token;
      };
      if (directory) {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        return locked(directory, 'desktop-auth', update, true);
      }
      const result = pending.then(update);
      pending = result.catch(() => {});
      return result;
    },
  };
}

export function cookieName(kind, actualPort = 43171) {
  if (!['desktop','phone'].includes(kind) || !Number.isInteger(actualPort) || actualPort < 1 || actualPort > 65535)
    throw Error('Cookie 需要实际监听端口。');
  return 'ordo_' + kind + (actualPort === 43171 ? '' : '_' + actualPort);
}
const cookie = (req, kind, port) => new RegExp('(?:^|;\\s*)' + cookieName(kind, port) + '=([a-f0-9]{64})(?:;|$)', 'u')
  .exec(req.headers.cookie || '')?.[1];
export const desktopCookie = (req, actualPort) => cookie(req, 'desktop', actualPort);
export const phoneCookie = (req, actualPort) => cookie(req, 'phone', actualPort);
