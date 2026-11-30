import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ensureResident } from '../src/web/resident-launcher.js';
import { serveControl, callHost } from '../src/web/resident-control.js';
import { repo, configuration as readConfiguration } from '../src/web/resident.js';

const missing = error => ['ENOENT', 'ECONNREFUSED', 'EPIPE'].includes(error.code);

async function legacyFixture(run, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ordo-migration-')), dir = join(root, 'control'), workspace = join(root, 'workspace');
  await mkdir(dir); await mkdir(join(workspace, 'modules/os'), { recursive: true });
  const checkpoint = 'STATUS: 保留真实语义的隔离断点\n下一步：不自动续发模型\n';
  await writeFile(join(workspace, 'modules/os/module.yaml'), 'name: 学科\nengine: null\n');
  await writeFile(join(workspace, 'modules/os/state.md'), checkpoint);
  const server = createServer((_request, response) => response.end('isolated V0 host'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port, origin = `https://fixture.tail123.ts.net:${port}`;
  const configuration = { hc: 'unused-herdr.exe', name: 'isolated-v0', repo, origin, ...options.config };
  const original = JSON.stringify(configuration) + '\n'; await writeFile(join(dir, 'config.json'), original);
  let status = { pid: 101, desktopLaunch: true, module: null, queued: false, blocked: '', url: 'http://127.0.0.1:' + port,
    ...options.status }, reads = 0, closeControl;
  const commands = [], pending = [];
  function closePipe() { const close = closeControl; closeControl = undefined; close?.(); }
  async function closeServer() {
    if (server.listening) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
  closeControl = await serveControl(dir, () => {
    status = options.onRead?.(++reads, status) ?? status;
    return status;
  }, command => {
    commands.push({ command, pid: status.pid });
    const reply = { ...status, ...options.onStop?.(status) };
    if (!reply.blocked && command === 'stop') {
      status = { ...reply, queued: 'stop' };
      const stop = delay(options.closeBeforeReply ? 0 : 100).then(async () => {
        closePipe(); if (!options.retainPort) await closeServer();
      });
      if (options.closeBeforeReply) closePipe();
      pending.push(stop);
    }
    return reply;
  }, () => ({}));
  try {
    await run({ dir, workspace, port, origin, commands, original, checkpoint });
  } finally {
    await Promise.all(pending);
    const live = await callHost(dir).catch(error => { if (missing(error)) return undefined; throw error; });
    if (live?.protocol === 1 && live.headless && live.workspace === workspace) {
      for (let attempt = 0; attempt < 30; attempt++) {
        try { await callHost(dir, 'stop'); } catch (error) { if (missing(error)) break; throw error; }
        await delay(150);
      }
    }
    closePipe(); await closeServer();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test('同仓 V0 未收尾时不发送 stop、不改配置，并明确引导 --attach /close', { skip: process.platform !== 'win32' }, () => legacyFixture(async context => {
  const { dir, workspace, port, commands, original } = context;
  assert.equal((await readConfiguration(dir)).repo, repo.toLowerCase());
  await assert.rejects(ensureResident({ dir, workspace, port }), /当前有未收尾的「os」会话.*ordo --attach.*\/close.*重新连接/u);
  assert.deepEqual(commands, []); assert.equal(await readFile(join(dir, 'config.json'), 'utf8'), original);
}, { config: { repo: repo.toLowerCase() },
  status: { module: 'os', queued: 'restart', blocked: '保留原会话，结束本次后更新' } }));

test('空闲 V0 经过真实用户管道 stop、端口释放后启动真正的 V1，origin 与正本不丢', { skip: process.platform !== 'win32', timeout: 25000 }, () => legacyFixture(async context => {
  const { dir, workspace, port, origin, commands, checkpoint } = context;
  const status = await ensureResident({ dir, workspace, port });
  assert.equal(status.protocol, 1); assert.equal(status.headless, true); assert.equal(status.workspace, workspace);
  assert.deepEqual(commands, [{ command: 'stop', pid: 101 }]);
  const config = JSON.parse(await readFile(join(dir, 'config.json'), 'utf8'));
  assert.equal(config.headless, true); assert.equal(config.origin, origin);
  assert.equal(await readFile(join(workspace, 'modules/os/state.md'), 'utf8'), checkpoint);
  assert.equal((await ensureResident({ dir, workspace, port })).pid, status.pid);
}));

test('排队 restart 先等新 V0 落定再 stop；stop 回应连接先关闭也能完成移交', { skip: process.platform !== 'win32', timeout: 25000 }, () => legacyFixture(async ({ dir, workspace, port, commands }) => {
  const status = await ensureResident({ dir, workspace, port });
  assert.equal(status.protocol, 1); assert.deepEqual(commands, [{ command: 'stop', pid: 202 }]);
}, { status: { queued: 'restart' }, closeBeforeReply: true,
  onRead: (reads, status) => reads > 1 ? { ...status, pid: 202, queued: false } : status }));

test('排队重启后的新会话若再受保护，退出而不停止新宿主', { skip: process.platform !== 'win32' }, () => legacyFixture(async ({ dir, workspace, port, commands, original }) => {
  await assert.rejects(ensureResident({ dir, workspace, port }), /当前有未收尾的「os」会话/u);
  assert.deepEqual(commands, []); assert.equal(await readFile(join(dir, 'config.json'), 'utf8'), original);
}, { status: { queued: 'restart' }, onRead: (reads, status) => reads > 1 ? { ...status, pid: 202, queued: false, module: 'os', blocked: '正在回复或结算' } : status }));

test('异仓 V0 或不兼容协议仍严格拒绝，不停止、不覆盖登记', { skip: process.platform !== 'win32' }, async () => {
  for (const options of [{ config: { repo: join(tmpdir(), 'different-repo') } },
    { config: { workspace: join(tmpdir(), 'different-workspace') } }, { status: { protocol: 2 } }]) {
    await legacyFixture(async ({ dir, workspace, port, commands, original }) => {
      await assert.rejects(ensureResident({ dir, workspace, port }), /维护端点不属于此工作区或协议不兼容/u);
      assert.deepEqual(commands, []); assert.equal(await readFile(join(dir, 'config.json'), 'utf8'), original);
    }, options);
  }
});

test('stop 响应新增保护项时尊重旧宿主拒绝，不覆盖配置或接管会话', { skip: process.platform !== 'win32' }, () => legacyFixture(async ({ dir, workspace, port, commands, original }) => {
  await assert.rejects(ensureResident({ dir, workspace, port }), /当前有未收尾的「os」会话/u);
  assert.deepEqual(commands, [{ command: 'stop', pid: 101 }]);
  assert.equal(await readFile(join(dir, 'config.json'), 'utf8'), original);
}, { onStop: status => ({ ...status, module: 'os', blocked: '正在回复或结算' }) }));

test('旧控制管道消失但端口仍占用时不发布 V1 配置或启动第二写者', { skip: process.platform !== 'win32', timeout: 20000 }, () => legacyFixture(async ({ dir, workspace, port, commands, original }) => {
  await assert.rejects(ensureResident({ dir, workspace, port }), /旧版宿主尚未释放端口，未启动第二个写者/u);
  assert.deepEqual(commands, [{ command: 'stop', pid: 101 }]);
  assert.equal(await readFile(join(dir, 'config.json'), 'utf8'), original);
}, { retainPort: true }));
