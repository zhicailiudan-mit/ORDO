import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { resolveOpenTarget } from '../src/core/open-target.js';
import { openDestination } from '../src/adapters/open-reference.js';
import { openInZed } from '../src/adapters/zed.js';
import { driveTerminal, terminalFrame } from '../src/tui/terminal.js';
import { plain, widthOf } from '../src/tui/layout.js';
import { linkAt } from '../src/tui/reference-links.js';
import { withWorkspace } from './workspace-fixture.js';
import { openingPrompt } from '../src/tui/cockpit-data.js';

test('TUI普通学习默认给目标地图而不是考试，考场内仍保留结案和取消入口',()=>{
  const view={module:'study',mounted:{hasGoal:true},entries:[],quickStart:false};
  const screen=terminalFrame(view,[],0,0,220,24).lines.map(plain).join('\n');
  assert.match(screen,/\/open goal/);assert.doesNotMatch(screen,/\/exam 考核/);
  const exam=terminalFrame({...view,exam:{startedAt:Date.now(),durationMs:60000,durationLabel:'1m'}},[],0,0,220,24).lines.map(plain).join('\n');
  assert.match(exam,/\/exam end/);assert.match(exam,/\/exam abort/);
});

test('TUI已选方法开局不向ops或私域注入学习任务和考试要求',()=>{
  for(const board of [{id:'ops',skills:['repair.md']},{id:'private',skills:['listen.md'],foreground:{provider:'agy'}},{id:'study',skills:['read.md']}]){
    const prompt=openingPrompt(board,[],'1');
    assert.match(prompt,/ordo_load_skill/);assert.ok(prompt.includes(board.skills[0]));
    assert.doesNotMatch(prompt,/小事|提交|目标地图|考试|闭卷/);
  }
});

test('引用通过资源名寻址，Zed 参数保留行列，本地 PDF、网页各保留其定位信息', () => withWorkspace(async (workspace) => {
  const root = join(workspace, 'Linux 资料');
  const source = join(root, 'kernel', 'fork.c');
  const pdf = join(root, '进程资料.pdf');
  await mkdir(join(root, 'kernel'), { recursive: true });
  await writeFile(source, 'int fork(void);\n');
  await writeFile(pdf, '%PDF-1.7\n');
  const module = { directory: join(workspace, 'modules', 'os'), resources: { linux: root } };
  const resolve = (value) => resolveOpenTarget(workspace, module, value, { existingOnly: true });
  const code = await resolve('linux/kernel/fork.c:42:8');
  assert.deepEqual(code.paths, [source]);
  let args;
  await openInZed(code, { locate: async () => 'zed.exe', launch(_file, argv, options) {
    assert.equal(options.shell, false);
    args = argv;
    const child = Object.assign(new EventEmitter(), { unref() {} });
    queueMicrotask(() => child.emit('spawn'));
    return child;
  } });
  assert.deepEqual(args, ['--', `${source}:42:8`]);
  assert.equal((await resolve('linux:kernel/fork.c#L42-L51')).line, 42);
  assert.deepEqual((await resolve(`${pathToFileURL(source)}#L42`)).paths, [source]);
  await openDestination(await resolve('linux:进程资料.pdf#page=6'), { platform: 'win32',
    viewer: async () => 'edge.exe', launch(bin, argv) { assert.equal(bin, 'edge.exe'); args = argv; } });
  assert.match(args[0], /^file:\/\/\/.+#page=6$/u);
  const url = 'https://docs.example.test/org?ref=a&view=b#L31';
  await openDestination(await resolve(url), { platform: 'win32', launch(_bin, argv, options) {
    assert.equal(options.env.ORDO_WEB_URL, url);
    assert.ok(!argv.some((arg) => arg.includes(url)));
  } });
  await assert.rejects(resolve('linux:missing.c:12'), /找不到文件/);
  await assert.rejects(resolve('linux:../outside.c:12'), /不能越出/);
  await assert.rejects(resolve('file://example.test/share/a.txt'), /不是可打开/);
  await assert.rejects(resolve('javascript:doNotOpen()'), /不是可打开/);
}));

test('折行链接在每行保留命中区域，中文按屏幕列寻址', () => {
  const caption = '这里查阅一个有中文标题并足够长的外部参考链接';
  const url = 'https://docs.example.test/guide#chapter';
  const frame = terminalFrame({ module: 'os', entries: [{ type: 'agent', text: `前缀 [${caption}](${url})` }] }, [], 0, 0, 25, 18);
  const linked = frame.lines.filter((row) => row.includes(url));
  assert.ok(linked.length >= 2);
  for (const row of linked) {
    const end = widthOf(row) - 1;
    assert.equal(linkAt(row, end)?.value, url);
  }
});

test('大厅点选，拖过链接只复制中文；点击链接不清草稿，考核不代开', { timeout: 7000 }, async () => {
  const input = Object.assign(new PassThrough(), { setRawMode() {} });
  const screen = [], copied = [], opened = [], submitted = [];
  let outputText = '', notify;
  const output = Object.assign(new Writable({ write(chunk, _encoding, done) {
    const data = chunk.toString();
    outputText += data;
    for (const [, row, line] of data.matchAll(/\x1b\[(\d+);1H(.*?)\x1b\[0m\x1b\[K/gu)) screen[Number(row) - 1] = plain(line);
    done();
  } }), { columns: 60, rows: 42 });
  let view = { home: true, module: 'lobby', modules: [{ id: 'os', name: '操作系统', status: 'STATUS: 就绪' }] };
  const reply = '[内核源码第一处](kernel/fork.c:43) [外部网页](https://docs.example.test/#x)';
  const terminal = driveTerminal({ snapshot: () => view, listen(fn) { notify = fn; return () => {}; },
    async submit(command) {
      submitted.push(command);
      view = { module: 'os', entries: [{ type: 'agent', text: reply }] };
      notify();
    },
    async openReference(target) { opened.push(target); }, async shutdown() {},
  }, { input, output, copyText: async (text) => { copied.push(text); } });
  const tick = () => new Promise(setImmediate);
  const where = (text) => {
    const row = screen.findIndex((line) => line.includes(text));
    assert.ok(row >= 0, `没看到 ${text}`);
    return [widthOf(screen[row].slice(0, screen[row].indexOf(text))) + 1, row + 1];
  };
  const send = (button, [x, y], state = 'M') => input.write(`\x1b[<${button};${x};${y}${state}`);
  try {
    const module = where('操作系统');
    send(0, module); send(0, module, 'm'); await tick();
    assert.deepEqual(submitted, ['/use os']);
    const head = where('内核源码第一处');
    const tail = [head[0] + 7, head[1]];
    send(0, head); send(32, tail); await tick();
    assert.match(outputText, /\x1b\[7m/u);
    send(0, tail, 'm'); await tick();
    assert.deepEqual(copied, ['内核源码']);
    assert.deepEqual(opened, []);
    input.write('draft'); await tick();
    const web = where('外部网页');
    input.write('\x1b[<0;'); input.write(`${web[0]};${web[1]}M`); send(0, web, 'm'); await tick();
    assert.deepEqual(opened, ['https://docs.example.test/#x']);
    assert.match(screen.join('\n'), /draft/);
    send(2, head); await tick();
    assert.equal(copied.at(-1), 'kernel/fork.c:43');
    view = { ...view, exam: { startedAt: Date.now(), durationMs: 60_000 } }; notify(); await tick();
    const examLink = where('外部网页');
    send(0, examLink); send(0, examLink, 'm'); await tick();
    assert.equal(opened.length, 1);
    assert.doesNotMatch(outputText, /\x1b\]8;;ordo-/u);
  } finally { input.end(); await terminal; }
});

test('Alma 的手机键盘箭头翻正文，编辑草稿时仍移动光标', async () => {
  const input = Object.assign(new PassThrough(), { setRawMode() {} });
  const screen = [], submitted = [];
  const output = Object.assign(new Writable({ write(chunk, _encoding, done) {
    for (const [, row, line] of chunk.toString().matchAll(/\x1b\[(\d+);1H(.*?)\x1b\[0m\x1b\[K/gu)) {
      screen[Number(row) - 1] = plain(line);
    }
    done();
  } }), { columns: 44, rows: 15 });
  const entries = [{ type: 'agent', text: Array.from({ length: 45 }, (_, i) => '标记-' + (i + 1)).join('\n') }];
  const terminal = driveTerminal({ snapshot: () => ({ module: 'os', entries }), listen: () => () => {},
    async submit(text) { submitted.push(text); }, async shutdown() {},
  }, { input, output, scrollKeys: true });
  const send = async (keys) => { input.write(keys); await new Promise(setImmediate); };
  const body = () => screen.slice(2, -3).join('\n');
  try {
    assert.match(screen.at(-1), /↑\/↓/u);
    assert.match(body(), /标记-45\b/u);
    for (let i = 0; i < 8; i++) await send('\x1b[A');
    assert.match(body(), /标记-1\b/u);
    await send('\x1b[B');
    assert.doesNotMatch(body(), /标记-1\b/u);
    const scrolled = body();
    await send('abc\x0fdef\x1b[AX\x1b[BY');
    assert.equal(screen.slice(2, -4).join('\n'), scrolled.split('\n').slice(1).join('\n'));
    await send('\r');
    assert.deepEqual(submitted, ['abcX\ndefY']);
    assert.match(body(), /标记-45\b/u);
  } finally { input.end(); await terminal; }
});

test('Alma 截断启动帧后，回放仍可恢复全屏与当前长回复位置', async () => {
  const input = Object.assign(new PassThrough(), { setRawMode() {} });
  const writes = [];
  const output = Object.assign(new Writable({ write(chunk, _encoding, done) {
    writes.push(chunk.toString());
    done();
  } }), { columns: 44, rows: 22 });
  const entries = [{ type: 'agent', text: Array.from({ length: 66 }, (_, i) =>
    '段落-' + (i + 1) + ' 新任务的内核栈需要和 CPU 的寄存器一起恢复。').join('\n') }];
  const terminal = driveTerminal({ snapshot: () => ({ module: 'os', entries }),
    listen: () => () => {}, async shutdown() {} }, { input, output, replayable: true });
  const alternate = '\x1b[?1047h';
  const page = async (key) => { input.write(key); await new Promise(setImmediate); };
  function screenFromTail(tail) {
    const stream = tail.join('');
    const start = stream.lastIndexOf(alternate);
    assert.ok(start >= 0, '截断启动输出后仍应包含进入全屏的指令');
    const screen = [];
    for (const [, row, line] of stream.slice(start).matchAll(/\x1b\[(\d+);1H(.*?)\x1b\[0m\x1b\[K/gu)) {
      screen[Number(row) - 1] = plain(line);
    }
    assert.equal(screen.filter((line) => line.includes('ORDO') && line.includes('CLEAN')).length, 1);
    assert.equal(screen.filter((line) => line !== undefined).length, output.rows);
    return screen.join('\n');
  }
  try {
    for (let i = 0; i < 50; i++) await page(i % 2 ? '\x1b[6~' : '\x1b[5~');
    assert.match(screenFromTail(writes.slice(2)), /段落-66\b/u);
    for (let i = 0; i < 20; i++) await page('\x1b[5~');
    const first = screenFromTail(writes.slice(2));
    assert.match(first, /段落-1\b/u);
    assert.doesNotMatch(first, /段落-66\b/u);
    assert.match(first, /PgUp\/PgDn/u);
    const from = writes.length;
    Object.assign(output, { columns: 36, rows: 15 });
    output.emit('resize');
    await new Promise(setImmediate);
    assert.match(writes.slice(from).join(''), /\x1b\[2J/u);
    assert.match(screenFromTail(writes.slice(from)), /段落-\d+/u);
  } finally { input.end(); await terminal; }
});
