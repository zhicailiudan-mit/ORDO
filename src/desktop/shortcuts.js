import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export async function desktopShortcuts(globalShortcut, userData, openCapture) {
  const file = join(userData, 'desktop-settings.json');
  const saved = await readFile(file, 'utf8').then(JSON.parse, error => {
    if (error.code === 'ENOENT') return { enabled: true, accelerator: 'Ctrl+Shift+Space' };
    throw error;
  });
  const valid = value => typeof value.enabled === 'boolean' && typeof value.accelerator === 'string' &&
    Boolean(value.accelerator.trim()) && value.accelerator.length <= 100;
  if (!valid(saved)) throw new Error('INVALID: 本机快捷键设置无效。');
  let current = { ...saved, registered: false, error: null }, pending = Promise.resolve();
  function register(accelerator) {
    try { return globalShortcut.register(accelerator, openCapture) ? null : 'CONFLICT'; }
    catch { return 'INVALID'; }
  }
  if (current.enabled) {
    current.error = register(current.accelerator);
    current.registered = current.error === null;
  }
  const reportError = error => { current = { ...current, error }; return { ...current }; };
  async function update(next) {
    if (!valid(next)) return reportError('INVALID');
    const same = next.accelerator === current.accelerator;
    const needsRegistration = next.enabled && (!same || !current.registered);
    if (needsRegistration) {
      const error = register(next.accelerator);
      if (error) return reportError(error);
    }
    const temporary = file + '.' + randomUUID();
    try {
      await writeFile(temporary, JSON.stringify(next) + '\n', { flag: 'wx' });
      await rename(temporary, file);
    } catch {
      if (needsRegistration) globalShortcut.unregister(next.accelerator);
      return reportError('UNAVAILABLE');
    } finally { await rm(temporary, { force: true }); }
    if (current.registered && (!next.enabled || !same)) globalShortcut.unregister(current.accelerator);
    current = { ...next, registered: next.enabled, error: null };
    return { ...current };
  }
  return {
    info: () => ({ ...current }),
    set(next) { const result = pending.then(() => update(next)); pending = result.catch(() => {}); return result; },
    close() { if (current.registered) globalShortcut.unregister(current.accelerator); },
  };
}
