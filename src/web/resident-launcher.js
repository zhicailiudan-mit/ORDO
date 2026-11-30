import { spawn, execFile } from 'node:child_process';
import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join, resolve, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import { callHost } from './resident-control.js';
import { secureControlDirectory } from './control-security.js';
import { locked } from '../core/file-lock.js';
import { tailOrigin } from './cli.js';

const exec = promisify(execFile);
const unavailable = message => new Error('UNAVAILABLE: ' + message);
const repo = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const missingHost = error => ['ENOENT', 'ECONNREFUSED', 'EPIPE'].includes(error.code);
const samePath = (left, right) => typeof left === 'string' && typeof right === 'string' &&
  (process.platform === 'win32' ? resolve(left).toLowerCase() === resolve(right).toLowerCase() : resolve(left) === resolve(right));

export async function nodeExecutable() {
  const bundled = process.resourcesPath ? join(process.resourcesPath, 'node', process.platform === 'win32' ? 'node.exe' : 'node') : null;
  const candidates = process.env.ORDO_NODE ? [process.env.ORDO_NODE] : [bundled, process.env.npm_node_execpath,
    ...(process.versions.electron ? [] : [process.execPath]),
    ...(process.env.PATH ?? '').split(delimiter).map(path => join(path, process.platform === 'win32' ? 'node.exe' : 'node'))];
  for (const executable of new Set(candidates.filter(Boolean))) {
    if (!existsSync(executable)) continue;
    try {
      const { stdout } = await exec(executable, ['-p', 'JSON.stringify({node:process.versions.node,electron:process.versions.electron})'],
        { windowsHide: true, timeout: 5000 });
      const version = JSON.parse(stdout);
      if (!version.electron && Number(version.node.split('.')[0]) >= 22) return executable;
    } catch {}
  }
  throw unavailable('未找到随包或已安装的普通 Node.js ≥22；不会使用 Electron 主进程充当 Node。');
}

export function verifyResident(status, workspace) {
  const expected = resolve(workspace), actual = resolve(status.workspace ?? '');
  const sameWorkspace = process.platform === 'win32' ? expected.toLowerCase() === actual.toLowerCase() : expected === actual;
  if (status.protocol !== 1 || !sameWorkspace || status.owner !== userInfo().username || !status.nonce ||
      !/^http:\/\/127\.0\.0\.1:\d+$/u.test(status.url)) {
    throw unavailable('维护端点不属于此工作区或协议不兼容；未启动第二个写者。');
  }
  return status;
}

async function portOccupied(port) {
  if (port === 0) return false;
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', error => error.code === 'ECONNREFUSED' ? resolve(false) : reject(error));
    socket.setTimeout(1000, () => socket.destroy(unavailable('无法核验回环端口。')));
  });
}

async function runningHost(dir) {
  try { return await callHost(dir); }
  catch (error) { if (missingHost(error)) return undefined; throw error; }
}

function protectedSession(status) {
  throw unavailable(`当前有未收尾的${status.module ? `「${status.module}」` : ''}会话（${status.blocked}）。请先在终端运行 ordo --attach 输入 /close 收尾归档，再点「重新连接」即可自动升级为桌面宿主。`);
}

// false means an idle, same-repository V0 host; every other response must pass V1's existing identity checks.
function checkHost(status, old, workspace) {
  if (status && status.protocol === undefined && status.desktopLaunch === true && old && !old.headless &&
      old.repo && samePath(old.repo, repo) && (!old.workspace || samePath(old.workspace, workspace))) {
    if (status.blocked) protectedSession(status);
    return false;
  }
  return verifyResident(status, workspace);
}

async function settleRestart(dir, status, old, workspace) {
  const deadline = Date.now() + 5000;
  while (!status || status.queued === 'restart') {
    if (Date.now() >= deadline) throw unavailable('旧版宿主仍在完成排队重启，请稍后点「重新连接」；未启动第二个写者。');
    await delay(150);
    status = await runningHost(dir);
    if (status && checkHost(status, old, workspace)) return status;
  }
  return status;
}

async function releaseLegacyHost(dir, status, old, workspace, port) {
  if (status.queued === 'restart') status = await settleRestart(dir, status, old, workspace);
  const current = checkHost(status, old, workspace);
  if (current) return current;
  let stopped;
  try { stopped = await callHost(dir, 'stop'); }
  catch (error) { if (!missingHost(error)) throw error; }
  if (stopped) {
    if (checkHost(stopped, old, workspace)) throw unavailable('维护端点已变化，请重新连接；未启动第二个写者。');
    if (stopped.queued === 'restart') throw unavailable('旧版宿主正在执行排队重启，请稍后点「重新连接」。');
  }
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const live = await runningHost(dir);
    if (live) {
      const replacement = checkHost(live, old, workspace);
      if (replacement) return replacement;
    } else if (!await portOccupied(port)) return undefined;
    await delay(150);
  }
  throw unavailable('旧版宿主尚未释放端口，未启动第二个写者。');
}

export async function ensureResident({ dir, workspace, port = 43171 }) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw unavailable('端口无效。');
  await mkdir(dir, { recursive: true });
  return locked(dir, 'startup', async () => {
    const configFile = join(dir, 'config.json');
    const old = await readFile(configFile, 'utf8').then(JSON.parse, error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    const status = await runningHost(dir);
    if (status !== undefined) {
      const current = checkHost(status, old, workspace) || await releaseLegacyHost(dir, status, old, workspace, port);
      if (current) return current;
    }
    if (await portOccupied(port)) throw unavailable('端口已被未确认的宿主占用；未抢占端口或启动第二个写者。');
    if (old?.workspace && !samePath(old.workspace, workspace) || old?.repo && !samePath(old.repo, repo)) {
      throw unavailable('已登记另一工作区或仓库。');
    }
    const nonce = randomUUID(), node = await nodeExecutable();
    const origin = old?.origin || (port ? await tailOrigin(port) : undefined);
    const config = { workspace: resolve(workspace), port, nonce, headless: true,
      ...(origin ? { origin } : {}), repo };
    await secureControlDirectory(dir);
    const temporary = join(dir, '.config-' + randomUUID());
    try { await writeFile(temporary, JSON.stringify(config) + '\n', { flag: 'wx' }); await rename(temporary, configFile); }
    finally { await rm(temporary, { force: true }); }
    const child = spawn(node, [fileURLToPath(new URL('./resident-headless.js', import.meta.url)), dir],
      { detached: true, windowsHide: true, stdio: 'ignore' });
    let failed, exited = false;
    child.once('error', error => { failed = error; });
    child.once('exit', () => { exited = true; });
    child.unref();
    for (let attempt = 0; attempt < 100; attempt++) {
      if (failed) throw failed;
      if (exited) throw unavailable('宿主启动失败，工作区可能已由其他已登记宿主持有。');
      try {
        const status = verifyResident(await callHost(dir), workspace);
        if (status.nonce !== nonce) throw unavailable('启动身份冲突。');
        return status;
      } catch (error) {
        if (!missingHost(error)) throw error;
      }
      await delay(150);
    }
    throw unavailable('宿主未就绪；请通过维护入口核验，不会重复启动或强杀。');
  }, true);
}
