import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { openInZed } from '../src/adapters/zed.js';
import { resolveOpenTarget } from '../src/core/open-target.js';
import { createPresenter } from '../src/tui/presenter.js';
import { terminalFrame } from '../src/tui/terminal.js';
import { plain } from '../src/tui/layout.js';
import { withWorkspace } from './workspace-fixture.js';

test('/open 查外部资料后回退模块；多根 repo、带空格路径、文件和目录均不误寻址', () => withWorkspace(async (root) => {
  const directory = join(root, 'modules', 'os');
  const xv6 = join(root, 'course materials'), linux = join(root, 'linux');
  const module = { directory, resources: { xv6, linux } };
  await mkdir(xv6);
  await mkdir(linux);
  const existing = join(xv6, 'source file.c');
  await writeFile(existing, 'code');
  assert.deepEqual((await resolveOpenTarget(root, module, '"source file.c"')).paths, [existing]);
  assert.deepEqual((await resolveOpenTarget(root, module, './source file.c')).paths, [join(directory, 'source file.c')]);
  await writeFile(join(linux, 'source file.c'), 'other code');
  await assert.rejects(resolveOpenTarget(root, module, 'source file.c'), /xv6:source file.c.*linux:source file.c/);
  assert.deepEqual(await resolveOpenTarget(root, module, 'repo'), { paths: [xv6, linux], repository: true });
  assert.deepEqual((await resolveOpenTarget(root, module, linux)).paths, [linux]);
  const note = await resolveOpenTarget(root, module, 'note');
  assert.deepEqual(note.paths, [join(directory, 'notes.md')]);
  assert.equal(note.createNote, true);
  await assert.rejects(stat(note.paths[0]), { code: 'ENOENT' });
  await assert.rejects(resolveOpenTarget(root, module, '../escape'), /不能越出/);
  const opened = [];
  await openInZed(note, { locate: async () => 'zed.exe', launch(file, args, options) {
    opened.push({ file, args, options });
    const child = new EventEmitter();
    child.unref = () => { child.unreferenced = true; };
    queueMicrotask(() => { child.emit('spawn'); assert.equal(child.unreferenced, true); });
    return child;
  } });
  assert.equal(await readFile(note.paths[0], 'utf8'), '');
  assert.deepEqual(opened[0], { file: 'zed.exe', args: ['--', note.paths[0]],
    options: { detached: true, windowsHide: true, shell: false, stdio: 'ignore' } });
}));

test('/open goal 仅显式首次建骨架；窄栏与同会话热更新使用新摘要', () => withWorkspace(async (root) => {
  const directory = join(root, 'modules', 'ops'), path = join(directory, 'goal.md');
  const opened = [], contexts = [];
  let connections = 0;
  const presenter = await createPresenter(root, { initialModule: 'ops', refreshEvery: 0,
    open: (target) => openInZed(target, { locate: async () => 'zed.exe', launch(_file, args) {
      opened.push(args);
      const child = new EventEmitter();
      child.unref = () => {};
      queueMicrotask(() => child.emit('spawn'));
      return child;
    } }),
    async connect({ context }) {
      ++connections;
      contexts.push(context);
      return {
        async refreshContext(next) { contexts.push(next); },
        async send() { return '收到'; },
        async close() {},
      };
    },
  });
  try {
    assert.match(terminalFrame(presenter.snapshot(), [], 0, Infinity, 46, 24).lines.map(plain).join('\n'), /挂载 +无 goal\.md/);
    await assert.rejects(presenter.openReference('goal'), /找不到文件/);
    await assert.rejects(stat(path), { code: 'ENOENT' });
    await presenter.submit('当前情况');
    await presenter.submit('/open goal');
    assert.deepEqual(opened[0], ['--', path]);
    const skeleton=await readFile(path,'utf8');
    assert.match(skeleton, /第一性原理[\s\S]*目标地图[\s\S]*真实行动与观察办法[\s\S]*仅显式闭卷：考核蓝图与禁考项[\s\S]*ORDO:GOAL_DIGEST_START[\s\S]*ORDO:GOAL_DIGEST_END/);
    assert.match(skeleton,/允许留白[\s\S]*不统一要求复述或提交报告[\s\S]*不把实作偷换成背诵验收/);
    const saved = '# 我的纲领\n## 根治标准\n不注入：详细标准\n<!-- ORDO:GOAL_DIGEST_START -->\n新摘要\n<!-- ORDO:GOAL_DIGEST_END -->\n';
    await writeFile(path, saved);
    await presenter.submit('/open goal');
    await presenter.submit('/brief');
    await presenter.submit('继续原对话');
    assert.deepEqual(opened[1], ['--', path]);
    assert.equal(await readFile(path, 'utf8'), saved);
    assert.equal(connections, 1);
    assert.match(contexts.at(-1), /L2 ## 根治标准[\s\S]*新摘要[\s\S]*STATUS: OPS_ONLY/);
    assert.doesNotMatch(contexts.at(-1), /不注入：详细标准/);
    assert.match(terminalFrame(presenter.snapshot(), [], 0, Infinity, 46, 24).lines.map(plain).join('\n'), /挂载 +goal\.md/);
  } finally { await presenter.shutdown(); }
}));

test('Zed 保存后空闲更新；有未扫到的最新编辑时下一轮仍会同步到同一会话', () => withWorkspace(async (root) => {
  const state = join(root, 'modules', 'os', 'state.md');
  const goal = join(root, 'modules', 'os', 'goal.md');
  const index = join(root, 'global', 'incidents.json');
  const opened = [], sends = [], contexts = [];
  let connections = 0;
  const presenter = await createPresenter(root, { initialModule: 'os', refreshEvery: 25,
    async open(target) { opened.push(target); },
    async connect() {
      connections++;
      return {
        async send(input, delta) { sends.push(input); delta('收到'); return '收到'; },
        async refreshContext(context) { contexts.push(context); },
        async close() {},
      };
    },
  });
  try {
    await presenter.submit('/open state');
    assert.deepEqual(opened[0].paths, [state]);
    assert.equal(connections, 0);
    await presenter.submit('上文');
    const changed = Promise.withResolvers();
    const stop = presenter.listen(() => {
      if (presenter.snapshot().cockpit.status === 'STATUS: 新进度' && presenter.snapshot().cockpit.hasGoal && presenter.snapshot().count === 0) changed.resolve();
    });
    const timer = setTimeout(() => changed.reject(new Error('没自动同步')), 2500);
    try {
      await writeFile(state, 'STATUS: 新进度\n下一步：核对栈。\n');
      await writeFile(goal, '# 总体目标\n## 稳定原则\n空闲热加载后使用这一条。\n');
      await writeFile(index, '[]\n');
      await changed.promise;
    } finally { clearTimeout(timer); stop(); }
    await writeFile(join(root, 'global', 'focus.md'), '新焦点\n');
    await presenter.submit('接着说');
    assert.equal(connections, 1);
    assert.deepEqual(sends, ['上文', '接着说']);
    assert.match(contexts.at(-1), /新焦点[\s\S]*空闲热加载后使用这一条[\s\S]*STATUS: 新进度/);
    assert.deepEqual(presenter.snapshot().focus, ['新焦点']);
  } finally { await presenter.shutdown(); }
}));
