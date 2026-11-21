import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { webURL } from '../core/references.js';
import { launchDetached, openInZed } from './zed.js';

async function pdfViewer(env) {
  for (const base of [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean)) {
    for (const bin of ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe']) {
      const path = join(base, bin);
      if (await stat(path).then((info) => info.isFile(), () => false)) return path;
    }
  }
  throw new Error('找不到 Edge 或 Chrome，无法定位本地 PDF 页码。');
}

export async function openDestination(target, { platform = process.platform, env = process.env,
  launch = launchDetached, zed = openInZed, viewer = pdfViewer } = {}) {
  if (!target.url && !target.page) return zed(target);
  if (target.page) {
    if (platform !== 'win32') throw new Error('本地 PDF 跳页目前支持 Windows。');
    const url = pathToFileURL(target.paths[0]);
    url.hash = 'page=' + target.page;
    return launch(await viewer(env), [url.href]);
  }
  const url = webURL(target.url);
  if (!url) throw new Error('只支持 HTTP(S) 网页。');
  if (platform === 'win32') {
    return launch('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process -FilePath $env:ORDO_WEB_URL'],
      { env: { ...env, ORDO_WEB_URL: url } });
  }
  return launch(platform === 'darwin' ? 'open' : 'xdg-open', [url]);
}
