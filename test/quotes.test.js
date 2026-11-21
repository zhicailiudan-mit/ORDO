import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { openLobby } from '../src/core/lobby.js';
import { parseQuotes } from '../src/core/quotes.js';
import { createQuoteBag, createQuoteRotation } from '../src/tui/quote-bag.js';
import { plain, widthOf } from '../src/tui/layout.js';
import { driveTerminal, terminalFrame } from '../src/tui/terminal.js';
import { withWorkspace } from './workspace-fixture.js';

const preserveOrder = () => 0.999999;

test('语录库按行解析、防重复，同轮按 70/30 出牌，未选中的全局语录留待下一轮', () => {
  const global = parseQuotes('\uFEFF# 分组\r\n\r\n- Ｓａｍｅ！ | 有出处\r\n- same. | 重复条目\r\n- Without attribution\r\n说明不显示');
  assert.deepEqual(global.map(({ text, attribution }) => [text, attribution]), [['Ｓａｍｅ！', '有出处'], ['Without attribution', '']]);
  const deck = (name) => parseQuotes(Array.from({ length: 40 }, (_, i) => `- ${name} ${i}`).join('\n'));
  const bag = createQuoteBag(preserveOrder);
  bag.update({ local: deck('模块'), global: deck('全局') });
  const round = () => Array.from({ length: 57 }, () => bag.next());
  const local = (items) => items.filter(({ text }) => text.startsWith('模块'));
  const shared = (items) => items.filter(({ text }) => text.startsWith('全局')).map(({ key }) => key);
  const first = round(), second = round();
  assert.equal(new Set(first.map(({ key }) => key)).size, 57);
  assert.equal(new Set(second.map(({ key }) => key)).size, 57);
  assert.deepEqual([local(first).length, local(second).length, new Set([...shared(first), ...shared(second)]).size], [40, 40, 34]);
  bag.update({ global: parseQuotes([global[0].text, '新的！'].map((item) => `- ${item}`).join('\n')),
    local: parseQuotes('- Same! | 本地优先') });
  assert.deepEqual([bag.next().attribution, bag.next().text], ['本地优先', '新的！']);
});

test('短等待不抽牌，2 秒首播、每 10 秒换句，下一问接着抽；热刷新不回播本轮已展示', () => {
  const rotate = createQuoteRotation(preserveOrder);
  const quotes = { global: parseQuotes('- 一\n- 二\n- 三\n- 四') };
  let view = { module: 'fresh', quotes, waiting: { at: 0 } };
  const draw = (now) => rotate(view, now);
  assert.deepEqual(draw(1999), { nextAt: 2000 });
  assert.equal(draw(2000).nextAt, 12_000);
  assert.equal(draw(11_999).item.text, '一');
  assert.equal(draw(12_000).item.text, '二');
  assert.equal(draw(22_000).item.text, '三');
  view = { ...view, waiting: undefined };
  assert.deepEqual(draw(23_000), {});
  view = { ...view, quotes: { global: parseQuotes('- 一\n- 二\n- 三\n- 四\n- 新') }, waiting: { at: 24_000 } };
  assert.equal(draw(25_999).item, undefined);
  assert.equal(draw(26_000).item.text, '新');
  assert.equal(draw(36_000).item.text, '四');
});

test('/quote add 写入两种库；未自带语录的新模块静默兜底，保存后热刷新且不注入 Codex', () => withWorkspace(async (workspace) => {
  const directory = join(workspace, 'modules', 'network');
  const globalPath = join(workspace, 'global', 'quotes.md');
  const localPath = join(directory, 'quotes.md');
  await mkdir(directory);
  await writeFile(join(directory, 'module.yaml'), 'name: 计算机网络\n');
  await writeFile(join(directory, 'state.md'), 'STATUS: 就绪\n');
  let context;
  const app = await openLobby(workspace, { connect: async (options) => {
    context = options.context;
    return { async send() { return '收到'; }, async close() {} };
  } });
  try {
    await app.submit('/quote add 不写进大厅');
    assert.match(app.snapshot().notice, /--global/);
    await app.submit('/quote add --global 用来验证的全局语录 | 作者');
    assert.equal(await readFile(globalPath, 'utf8'), '- 用来验证的全局语录 | 作者\n');
    await app.submit('/use network');
    assert.equal(app.snapshot().editWarning, undefined);
    assert.deepEqual(app.snapshot().quotes.local, []);
    const rotate = createQuoteRotation(preserveOrder);
    assert.equal(rotate({ ...app.snapshot(), module: 'network', waiting: { at: 0 } }, 2000).item.text, '用来验证的全局语录');
    await app.submit('/quote add 用来验证的模块语录');
    assert.equal(await readFile(localPath, 'utf8'), '- 用来验证的模块语录\n');
    await app.submit('/quote add --global 用来验证的模块语录。 | 其他作者');
    assert.match(app.snapshot().conversation, /相同语录，未写入/);
    assert.equal(context, undefined);
    await writeFile(localPath, '- Zed 保存后的语录 | 新作者\n');
    await app.checkWorkspace();
    assert.equal(app.snapshot().quotes.local[0].text, 'Zed 保存后的语录');
    await app.submit('继续学习');
    assert.doesNotMatch(context, /Zed 保存后的语录|用来验证的全局语录/);
    await app.submit('/list');
    assert.deepEqual(app.snapshot().quotes.local, []);
  } finally { await app.shutdown(); }
}));

test('宽窄窗口按整项排底栏；语录空间不足时保留进度、时间和 Esc', () => {
  for (const columns of [27, 40, 60, 82, 105]) {
    const frame = terminalFrame({ module: 'os' }, [], 0, 0, columns, 20);
    const footer = plain(frame.lines.at(-1)).trim();
    assert.match(footer, /Enter/);
    assert.match(footer, /Ctrl\+O.*Alt\+V/);
    assert.doesNotMatch(footer, /…|·$/);
    assert.ok(frame.lines.every((line) => widthOf(line) < columns));
  }
  const view = { module: 'os', waiting: { phase: 'reasoning', at: 0, activity: '这是一个很长的实际阶段名称' } };
  const frame = terminalFrame(view, [], 0, 0, 24, 4, { now: 60_000, quote: { text: '不该出现' } });
  const screen = frame.lines.map(plain).join('\n');
  assert.match(screen, /推理.*1m 00s.*Esc 中止/);
  assert.doesNotMatch(screen, /不该出现/);
});

test('Windows 窄栏 VT 屏幕一行换三行再缩回，正式答复、输入栏不留上一帧文字', async (t) => {
  t.mock.method(Math, 'random', preserveOrder);
  let now = 1999;
  t.mock.method(performance, 'now', () => now);
  const snapshot = Array(15).fill('');
  const input = Object.assign(new PassThrough(), { setRawMode() {} });
  const output = Object.assign(new Writable({ write(chunk, _encoding, done) {
    for (const [, row, line] of chunk.toString().matchAll(/\x1b\[(\d+);1H(.*?)\x1b\[0m\x1b\[K/gu)) snapshot[Number(row) - 1] = plain(line);
    done();
  } }), { columns: 35, rows: snapshot.length });
  const quote = '这是一句较长的引文用来验证窄栏安全折行以及轮换之后怎样清除上一帧的末行。';
  let view = { module: 'os', busy: true, entries: [{ type: 'user', text: '继续阅读' }],
    waiting: { phase: 'reasoning', at: 0 }, quotes: { global: parseQuotes(`- 前一条\n- ${quote}\n- 后一条`) } };
  let update;
  const running = driveTerminal({ snapshot: () => view, listen(fn) { update = fn; return () => {}; }, async shutdown() {} },
    { input, output });
  const redraw = async (time) => { now = time; update(); await new Promise(setImmediate); return snapshot.join('\n'); };
  try {
    assert.doesNotMatch(snapshot.join('\n'), /前一条/);
    assert.match(await redraw(2000), /\| 前一条/);
    await redraw(12_000);
    const lines = snapshot.slice(snapshot.findIndex((row) => row.startsWith('| 这是一句较长')));
    assert.equal(lines.slice(0, 3).map((row) => row.slice(2)).join(''), quote);
    assert.doesNotMatch(await redraw(22_000), /前一条|上一帧|的末行/);
    assert.match(snapshot.join('\n'), /\| 后一条/);
    output.columns = 24;
    output.emit('resize');
    await new Promise(setImmediate);
    assert.doesNotMatch(snapshot.join('\n'), /后一条/);
    view = { ...view, busy: false, waiting: undefined, entries: [...view.entries, { type: 'agent', text: '正式答复' }] };
    assert.doesNotMatch(await redraw(22_100), /上一帧|后一条|Esc 中止/);
    assert.match(snapshot.join('\n'), /Codex\n正式答复[\s\S]*> /u);
  } finally { input.end(); await running; }
});
