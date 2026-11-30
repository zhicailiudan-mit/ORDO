import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { realpath, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { ORDO_VERSION } from '../src/core/version.js';
import { callHost, residentDir } from '../src/web/resident-control.js';
import { verifyResident } from '../src/web/resident-launcher.js';
import { configuration, repo, restartResident } from '../src/web/resident.js';
import { readShell } from '../src/web/shell.js';

const exec = promisify(execFile);
const require = createRequire(import.meta.url);

async function verifyShortcut() {
  const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    $path = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'ORDO.lnk'
    $link = if (Test-Path -LiteralPath $path -PathType Leaf) { (New-Object -ComObject WScript.Shell).CreateShortcut($path) }
    @{ present = ($null -ne $link); target = $link.TargetPath; entry = $link.Arguments; cwd = $link.WorkingDirectory } | ConvertTo-Json -Compress
  `], { windowsHide: true, timeout: 8000 });
  const link = JSON.parse(stdout);
  const entry = join(repo, 'src', 'desktop', 'main.js');
  const currentElectron = await realpath(require('electron'));
  const target = link.target && await realpath(link.target).catch(() => null);
  const argument = link.entry?.trim();
  if (!link.present || target?.toLowerCase() !== currentElectron.toLowerCase()
    || !new Set(['"' + entry.toLowerCase() + '"', ...(/\s/u.test(entry) ? [] : [entry.toLowerCase()])]).has(argument?.toLowerCase())
    || !link.cwd || resolve(link.cwd).toLowerCase() !== repo.toLowerCase()) {
    throw Error('桌面 ORDO.lnk 未指向此安装的 Electron 入口；未更新宿主。');
  }
}

async function servedBuild(status) {
  // The pre-1.0.1 resident serves the workbench via GET but does not support HEAD.
  const res = await fetch(status.url + '/', { redirect: 'error', signal: AbortSignal.timeout(5000) });
  const page = await res.text();
  if (!res.ok || !page.includes('id="app"')) throw Error('宿主工作台未通过 HTTP 健康检查。');
  const build = res.headers.get('x-ordo-shell');
  if (build && !page.includes(`name="ordo-build" content="${build}"`)) throw Error('宿主返回的构建号与工作台页面不一致。');
  return build;
}

async function release() {
  if (process.platform !== 'win32') throw Error('此命令用于本机 Windows 桌面发布。');
  const lock = JSON.parse(await readFile(join(repo, 'package-lock.json'), 'utf8'));
  if (lock.version !== ORDO_VERSION || lock.packages?.['']?.version !== ORDO_VERSION) throw Error('版本与 lockfile 不一致。');
  await verifyShortcut();
  const config = await configuration(residentDir);
  const requested = (await readShell()).build;
  let status = verifyResident(await callHost(residentDir), config.workspace);
  if (await servedBuild(status) !== requested) {
    if (status.queued || status.blocked) throw Error('宿主仍有工作或维护请求：' + (status.blocked || status.queued));
    const next = await restartResident(residentDir);
    if (next.blocked || next.queued) throw Error('宿主尚未更新：' + (next.blocked || next.reason));
    status = verifyResident(next, config.workspace);
    if (await servedBuild(status) !== requested) throw Error('重启后的宿主未提供预期构建：' + requested);
  }
  console.log('快捷方式和宿主已就绪：' + requested + '。从桌面打开 ORDO，核对「设置 → 通用 → 关于」的窗口版本。');
}

release().catch(error => { console.error('ORDO 发布：' + error.message); process.exitCode = 1; });
