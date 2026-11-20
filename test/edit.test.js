import assert from 'node:assert/strict';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { resolveEditTarget } from '../src/core/edit-target.js';
import { createPresenter } from '../src/tui/presenter.js';
import { terminalFrame } from '../src/tui/frame.js';
import { withWorkspace } from './workspace-fixture.js';

test('编辑已有资料优先走外部根；新路径落在模块内，除非显式指定根或绝对路径', () => withWorkspace(async (root) => {
  const directory = join(root, 'modules', 'os');
  const xv6 = join(root, 'course materials');
  const linux = join(root, 'linux');
  const module = { directory, resources: { xv6, linux } };
  await mkdir(xv6);
  await mkdir(linux);
  const existing = join(xv6, 'source file.c');
  await writeFile(existing, 'code');
  assert.equal((await resolveEditTarget(root, module, '"source file.c"')).path, existing);
  assert.equal((await resolveEditTarget(root, module, './source file.c')).path, join(directory, 'source file.c'));
  await writeFile(join(linux, 'source file.c'), 'other code');
  await assert.rejects(resolveEditTarget(root, module, 'source file.c'), /xv6:source file.c.*linux:source file.c/);
  const future = 'Note/调度日志.md';
  assert.deepEqual(await resolveEditTarget(root, module, future), { path: join(directory, future), missing: true });
  assert.equal((await resolveEditTarget(root, module, 'xv6:' + future)).path, join(xv6, future));
  assert.equal((await resolveEditTarget(root, module, join(linux, future))).path, join(linux, future));
  assert.equal((await resolveEditTarget(root, undefined, 'focus')).path, join(root, 'global', 'focus.md'));
  assert.equal((await resolveEditTarget(root, module, 'note')).createNote, true);
  await assert.rejects(stat(join(directory, 'Note')), { code: 'ENOENT' });
  await assert.rejects(resolveEditTarget(root, module, '../escape'), /不能越出/);
}));

test('编辑窗口不阻塞对话；保存同步回执及同一模型会话；选区只随显式问题发送一次', () => withWorkspace(async (root) => {
  const directory = join(root, 'modules', 'os');
  const state = join(directory, 'state.md');
  let emit, opened, connections = 0, detach = 0;
  const sends = [], contexts = [];
  const presenter = await createPresenter(root, {
    async edit(target, notify) {
      opened = target;
      emit = notify;
      return { async detach() { detach++; } };
    },
    async connect() {
      connections++;
      return {
        async send(input, delta) { sends.push(input); delta?.('收到'); return '收到'; },
        async refreshContext(input) { contexts.push(input); },
        async close() {},
      };
    },
  });
  try {
    await presenter.submit('/use os');
    await presenter.submit('上文');
    await presenter.submit('/edit state');
    assert.equal(opened.path, state);
    const source = join(directory, 'kernel', 'swtch.S');
    const fragment = { path: source, first: 7, last: 8, text: '  sd ra, 0(a0)\n  sd sp, 8(a0)', modified: 1 };
    emit({ type: 'selection', ...fragment });
    assert.equal(sends.length, 1);
    let frame = terminalFrame(presenter.snapshot(), [], 0, 0, 100, 25).lines.join('\n');
    assert.match(frame, /已附 swtch\.S:7–8（未保存）/);
    await writeFile(state, 'STATUS: 最新进度\n下一步：确认栈切换。\n');
    await writeFile(join(root, 'global', 'focus.md'), '新的焦点\n');
    emit({ type: 'saved', path: state });
    await presenter.submit('解释这段');
    assert.equal(connections, 1);
    assert.equal(contexts.length, 1);
    assert.match(contexts[0], /新的焦点[\s\S]*STATUS: 最新进度/);
    const payload = sends[1].slice(sends[1].indexOf('\n{') + 1);
    assert.deepEqual(JSON.parse(payload), { ...fragment, modified: true });
    const screen = presenter.snapshot();
    assert.deepEqual(screen.focus, ['新的焦点']);
    assert.equal(screen.cockpit.status, 'STATUS: 最新进度');
    assert.equal(screen.entries.filter(({ type }) => type === 'user').length, 2);
    frame = terminalFrame(screen, [], 0, 0, 100, 25).lines.join('\n');
    assert.match(frame, /选区 · swtch\.S:7–8/);
    assert.equal(screen.attachment, undefined);
    await presenter.submit('接着说');
    assert.equal(sends[2], '接着说');
    assert.match(await readFile(state, 'utf8'), /^STATUS: 最新进度/u);
    emit({ type: 'selection', ...fragment });
    presenter.removeAttachment();
    assert.equal(presenter.snapshot().attachment, undefined);
  } finally { await presenter.shutdown(); }
  assert.equal(detach, 1);
}));
