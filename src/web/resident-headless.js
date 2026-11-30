import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import { spawn } from 'node:child_process';
import { createPresenter } from '../tui/presenter.js';
import { openWeb } from './http.js';
import { serveControl } from './resident-control.js';
import { locked } from '../core/file-lock.js';
import { restartBlocker } from './cli.js';
import { failure } from '../core/cas-store.js';
import { installDefaultSkills } from '../core/skills.js';

export async function initializeWorkspace(workspace) {
  await mkdir(join(workspace, 'modules'), { recursive: true });
  await mkdir(join(workspace, 'global'), { recursive: true });
  const defaults = { 'operator.md': '# 本人操作授权\n', 'focus.md': '# 当前重心\n',
    'hygiene.md': '# 工程卫生\n', 'incidents.json': '[]\n', 'quotes.md': '' };
  for (const [name, text] of Object.entries(defaults)) {
    await writeFile(join(workspace, 'global', name), text, { flag: 'wx' }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
  }
  await installDefaultSkills(workspace);
}

export async function runHeadless({ workspace, dir, port = 43171, origin, nonce = randomUUID(), initialModule, connect }) {
  workspace = resolve(workspace);
  await mkdir(workspace, { recursive: true });
  return locked(workspace, 'resident-owner', async () => {
    await initializeWorkspace(workspace);
    const presenter = await createPresenter(workspace, { initialModule, connect });
    const stop = Promise.withResolvers();
    let web, closeControl, stopping = false;
    const exit = () => stop.resolve('stop');
    function status() {
      const view = presenter.snapshot();
      return { pid: process.pid, protocol: 1, workspace, owner: userInfo().username, nonce, headless: true,
        desktopLaunch: true, url: web.url, module: view.home ? null : view.module, queued: false,
        phoneAvailable: Boolean(origin), blocked: restartBlocker(view, false, web.working()) };
    }
    function maintain(command) {
      const current = status();
      if (current.blocked || stopping) return current;
      stopping = true;
      web.drain();
      // Allow the authenticated maintenance response to leave before closing its pipe.
      setTimeout(() => stop.resolve(command), 150);
      return current;
    }
    function terminalState() {
      const view = presenter.snapshot(), scope = web.scope();
      const { workspaceUpdate, ...snapshot } = view;
      return { ...snapshot, entries: view.entries.slice(-60),
        body: view.body?.slice(-64000), conversation: view.conversation?.slice(-64000),
        generation: scope.closeRevision, approvalKey: scope.approval?.key ?? null, serverNow: performance.now() };
    }
    async function manage(input) {
      if (!input || typeof input.command !== 'string') throw failure(400, 'INVALID', '缺少维护命令。');
      if (stopping) throw failure(409, 'BUSY', '宿主正在安全停止。');
      if (input.command === 'capture') return { url: web.captureURL() };
      if (input.command === 'desktop-check') {
        const authorized=await web.isDesktop(input.owner),scope=web.scope();
        return {authorized,canPick:authorized&&!scope.exam&&!scope.examRequest&&!scope.approval};
      }
      if (input.command === 'pick') return web.issuePick(input.owner, input.purpose, input.moduleId ?? null, input.path);
      if (input.command === 'phone') return web.phonePairing();
      if (input.command === 'terminal-state') return terminalState();
      if (input.command === 'terminal-models') return presenter.modelCatalog();
      if (input.command === 'terminal-action') {
        const scope = web.scope();
        if (input.generation !== scope.closeRevision || (scope.approval?.key ?? null) !== input.approvalKey) {
          throw failure(409, 'STALE', '终端视图已变化，请重新确认。');
        }
        const actions = {
          submit: () => {
            if (typeof input.text !== 'string' || input.text.length > 64000) throw failure(400, 'INVALID', '终端输入无效。');
            return presenter.submit(input.text, input.options);
          },
          quick: () => presenter.quickKey(input.key), modelKey: () => presenter.modelKey(input.key),
          cancel: () => presenter.interrupt(), setModel: () => presenter.setModel(input.model, input.effort, input.revision),
          openReference: () => presenter.openReference(input.value),
        };
        if (!Object.hasOwn(actions, input.action)) throw failure(400, 'INVALID', '未知终端动作。');
        const result = actions[input.action]();
        void Promise.resolve(result).catch(() => {});
        return { ok: true };
      }
      throw failure(400, 'INVALID', '未知维护命令。');
    }
    try {
      web = await openWeb(presenter, { workspace, port, origin, desktopAuthDir: dir });
      closeControl = await serveControl(dir, status, maintain, () => ({ url: web.desktopURL() }), manage);
      process.once('SIGTERM', exit);
      process.once('SIGINT', exit);
      return await stop.promise;
    } finally {
      process.off('SIGTERM', exit);
      process.off('SIGINT', exit);
      closeControl?.();
      await presenter.shutdown();
      await web?.close();
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const dir = resolve(process.argv[2]);
    const config = JSON.parse(await readFile(join(dir, 'config.json'), 'utf8'));
    const command = await runHeadless({ ...config, dir });
    if (['restart', 'replace'].includes(command)) {
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), dir], { detached: true, windowsHide: true, stdio: 'ignore' });
      child.unref();
    }
  } catch { process.exitCode = 1; }
}
