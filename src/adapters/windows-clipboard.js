import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const ageLimit = 24 * 60 * 60 * 1000;
const ownScreenshot = /^(?:clip-\d+(?:-[a-f\d-]+)?\.png|phone-[a-f\d-]{36}\.(?:jpg|png|gif|webp))$/iu;

export async function cacheDirectory(workspace, create) {
  const directory = join(workspace, '.tmp');
  if (create) {
    try { await mkdir(directory); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  try {
    if (!(await lstat(directory)).isDirectory()) throw new Error('workspace/.tmp 必须是普通目录。');
    return directory;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

export async function cleanupScreenshots(workspace, now = Date.now()) {
  const directory = await cacheDirectory(workspace, false);
  if (!directory) return;
  for (const file of await readdir(directory, { withFileTypes: true })) {
    if (!file.isFile() || !ownScreenshot.test(file.name)) continue;
    const path = join(directory, file.name);
    try {
      const info = await lstat(path);
      if (info.isFile() && now - info.mtimeMs > ageLimit) await unlink(path);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

const script = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$value = [Windows.Forms.Clipboard]::GetDataObject()
if ($null -eq $value) {
  $result = @{ type = 'empty' }
} elseif ($value.GetDataPresent([Windows.Forms.DataFormats]::Bitmap) -or $value.GetDataPresent('PNG')) {
  $out = [IO.File]::Open($env:ORDO_CLIP_FILE, [IO.FileMode]::CreateNew)
  try {
    $image = $value.GetData([Windows.Forms.DataFormats]::Bitmap)
    if ($image -is [Drawing.Image]) {
      try { $image.Save($out, [Drawing.Imaging.ImageFormat]::Png) }
      finally { $image.Dispose() }
    } else {
      $png = $value.GetData('PNG')
      if ($png -is [IO.Stream]) {
        if ($png.CanSeek) { $png.Position = 0 }
        $png.CopyTo($out)
      }
      elseif ($png -is [byte[]]) { $out.Write($png, 0, $png.Length) }
      else { throw 'Unsupported clipboard image data.' }
    }
  } finally { $out.Dispose() }
  $result = @{ type = 'image' }
} elseif ($value.GetDataPresent([Windows.Forms.DataFormats]::FileDrop)) {
  $result = @{ type = 'files'; paths = @($value.GetData([Windows.Forms.DataFormats]::FileDrop)) }
} elseif ($value.GetDataPresent([Windows.Forms.DataFormats]::UnicodeText)) {
  $result = @{ type = 'text'; text = [string]$value.GetData([Windows.Forms.DataFormats]::UnicodeText) }
} else {
  $result = @{ type = 'empty' }
}
[Console]::Write((ConvertTo-Json -Compress -InputObject $result))
`;

export async function readWindowsClipboard(workspace) {
  if (process.platform !== 'win32') throw new Error('请用终端粘贴文本或拖入文件；系统贴图当前支持 Windows。');
  const directory = await cacheDirectory(workspace, true);
  const path = join(directory, 'clip-' + Date.now() + '-' + randomUUID() + '.png');
  try {
    const { stdout } = await exec('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', script],
      { windowsHide: true, encoding: 'utf8', timeout: 5000, maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, ORDO_CLIP_FILE: path } });
    const data = JSON.parse(stdout);
    return data.type === 'image' ? { type: 'image', path } : data;
  } catch (error) {
    await unlink(path).catch(() => {});
    throw new Error('读取 Windows 剪贴板失败，请重试或拖入本地文件。', { cause: error });
  }
}

export function writeWindowsClipboard(text) {
  const copy = "$ErrorActionPreference='Stop'; [Console]::InputEncoding=[Text.UTF8Encoding]::new($false); " +
    'Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.Clipboard]::SetDataObject([Console]::In.ReadToEnd(), $true, 5, 35)';
  return new Promise((resolve, reject) => {
    const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', copy],
      { windowsHide: true, timeout: 5000 }, (error) => error
        ? reject(new Error('无法写入系统剪贴板，请重试。', { cause: error })) : resolve());
    child.stdin.on('error', () => {}); // execFile reports child failure, including a closed input pipe.
    child.stdin.end(text, 'utf8');
  });
}
