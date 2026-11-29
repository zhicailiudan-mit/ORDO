import assert from 'node:assert/strict';
import { mkdir, readdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { cleanupScreenshots } from '../src/adapters/windows-clipboard.js';
import { openCodexSession } from '../src/adapters/codex-session.js';
import { plain } from '../src/tui/layout.js';
import { createPresenter } from '../src/tui/presenter.js';
import { driveTerminal } from '../src/tui/terminal.js';
import { withWorkspace } from './workspace-fixture.js';

test('拖拽、原始快捷键和 /paste 共用筹码；删掉即不发送，长文本发原文但历史只显示标签', () => withWorkspace(async (root) => {
  const source = join(root, '源码片段.c');
  const pdf = join(root, 'Paper draft.pdf');
  const png = join(root, '示意图.png');
  for (const file of [source, pdf, png]) await writeFile(file, '');
  const clipA = join(root, 'clip-a.png'), clipB = join(root, 'clip-b.png');
  const clip = [{ type: 'image', path: clipA }, { type: 'image', path: clipB }, { type: 'files', paths: [source] }];
  const history = [];
  const presenter = await createPresenter(root, { initialModule: 'os', refreshEvery: 0, connect: async () => ({
    async send(text, delta, options) { history.push({ text, options }); delta('已接收'); return '已接收'; },
    async close() {},
  }) });
  const input = Object.assign(new PassThrough(), { setRawMode() {} });
  const output = Object.assign(new PassThrough(), { columns: 100, rows: 32 });
  let painting = '';
  output.on('data', (data) => { painting += data; });
  const terminal = driveTerminal(presenter, { input, output, clipboard: async () => clip.shift() });
  const tick = () => new Promise(setImmediate);
  const paste = (content) => input.write('\x1b[200~' + content + '\x1b[201~');
  const long = '原文\r\n\tA\r\nB\r\nC\r\nD\r\nE';
  try {
    input.write('\x1b[20');
    input.write('0~  & "' + png + '"  \x1b[20');
    input.write('1~');
    paste("'" + pdf + "'");
    await tick();
    assert.match(plain(painting), /\[image #1 · 示意图\.png\]\[doc #1 · Paper draft\.pdf\]/u);
    assert.equal(history.length, 0);
    input.write('\x7f'); // Erase the entire first document.
    paste("'" + pdf + "'");
    input.write('\x16\x1bv');
    await tick();
    paste(long);
    input.write(' 只看 PDF 第 2 页\r');
    for (let i = 0; i < 40 && !presenter.snapshot().entries.some(({ type }) => type === 'agent'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(history.length, 1);
    const { text, options } = history[0];
    const files = JSON.parse(text.split('\n')[1]);
    assert.deepEqual(files, [{ ref: 'doc #2', type: 'doc', path: pdf }]);
    assert.deepEqual(options.images, [png, clipA, clipB]);
    assert.ok(text.includes(long));
    assert.match(text, /页码或章节/);
    const visible = presenter.snapshot().entries[0].text;
    assert.match(visible, /\[image #1 · 示意图\.png\]\[doc #2 · Paper draft\.pdf\]\[image #2\]\[image #3\]\[paste #1 · 6 lines\]/u);
    assert.doesNotMatch(visible, /原文|clip-a|绝对路径/);
    assert.ok(!visible.includes(root));
    input.write('/paste\r');
    await tick();
    assert.match(plain(painting), /\[file #1 · 源码片段\.c\]/u);
    assert.equal(history.length, 1);
  } finally {
    input.end();
    await terminal;
  }
}));

test('图片进入同一个 App Server 线程的原生输入；下一轮不会重发图片', async () => {
  const turns = [];
  let emit;
  const session = await openCodexSession({ directory: '.', context: '' }, async (_, notify) => {
    emit = notify;
    return { async request(method, params) {
      if (method === 'skills/list') throw Error('Method not found');
      if (method === 'thread/start') return { thread: { id: 'same', path: null } };
      turns.push(params);
      return { turn: { id: String(turns.length) } };
    }, async close() {} };
  });
  try {
    const round = async (options) => {
      const result = session.send('读图', undefined, options);
      emit('turn/completed', { threadId: 'same', turn: { id: String(turns.length), status: 'completed' } });
      await result;
    };
    await round({ images: ['a.png', 'b.webp'] });
    await round();
    assert.deepEqual(turns[0].input.slice(1), [{ type: 'localImage', path: 'a.png' }, { type: 'localImage', path: 'b.webp' }]);
    assert.equal(turns[1].input.length, 1);
    assert.equal(turns[0].threadId, turns[1].threadId);
  } finally { await session.close(); }
});

test('临时目录仅删除已过期的自建截图', () => withWorkspace(async (root) => {
  const directory = join(root, '.tmp');
  await mkdir(directory);
  const now = Date.now();
  for (const name of ['clip-123.png', 'clip-456.png', 'other.png', 'clip-11.txt']) {
    const path = join(directory, name);
    await writeFile(path, '');
    if (name !== 'clip-456.png') await utimes(path, now / 1000 - 90_000, now / 1000 - 90_000);
  }
  await cleanupScreenshots(root, now);
  assert.deepEqual((await readdir(directory)).sort(), ['clip-11.txt', 'clip-456.png', 'other.png']);
}));
