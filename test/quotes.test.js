import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { openLobby } from '../src/core/lobby.js';
import { parseQuotes } from '../src/core/quotes.js';
import { createQuoteDraw, drawQuote } from '../src/core/quote-deck.js';
import { createWaitingQuotes } from '../src/tui/waiting-quotes.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { plain, widthOf } from '../src/tui/layout.js';
import { driveTerminal, terminalFrame } from '../src/tui/terminal.js';
import { withWorkspace } from './workspace-fixture.js';

const preserveOrder = () => 0.999999;

test('语录库按行解析、防重复，同轮按 70/30 出牌，未选中的全局语录留待下一轮', () => {
  const global = parseQuotes('\uFEFF# 分组\r\n\r\n- Ｓａｍｅ！ | 有出处\r\n- same. | 重复条目\r\n- Without attribution\r\n说明不显示');
  assert.deepEqual(global.map(({ text, attribution }) => [text, attribution]), [['Ｓａｍｅ！', '有出处'], ['Without attribution', '']]);
  const deck = (name,n) => parseQuotes(Array.from({ length: n }, (_, i) => `- ${name} ${i}`).join('\n'));
  const pools = { local: deck('模块',40), global: [...deck('全局',135), ...deck('模块',40)] };
  let seed = 9372, state;
  const random = () => (seed = (1664525*seed + 1013904223) >>> 0)/4294967296;
  const sides = {local:[],global:[]};
  for (let r = 0; r < 16; r++) {
    const keys = [];
    for (let i = 0; i < 57; i++) {
      const next = drawQuote(pools, state, random);
      const side = next.item.text.startsWith('模块') ? 'local' : 'global';
      keys.push(next.item.key); sides[side].push(next.item.key); state = next.state;
    }
    assert.equal(new Set(keys).size, 57);
    assert.equal(sides.local.length, (r+1)*40);
  }
  for (const [side, size] of [['local',40],['global',135]]) {
    for (let i = 0; i < sides[side].length; i += size) {
      const cycle = sides[side].slice(i,i+size);
      assert.equal(new Set(cycle).size,cycle.length);
    }
  }
  const same = drawQuote({local:parseQuotes('- Same! | 本地优先'), global:[global[0]]});
  assert.equal(same.item.attribution, '本地优先');
});

test('短等待不抽牌；2 秒首播、每 10 秒轮换；重复读 UI 不再抽，新增句可进入未抽牌组', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0, state;
  t.mock.method(performance, 'now', () => now);
  const published = [];
  const clock = createWaitingQuotes((_scope,pools,emit) => {
    const next = drawQuote(pools,state,preserveOrder);
    if (emit(next.item)) state = next.state;
  }, () => published.push(clock.current.text));
  const tick = async n => { now += n; t.mock.timers.tick(n); await Promise.resolve(); };
  const pools = {global:parseQuotes('- 一\n- 二\n- 三\n- 四')};
  clock.update('os',pools,now);
  await tick(1999); assert.equal(clock.current,null);
  clock.stop(); await tick(1); assert.deepEqual(published,[]);
  clock.update('os',pools,now);
  await tick(2000); assert.equal(clock.current.text,'一');
  clock.update('os',pools,2000);
  await tick(9999); assert.deepEqual(published,['一']);
  await tick(1); assert.equal(clock.current.text,'二');
  clock.stop(); assert.equal(clock.current,null);
  const updated = {global: [...pools.global, ...parseQuotes('- 新')]};
  clock.update('os',updated,now); await tick(2000);
  assert.deepEqual(published,['一','二','新']);
  clock.stop(); await tick(10000); assert.equal(published.length,3);
});

test('重新进入、重新启动、两个 ORDO 同时抽取：复用同模块剩余牌而不覆盖；大厅和模块彼此隔离', () => withWorkspace(async workspace => {
  const url = new URL('../src/core/quote-deck.js',import.meta.url).href;
  const pools = {global: Array.from({length:24}, (_, i) => ({key:String(i),text:String(i)}))};
  const script = `import {createQuoteDraw} from ${JSON.stringify(url)};
    const draw = createQuoteDraw(process.argv[1],()=>0.999999);
    const results = [];
    for(let i=0; i<12; i++) await draw('os', ${JSON.stringify(pools)}, item => results.push(item.key));
    console.log(JSON.stringify(results));`;
  const run = () => promisify(execFile)(process.execPath,['--input-type=module','-e',script,workspace]);
  const both = await Promise.all([run(),run()]);
  assert.equal(new Set(both.flatMap(r=>JSON.parse(r.stdout))).size,24);
  const draw = createQuoteDraw(workspace,preserveOrder);
  let displayed;
  const accept = q => {displayed = q.key; return true;};
  await draw(null,pools,accept); assert.equal(displayed,'0');
  await draw('ops',pools,accept); assert.equal(displayed,'0');
  await draw('os',pools,() => false); // stale turn cannot advance its saved cursor
  await draw(null,pools,accept); assert.equal(displayed,'1');
  await createQuoteDraw(workspace,preserveOrder)('ops',pools,accept); assert.equal(displayed,'1');
  // Empty cache after removing it or malformed cached JSON may start a new cycle, without affecting chat.
  await writeFile(join(workspace,'.tmp','ordo-quote-decks.json'),'incomplete');
  await createQuoteDraw(workspace,preserveOrder)('ops',pools,accept); assert.equal(displayed,'0');
}));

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
    assert.equal(drawQuote(app.snapshot().quotes).item.text, '用来验证的全局语录');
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
    waiting: { phase: 'reasoning', at: 0 }, waitingQuote: null };
  let update;
  const running = driveTerminal({ snapshot: () => view, listen(fn) { update = fn; return () => {}; }, async shutdown() {} },
    { input, output });
  const redraw = async (time) => { now = time; update(); await new Promise(setImmediate); return snapshot.join('\n'); };
  try {
    assert.doesNotMatch(snapshot.join('\n'), /前一条/);
    view.waitingQuote = { text:'前一条' };
    assert.match(await redraw(2000), /\| 前一条/);
    view.waitingQuote = { text:quote };
    await redraw(12_000);
    const lines = snapshot.slice(snapshot.findIndex((row) => row.startsWith('| 这是一句较长')));
    assert.equal(lines.slice(0, 3).map((row) => row.slice(2)).join(''), quote);
    view.waitingQuote = { text:'后一条' };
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
