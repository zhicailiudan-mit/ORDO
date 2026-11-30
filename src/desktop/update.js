import { readFile } from 'node:fs/promises';
import { ORDO_VERSION } from '../core/version.js';

const packageFile = new URL('../../package.json', import.meta.url);
const buildPattern = /^ordo-shell-(\d+\.\d+\.\d+(?:[-+][\w.+-]+)?)-[0-9a-f]{8}$/u;

export async function availableDesktopUpdate(win, origin) {
  if (win.isDestroyed() || ![origin + '/', origin + '/index.html'].includes(win.webContents.getURL())) return null;
  try {
    const [res, installed] = await Promise.all([
      fetch(origin + '/', { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(2500) }),
      readFile(packageFile, 'utf8').then(JSON.parse),
    ]);
    const build = res.headers.get('x-ordo-shell');
    const version = buildPattern.exec(build)?.[1];
    // The host may still be serving the previous release while an update is being deployed.
    if (!res.ok || !version || installed.version !== version || win.isDestroyed()) return null;
    const loaded = await win.webContents.executeJavaScript('document.querySelector(\'meta[name="ordo-build"]\')?.content');
    return loaded === build && ORDO_VERSION === version ? null : { version, build };
  } catch {
    // The desktop stays usable while the resident restarts or is temporarily unreachable.
    return null;
  }
}

export function checkDesktopUpdate({ check, confirm, relaunch }) {
  let pending = false;
  return async () => {
    if (pending) return;
    pending = true;
    try {
      const next = await check();
      if (next && await confirm(next)) relaunch();
    } finally { pending = false; }
  };
}
