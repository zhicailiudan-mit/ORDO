import { stewardReply } from './steward-fixture.js';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import test from 'node:test';
import { openCodexSession, turnInterrupted } from '../src/adapters/codex-session.js';
import { openLobby } from '../src/core/lobby.js';
import { driveTerminal, terminalFrame } from '../src/tui/terminal.js';
import { elapsedTime } from '../src/tui/frame.js';
import { plain, widthOf, windowOf } from '../src/tui/layout.js';
import { renderText } from '../src/tui/markdown.js';
import { createPresenter } from '../src/tui/presenter.js';
import { withWorkspace } from './workspace-fixture.js';

const offline = { connect: () => assert.fail('Incident 操作不应调用 Codex') };

test('显式记债、只在 ops 用回执结案；关闭一条债务不会误清其它债务', () => withWorkspace(async (workspace) => {
  const index = join(workspace, 'global', 'incidents.json');
  const read = async () => JSON.parse(await readFile(index, 'utf8'));
  await writeFile(index, '[]\n');
  const lobby = await openLobby(workspace, offline);
  assert.match(lobby.snapshot().header, /HYGIENE: CLEAN$/);
  await lobby.submit('/incident add 校验启动链路');
  const [first] = await read();
  assert.match(first.id, /^INC-[A-F0-9]{8}$/);
  assert.equal(first.description, '校验启动链路');
  assert.match(lobby.snapshot().header, /EXPLORE.*DIRTY \(1\)$/);
  assert.ok(lobby.snapshot().body.includes(first.id));
  await lobby.shutdown();

  const resumed = await openLobby(workspace, offline);
  assert.match(resumed.snapshot().header, /DIRTY \(1\)$/);
  const evidence = join(workspace, 'modules', 'ops', 'evidence');
  const proof = '命令：npm.cmd test\n结果：PASS\n';
  await mkdir(evidence);
  await writeFile(join(evidence, 'proof one.txt'), proof);
  await writeFile(join(evidence, 'empty.txt'), '  \n');
  await resumed.submit(`/incident close ${first.id} proof one.txt`);
  assert.match(resumed.snapshot().body, /先用 \/use ops/);
  assert.deepEqual(await read(), [first]);
  await resumed.submit('/use ops');
  assert.match(resumed.snapshot().header, /MODE: GATE.*DIRTY \(1\)$/);
  assert.match(resumed.snapshot().body, /校验启动链路/);
  for (const [name, message] of [
    ['missing.txt', /未找到回执/],
    ['empty.txt', /非空/],
    ['../state.md', /不要传入目录或外部路径/],
  ]) {
    await resumed.submit(`/incident close ${first.id} ${name}`);
    assert.match(resumed.snapshot().body, message);
    assert.deepEqual(await read(), [first]);
  }
  await resumed.submit('/incident add 核对终端退出');
  const [, second] = await read();
  assert.match(resumed.snapshot().header, /MODE: GATE.*DIRTY \(2\)$/);
  await resumed.submit(`/incident close ${first.id.toLowerCase()} proof one.txt`);
  let [closed, stillOpen] = await read();
  assert.equal(closed.id, first.id);
  assert.equal(closed.status, 'closed');
  assert.equal(closed.history.at(-1).receipt, 'proof one.txt');
  assert.deepEqual(stillOpen, second);
  assert.match(resumed.snapshot().header, /MODE: GATE.*DIRTY \(1\)$/);
  assert.match(resumed.snapshot().body, /回执：ops\/evidence\/proof one\.txt/);
  await resumed.submit(`/incident close ${second.id} proof one.txt`);
  assert.match(resumed.snapshot().header, /MODE: EXPLORE.*HYGIENE: CLEAN$/);
  assert.deepEqual((await read()).map(({ id, status }) => [id, status]), [[first.id, 'closed'], [second.id, 'closed']]);
  assert.equal(await readFile(join(evidence, 'proof one.txt'), 'utf8'), proof);
  assert.ok(!(await readdir(join(workspace, 'global'))).some((file) => file.endsWith('.tmp')));
  await resumed.shutdown();
}, 'ordo-m4-'));

test('保留原有字符串债务；外链回执和坏索引都不能被当作通过', () => withWorkspace(async (workspace) => {
  const index = join(workspace, 'global', 'incidents.json');
  const original = await readFile(index, 'utf8');
  const lobby = await openLobby(workspace, offline);
  assert.match(lobby.snapshot().body, /LEGACY-1.*INCIDENT_BODY_NOT_IN_CONTEXT/);
  const external = join(workspace, 'outside-receipts');
  await mkdir(external);
  await writeFile(join(external, 'proof.txt'), 'PASS');
  await symlink(external, join(workspace, 'modules', 'ops', 'evidence'), 'junction');
  await lobby.submit('/use ops');
  await lobby.submit('/incident close LEGACY-1 proof.txt');
  assert.match(lobby.snapshot().body, /普通文件/);
  assert.equal(await readFile(index, 'utf8'), original);
  await writeFile(index, '{坏索引');
  await lobby.submit('/incident add 不得覆盖旧索引');
  assert.match(lobby.snapshot().body, /读取 incidents\.json 失败/);
  assert.equal(await readFile(index, 'utf8'), '{坏索引');
  await lobby.shutdown();
}, 'ordo-m4-'));

test('CLEAN/DIRTY 字雕错位恰好两列，按可用空间展开双栏、竖排或降级', () => {
  const view = {
    home: true, module: 'lobby', mode: 'EXPLORE', count: 0,
    modules: [{ id: 'os', name: '操作系统', status: 'STATUS: 中英Ａ混排' }],
    focus: ['先读调度器', '验证 kernel/swtch.S', '记录实际结果'],
  };
  const frame = (size, data = view, now = 0) => terminalFrame(data, [], 0, Infinity, ...size, { now }).lines;
  const full = frame([120, 32]).map(plain);
  assert.match(full[0], /ORDO  lobby +• HYGIENE CLEAN$/u);
  assert.match(full.join('\n'), /• 0 open incidents · 实时嗅探已挂载/u);
  const axis = full.filter((line) => line.includes('│')).map((line) => widthOf(line.slice(0, line.indexOf('│'))));
  assert.ok(axis.length >= 4);
  assert.equal(new Set(axis).size, 1);
  const dirty = { ...view, count: 1, incidents: [{ description: '代理重复故障未复查' }] };
  const torn = frame([120, 32], dirty).map(plain);
  assert.equal(
    torn.find((row) => row.includes('▀█████▀')).indexOf('▀'),
    full.find((row) => row.includes('▀█████▀')).indexOf('▀') + 2,
  );
  assert.match(torn.join('\n'), /! FAULT[\s\S]*▪ DIRTY \(1\)\s+ENTER ops TO RESOLVE[\s\S]*代理重复故障未复查/u);
  assert.notDeepEqual(frame([120, 32], dirty, 0), frame([120, 32], dirty, 2000));
  assert.deepEqual(frame([120, 32], dirty, 0).map(plain), frame([120, 32], dirty, 2000).map(plain));
  for (const size of [[70, 28], [82, 24], [95, 26], [120, 26]]) {
    const expected = frame(size).map(plain).join('\n');
    assert.match(expected, /▄█████▄[\s\S]*┼─────┴[\s\S]*ORDER · HARNESS · HYGIENE/u);
    assert.doesNotMatch(expected, /O R D O/u);
  }
  for (const size of [[40, 24], [120, 15], [32, 12], [82, 18]]) {
    const compact = frame(size).map(plain);
    assert.match(compact.join('\n'), /MODULES  \(1\)/);
    if (size[0] <= 56) assert.match(compact[2], /^MODULES  \(1\)/);
    else assert.match(compact.join('\n'), /O R D O[\s\S]*MODULES  \(1\)/);
    assert.doesNotMatch(compact.join('\n'), /▄█████▄/u);
    assert.ok(compact.every((line) => widthOf(line) < size[0]));
  }
  const narrow = frame([95, 26]).map(plain).join('\n');
  assert.match(narrow, /▄█████▄/u);
  assert.doesNotMatch(narrow, /│/u);
  assert.match(frame([96, 26]).map(plain).join('\n'), /MODULES  \(1\).*│  FOCUS/u);
  assert.match(full.at(-2), /› $/u);
});

test('等待读秒不含小数，按 Esc 中止，回复保留实际耗时', { timeout: 3_000 }, async () => {
  const input = Object.assign(new PassThrough(), { setRawMode() {} });
  const pulse = Promise.withResolvers();
  const first = Promise.withResolvers();
  const interrupted = Promise.withResolvers();
  let recording = [];
  const output = Object.assign(new Writable({
    write(chunk, _encoding, done) {
      const data = chunk.toString();
      recording.push(data);
      if (data.includes('38;2;240;240;236m▪')) first.resolve(data);
      if (data.includes('38;2;94;94;88m▪')) pulse.resolve(data);
      done();
    },
  }), { columns: 80, rows: 24 });
  let view = { module: 'os', entries: [{ type: 'user', text: '试验对话' }],
    busy: true, waiting: { phase: 'reasoning', at: performance.now() } };
  let listener;
  const terminal = driveTerminal({
    snapshot: () => view,
    listen(next) { listener = next; return () => {}; },
    interrupt: interrupted.resolve,
    async shutdown() {},
  }, { input, output });
  try {
    const label = /▪ 02\/03  codex reasoning/u;
    assert.match(plain(await first.promise), label);
    const tick = await pulse.promise;
    assert.match(plain(tick), label);
    assert.match(plain(tick), /1s  Esc 中止/u);
    assert.doesNotMatch(tick, /试验对话|›|\x1b\[2J|\d+\.\d+s|38;2;56;189;248/u);
    input.write('\x1b');
    await interrupted.promise;
    recording = [];
    view = { ...view, busy: false, waiting: undefined,
      entries: [...view.entries, { type: 'agent', text: '正式答复', elapsed: 4100 }] };
    listener();
    await new Promise(setImmediate);
    assert.match(plain(recording.join('')), /Codex  ·  4s[\s\S]*正式答复/u);
    assert.doesNotMatch(recording.join(''), /░|\x1b\[2J/u);
  } finally {
    input.end();
    await terminal;
  }
});

test('耗时在 60 秒和一小时处进位；停滞文案不冒充工具进展', () => {
  assert.deepEqual([59_999, 60_000, 446_100, 3_600_000, 7_389_000].map(elapsedTime),
    ['59s', '1m 00s', '7m 26s', '1h 00m 00s', '2h 03m 09s']);
  const view = { module: 'os', waiting: { phase: 'reasoning', at: 0, lastEvent: 445_000, activity: '联网检索' } };
  const frame = (now) => terminalFrame(view, [], 0, 0, 90, 24, { now }).lines.map(plain).join('\n');
  assert.match(frame(446_100), /联网检索 +7m 26s  Esc 中止/u);
  assert.match(frame(550_000), /近期未收到进展 · Esc 中止/u);
});

test('/model 实际选择模型及强度，下一轮在同一模块使用，回复标注实际型号', () => withWorkspace(async (workspace) => {
  const defaults = { model: 'current-model', effort: 'xhigh' };
  const calls = [];
  let connections = 0;
  const presenter = await createPresenter(workspace, {
    async discover() {
      return { settings: defaults, models: [
        { model: 'current-model' },
        { model: 'fast-model', defaultReasoningEffort: 'medium',
          supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }] },
      ] };
    },
    async connect() {
      connections++;
      return { settings: defaults, async send(_, delta, options) {
        calls.push([options.model, options.effort]);
        options.onProgress({ model: 'resolved-model' });
        delta('答复');
        return '答复';
      }, async close() {} };
    },
  });
  try {
    await presenter.submit('/use os');
    await presenter.submit('保留之前的对话');
    await presenter.submit('/model');
    const screen = () => terminalFrame(presenter.snapshot(), [], 0, 0, 90, 24).lines.map(plain).join('\n');
    assert.match(screen(), /选择模型.*current-model \/ xhigh/u);
    presenter.modelKey('down');
    presenter.modelKey('enter');
    assert.match(screen(), /推理强度.*fast-model/u);
    presenter.modelKey('up');
    presenter.modelKey('enter');
    assert.match(screen(), /os · EXPLORE.*fast-model \/ low/u);
    await presenter.submit('下一轮');
    assert.deepEqual(calls, [[undefined, undefined], ['fast-model', 'low']]);
    assert.equal(connections, 1);
    assert.match(screen(), /保留之前的对话[\s\S]*resolved-model[\s\S]*下一轮/u);
    assert.ok(presenter.snapshot().entries.some(({ modelSettings }) => modelSettings?.model === 'resolved-model'));
  } finally {
    await presenter.shutdown();
  }
}));

test('App Server 转发真实工具事件及模型覆盖，Esc 请求中止确认后仍使用同一线程', async () => {
  let event, starts = 0;
  const progress = [];
  const calls = [];
  const session = await openCodexSession({ directory: 'test', context: '' }, async (_dir, callback) => {
    event = (name, details) => callback(name, { threadId: 'thread', ...details });
    return { async request(method, params) {
      calls.push([method, params]);
      if (method === 'thread/start') return { thread: { id: 'thread', path: null }, model: 'old', reasoningEffort: 'xhigh' };
      if (method === 'turn/start') {
        starts++;
        event('turn/started', { turn: { id: String(starts) } });
        return { turn: { id: String(starts) } };
      }
      if (method === 'turn/interrupt') event('turn/completed', { turn: { id: params.turnId, status: 'interrupted' } });
      return {};
    }, async close() {} };
  });
  try {
    const first = session.send('输入', undefined, { model: 'new', effort: 'low', onProgress: p => progress.push(p) });
    event('item/started', { turnId: '1', item: { id: 'w', type: 'webSearch' } });
    event('error', { turnId: '1', willRetry: true });
    assert.deepEqual(progress.slice(-2), [{ activity: '联网检索' }, { activity: '连接重试' }]);
    assert.equal(session.interrupt(), true);
    await assert.rejects(first, { code: turnInterrupted });
    const second = session.send('继续');
    event('item/completed', { turnId: '2', item: { type: 'agentMessage', id: 'a', text: '继续成功' } });
    event('turn/completed', { turn: { id: '2', status: 'completed' } });
    assert.equal(await second, '继续成功');
    const [, start] = calls.find(([method]) => method === 'turn/start');
    assert.deepEqual([start.model, start.effort, start.threadId], ['new', 'low', 'thread']);
    assert.deepEqual(calls.find(([method]) => method === 'turn/interrupt')?.[1], { threadId: 'thread', turnId: '1' });
  } finally {
    await session.close();
  }
});

test('Ctrl+O 换行、CRLF 粘贴不发送，方向键回改后作为整条消息提交', async () => {
  const input = Object.assign(new PassThrough(), { setRawMode() {} });
  let painting = '';
  const output = Object.assign(new Writable({ write(chunk, _enc, done) {
    painting += chunk;
    done();
  } }), { columns: 78, rows: 24 });
  const view = { module: 'os', entries: [] };
  const sent = [];
  const terminal = driveTerminal({
    snapshot: () => view, listen: () => () => {},
    async submit(value) { sent.push(value); }, async shutdown() {},
  }, { input, output });
  try {
    input.write('首行\x0f第二行\x1b[200~\r\n第三行\n第四行\x1b[201~');
    await new Promise(setImmediate);
    assert.deepEqual(sent, []);
    assert.match(plain(painting), /› 首行\s*│ 第二行\s*│ 第三行\s*│ 第四行/u);
    input.write('\x1b[A\x1b[F!\r');
    await new Promise(setImmediate);
    assert.deepEqual(sent, ['首行\n第二行\n第三行!\n第四行']);
  } finally {
    input.end();
    await terminal;
  }
});

test('窗口收窄再放大时切换大厅布局，不丢输入或重进会话', async () => {
  const input = Object.assign(new PassThrough(), { setRawMode() {} });
  let painting = '';
  const output = Object.assign(new Writable({ write(chunk, _enc, done) {
    painting += chunk;
    done();
  } }), { columns: 120, rows: 32 });
  const view = { home: true, module: 'lobby', mode: 'EXPLORE', count: 0 };
  const terminal = driveTerminal({
    snapshot: () => view,
    listen: () => () => {},
    submit: () => assert.fail('缩放不应提交输入'),
    async shutdown() {},
  }, { input, output });
  try {
    input.write('draft');
    await new Promise(setImmediate);
    assert.match(plain(painting), /› draft/u);
    painting = '';
    Object.assign(output, { columns: 78, rows: 28 });
    output.emit('resize');
    await new Promise(setImmediate);
    assert.match(plain(painting), /▄█████▄[\s\S]*› draft/u);
    painting = '';
    Object.assign(output, { columns: 44, rows: 34 });
    output.emit('resize');
    await new Promise(setImmediate);
    assert.match(plain(painting), /ORDO.*CLEAN[\s\S]*MODULES  \(0\)[\s\S]*> draft/u);
    assert.doesNotMatch(plain(painting), /▄█████▄|[─│]/u);
    painting = '';
    Object.assign(output, { rows: 8 });
    output.emit('resize');
    await new Promise(setImmediate);
    assert.match(plain(painting), /MODULES  \(0\)[\s\S]*> draft/u);
    painting = '';
    Object.assign(output, { columns: 120, rows: 32 });
    output.emit('resize');
    await new Promise(setImmediate);
    assert.match(plain(painting), /▄█████▄[\s\S]*› draft/u);
  } finally {
    input.end();
    await terminal;
  }
});

test('滚轮可上下翻历史，拆包的鼠标事件不会污染输入或触发审批', async () => {
  const input = Object.assign(new PassThrough(), { setRawMode() {} });
  let painting = '';
  const output = Object.assign(new Writable({ write(chunk, _enc, done) {
    painting += chunk;
    done();
  } }), { columns: 80, rows: 16 });
  let view = { module: 'os', body: Array.from({ length: 20 }, (_, i) => `HISTORY-${i + 1}`).join('\n') };
  let listener;
  const submitted = [];
  const terminal = driveTerminal({
    snapshot: () => view,
    listen(next) { listener = next; return () => {}; },
    async submit(value) { submitted.push(value); },
    async shutdown() {},
  }, { input, output });
  const flush = () => new Promise(setImmediate);
  try {
    assert.match(painting, /\x1b\[\?1002h\x1b\[\?1006h/u);
    assert.match(plain(painting), /HISTORY-20/u);
    painting = '';
    const draft = Buffer.from('中', 'utf8');
    input.write(draft.subarray(0, 1));
    input.write(Buffer.concat([draft.subarray(1), Buffer.from('\x1b[')]));
    input.write('<64;30;');
    input.write('8M草稿');
    await flush();
    assert.match(plain(painting), /HISTORY-7/u);
    assert.match(plain(painting), /› 中草稿/u);
    assert.doesNotMatch(plain(painting), /HISTORY-20|64;30;8M/u);
    painting = '';
    input.write('\x1b[<0;30;8M\x1b[<0;30;8m\x1b[<65;30;8M');
    await flush();
    assert.match(plain(painting), /HISTORY-20/u);
    input.write('\r');
    await flush();
    assert.deepEqual(submitted, ['中草稿']);

    view = { module: 'os', approval: true, body: view.body };
    listener();
    await flush();
    input.write('\x1b[<65;30;8M\x1b[200~y\x1b[201~');
    await flush();
    assert.deepEqual(submitted, ['中草稿']);
    input.write('n');
    await flush();
    assert.deepEqual(submitted, ['中草稿', 'n']);
  } finally {
    input.end();
    await terminal;
  }
  assert.match(painting, /\x1b\[\?1006l\x1b\[\?1002l/u);
});

test('TUI 只观察挂载和 Codex，显示已记账告警及现有审批而不重解协议', () => withWorkspace(async (workspace) => {
  const original = await readFile(join(workspace, 'modules/os/state.md'), 'utf8');
  await writeFile(join(workspace, 'global/incidents.json'), '[]');
  await writeFile(join(workspace, 'global/focus.md'), '# 标题\n\n- 读调度器\n<!-- 注释 -->\n二\n三\n不显示');
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let connections = 0;
  const reply = '**回复**\n\nCodex: 这行也是正文。\n\n系统：卫生提醒 INC-EXAMPLE · 这只是引用';
  const presenter = await createPresenter(workspace, { async connect() {
    connections++;
    return { async send(_text, delta, options) {
      if (options?.outputSchema) {
        return JSON.stringify({ state: 'STATUS: 已完成调度追踪', memory: null, skills: [], hygiene: { incidents: [], sample: null } });
      }
      entered.resolve();
      await release.promise;
      const final = reply;
      delta(final);
      return final;
    }, steward:()=>stewardReply({hygiene:{flags:['反复手动重连且没有复查计划'],reopens:[]}}), async close() {} };
  } });
  const phases = new Set();
  presenter.listen(() => phases.add(presenter.snapshot().waiting?.phase));
  const screen = (columns = 100) => terminalFrame(presenter.snapshot(), [], 0, Infinity, columns, 40).lines.map(plain).join('\n');
  try {
    assert.deepEqual(presenter.snapshot().focus, ['读调度器', '二', '三']);
    await presenter.submit('2');
    assert.equal(connections, 0);
    assert.match(screen(), /os  ·  操作系统[\s\S]*状态  ORDO_M1_CONTEXT_OK[\s\S]*开局  Enter 续播断点/u);
    assert.doesNotMatch(screen(), /MODULES/u);
    const turn = presenter.submit('查调度器');
    await entered.promise;
    assert.equal(presenter.snapshot().waiting.phase, 'reasoning');
    assert.match(screen(), /┃ 查调度器\n *\n *▪ 02\/03  codex reasoning/u);
    release.resolve();
    await turn;
    assert.ok(phases.has('mounting') && phases.has('checking'));
    assert.deepEqual(presenter.snapshot().entries.map(({ type }) => type), ['user', 'agent', 'alert']);
    assert.match(screen(), /Codex: 这行也是正文。[\s\S]*系统：卫生提醒 INC-EXAMPLE[\s\S]*┃ HYGIENE · INC-/u);
    assert.match(screen(), /▪ HYGIENE DIRTY \(1\)/u);
    assert.doesNotMatch(screen(), /\[\[HYGIENE_FLAG|checking hygiene/u);
    await presenter.submit('/close review');
    assert.match(screen(), /原文：[\s\S]*拟写：[\s\S]*\[y\] 写入  ·  \[n\] 丢弃/u);
    assert.equal(await readFile(join(workspace, 'modules/os/state.md'), 'utf8'), original);
    await presenter.submit('n');
    assert.match(screen(), /已丢弃归档草案[\s\S]*MODULES  \(2\)/u);
    await presenter.submit('/use ops');
    assert.match(screen(), /ops · GATE[\s\S]*▪ GATE · 1 OPEN DEBT[\s\S]*回执文件/u);
  } finally {
    release.resolve();
    await presenter.shutdown();
  }
}));

test('座舱以真实资料在 96 列做双栏、95 列竖排，ops 区分债务来源及朱红告警', () => withWorkspace(async (workspace) => {
  const state = join(workspace, 'modules/os/state.md');
  const then = Date.now() / 1000 - 2.25 * 86400;
  await writeFile(state, 'STATUS: 读完调度入口\n\n## 断点\n- 下一步：核对 swtch.S\n已确认恢复点。\n第四行不展示\n');
  await utimes(state, then, then);
  await writeFile(join(workspace, 'modules/os/memory.md'), '# 记忆\n\n- 最早记录\n- 核对调用栈\n  和现场寄存器\n- 新的纠偏\n');
  await writeFile(join(workspace, 'modules/os/evidence/trace.txt'), '回执');
  await mkdir(join(workspace, 'modules/os/evidence/not-a-file'));
  await writeFile(join(workspace, 'global/incidents.json'), JSON.stringify([
    { id: 'INC-1', description: '反复绕过代理错误', source: 'auto' },
    { id: 'INC-2', description: '补齐终端复查', source: 'manual' },
    { id: 'INC-3', description: '已驳回内容', status: 'dismissed', dismissal: { reason: '误报' } },
  ]));
  await assert.rejects(createPresenter(workspace, { initialModule: 'xv6', ...offline }), /没有模块.*ops、os/);
  const presenter = await createPresenter(workspace, { initialModule: 'os', ...offline });
  const screen = (columns) => terminalFrame(presenter.snapshot(), [], 0, Infinity, columns, 46).lines.map(plain);
  try {
    assert.equal(presenter.snapshot().module, 'os');
    const wide = screen(96);
    assert.match(wide.join('\n'), /os  ·  操作系统 +state · 2d ago[\s\S]*状态  读完调度入口.*│  CONTEXT/);
    assert.match(wide.join('\n'), /state\.md \(6 lines · 2d ago\)[\s\S]*memory\.md \(3 条\)/);
    assert.match(wide.join('\n'), /新的纠偏[\s\S]*核对调用栈 和现场寄存器/);
    assert.match(wide.join('\n'), /\[trace\][\s\S]*D:\\Kernel Labs\\xv6[\s\S]*2 份回执/);
    assert.doesNotMatch(wide.join('\n'), /最早记录|第四行不展示|MODULES/);
    const separators = wide.filter((line) => line.includes('│')).map((line) => widthOf(line.split('│')[0]));
    assert.ok(separators.length >= 4 && new Set(separators).size === 1);
    const narrow = screen(95).join('\n');
    assert.match(narrow, /状态[\s\S]*续接[\s\S]*雷区[\s\S]*挂载[\s\S]*开局/);
    assert.doesNotMatch(narrow, /│/);
    await presenter.submit('/use ops');
    const ops = screen(96).join('\n');
    assert.match(ops, /▪ GATE · 2 OPEN DEBT[\s\S]*INC-1 · auto[\s\S]*INC-2 · manual[\s\S]*闸门[\s\S]*ops\/evidence\//);
    assert.doesNotMatch(ops, /已驳回内容|状态  |memory\.md/);
    assert.match(terminalFrame(presenter.snapshot(), [], 0, Infinity, 96, 46).lines.join(''), /38;2;229;72;77m▪ GATE/);
  } finally { await presenter.shutdown(); }
}));

test('QUICK START 保留首问门槛，首问与 @直达各只发送一次；/brief 不重置对话', () => withWorkspace(async (workspace) => {
  const questions = [], edits = [];
  const first = Promise.withResolvers();
  const release = Promise.withResolvers();
  let sockets = 0;
  const options = { async connect() {
    sockets++;
    return { async send(text, delta) {
      questions.push(text);
      if (text.includes('检查新断点')) { first.resolve(); await release.promise; }
      delta('回到现场。');
      return '回到现场。';
    }, async refreshContext() {}, async close() {} };
  }, async open(target) {
    edits.push(target);
  } };
  const presenter = await createPresenter(workspace, { ...options, initialModule: 'os' });
  try {
    assert.equal(sockets, 0);
    assert.equal(presenter.snapshot().quickStart, true);
    await presenter.quickKey('2');
    assert.deepEqual(edits[0].paths, [join(workspace, 'modules/os/notes.md')]);
    assert.equal(presenter.snapshot().quickStart, true);
    assert.equal(questions.length, 0);
    await writeFile(join(workspace, 'modules/os/state.md'), 'STATUS: 已推进\n- 下一步：检查新断点。\n');
    const turn = presenter.quickKey('enter');
    await first.promise;
    const queued = presenter.submit('/brief');
    assert.ok(queued);
    release.resolve();
    await turn;
    await queued;
    assert.match(questions[0], /state\.md.*检查新断点/);
    assert.equal(presenter.snapshot().entries[0].text, '从当前断点续播');
    assert.equal(presenter.snapshot().quickStart, false);
    assert.deepEqual(presenter.snapshot().entries.map(({ type }) => type), ['user', 'agent', 'cockpit']);
    await presenter.submit('1');
    assert.equal(questions[1], '1');
    assert.equal(sockets, 1);
    await presenter.submit('/list');
    await presenter.submit('@os 核对 swtch.S 的第二次调度');
    assert.equal(questions[2], '核对 swtch.S 的第二次调度');
    assert.equal(presenter.snapshot().entries.at(-2).text, questions[2]);
    await presenter.submit('/use ops');
    await presenter.submit('/list');
    await presenter.submit('2');
    await presenter.quickKey('1');
    assert.match(questions[3], /skills\/trace\.md/);
    assert.equal(presenter.snapshot().entries[0].text, '使用 [trace]');
    await presenter.submit('/use ops');
    await presenter.quickKey('enter');
    assert.match(questions[4], /LEGACY-1 · INCIDENT_BODY_NOT_IN_CONTEXT/);
    assert.match(presenter.snapshot().entries[0].text, /^继续处理 LEGACY-1/u);
    await presenter.submit('/use os');
    await presenter.submit('/use ops');
    await presenter.quickKey('1');
    assert.match(questions[5], /梳理本模块的学习起点/);
    assert.equal(presenter.snapshot().entries[0].text, '梳理本模块学习起点');
    assert.equal(questions.length, 6);
  } finally { release.resolve(); await presenter.shutdown(); }

  const fromCli = await createPresenter(workspace, { ...options, initialModule: 'os' });
  const input = Object.assign(new PassThrough(), { setRawMode() {} });
  const output = Object.assign(new PassThrough(), { columns: 100, rows: 30 });
  let wire = '';
  output.on('data', (chunk) => { wire += chunk; });
  const terminal = driveTerminal(fromCli, { input, output, firstQuestion: '/brief 这个字符串是什么意思？' });
  try {
    for (let i = 0; i < 100 && !fromCli.snapshot().entries.some(({ type }) => type === 'agent'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(questions[6], '/brief 这个字符串是什么意思？');
    assert.equal(questions.length, 7);
    assert.match(plain(wire), /os  ·  操作系统[\s\S]*┃ \/brief 这个字符串是什么意思/);
    assert.doesNotMatch(plain(wire), /MODULES|lobby/);
  } finally {
    input.write('\x03');
    await terminal;
  }
}));

test('对话代码、列表和英文标识完整，无行内底色补丁，翻阅时不跳回末尾', () => {
  const body = '**加粗** 后面说明，先查 `kernel/swtch.S` 和 forkret()。\n\n' +
    '1. 第一步先对齐调用栈，包括所有中间状态与寄存器。\n```asm\n    mv a0, a1\n```';
  const rendered = renderText(body, 26);
  assert.match(rendered.join(''), /4;38;2;226;221;210mkernel\/swtch\.S/u);
  assert.doesNotMatch(rendered.join(''), /48;2;/u);
  const lines = rendered.map(plain);
  assert.ok(lines.some((line) => line.includes('forkret()')));
  assert.ok(lines.some((line) => line.startsWith('─ asm ')));
  assert.ok(lines.includes('│     mv a0, a1'));
  assert.ok(lines.some((line) => line.startsWith('   状态') || line.startsWith('   ')));
  const view = { module: 'os', entries: [{ type: 'agent', text: body, elapsed: 4100 }] };
  const screen = (data, scroll = 0, previousLength) =>
    terminalFrame(data, [], 0, scroll, 31, 18, { now: 4100, previousLength });
  const long = { ...view, entries: [...view.entries, { type: 'agent', text: '早先的记录\n'.repeat(40) }] };
  const before = screen(long, 25);
  const after = screen({ ...long, entries: [...long.entries, { type: 'user', text: '最新的输入' }] }, before.offset, before.length);
  assert.deepEqual(after.lines, before.lines);
});

test('标题与两列缩进建立层级，路径下划线突出且无底色补丁，表格和长网址不打断阅读', () => {
  const body = [
    '先说结论。',
    '### 下一步读哪里',
    '比较 kernel/proc.c、Makefile 和 v6.12，确认不需要重新看启动链。',
    '**追 `D:\\Course Files\\proc.c` 的切换点**。',
    '',
    '#### 设计对照',
    '| 问题 | 值得看的设计 | 资料 |',
    '| --- | --- | --- |',
    '| **谁有地址空间？** | Linux 线程可以共享地址空间 | [Linux 源码](https://github.com/torvalds/linux/blob/v6.12/kernel/fork.c#L100) |',
    '| 调度谁？ | CPU 选的是线程 | [clone(2)](https://example.org/clone.2.html) |',
  ].join('\n');
  const rendered = renderText(body, 40);
  const text = rendered.map(plain).join('\n');
  assert.match(text, /结论。\n\n下一步读哪里\n  比较/u);
  const firstSection = text.split('下一步读哪里\n')[1].split('设计对照')[0];
  assert.ok(firstSection.split('\n').filter(Boolean).every((line) => line.startsWith('  ')));
  assert.match(rendered.find((row) => plain(row) === '下一步读哪里'), /\x1b\[1;38;2;240;240;236m/u);
  for (const filename of ['kernel/proc.c', 'Makefile']) {
    assert.ok(rendered.join('').includes('4;38;2;226;221;210m' + filename));
  }
  assert.ok(rendered.join('').includes('1;4;38;2;226;221;210mD:\\Course Files\\proc.c'));
  assert.doesNotMatch(rendered.join(''), /48;2;/u);
  assert.match(text, /设计对照\n  · 谁有地址空间？\n    值得看的设计：Linux[\s\S]*资料：Linux 源码 ↗\n\n  · 调度谁？/u);
  assert.match(text, /clone\(2\) ↗/u);
  assert.doesNotMatch(text, /\|---|###|https:\/\/|\[Linux 源码\]|\x1b/u);
});

test('C 语法着色保留行号与跨行注释，长签名在窄窗完整续行', () => {
  const body = [
    '~~~c',
    '1101  static struct task_struct *dup_task_struct(struct task_struct *orig, int node)',
    '1102  {',
    '1103      /* 整段注释',
    '1104         if (not_code) */',
    '1105      return alloc_task_struct_node(4, "ok");',
    '1106  }',
    '~~~',
  ].join('\n');
  const wide = renderText(body, 94);
  assert.deepEqual(wide.map(plain).slice(1, -1), body.split('\n').slice(1, -1).map((row) => '│ ' + row));
  const raw = wide.join('\n');
  assert.match(raw, /38;2;94;94;88m1101/u);
  assert.match(raw, /1;38;2;240;240;236mstatic/u);
  assert.match(raw, /38;2;214;199;178mint/u);
  assert.match(raw, /38;2;214;199;178mtask_struct/u);
  assert.match(raw, /38;2;221;220;213mdup_task_struct/u);
  assert.match(raw, /38;2;107;107;101m +if \(not_code\) \*\//u);
  assert.match(raw, /38;2;212;163;115m4/u);
  assert.match(raw, /38;2;154;181;154m"ok"/u);
  const narrow = renderText(body, 31);
  const lines = narrow.map(plain);
  assert.ok(narrow.every((line) => widthOf(line) <= 31));
  const signature = lines.slice(1, lines.findIndex((line) => line.startsWith('│ 1102')))
    .map((line) => line.replace(/^│ (?:↳ )?/u, '')).join('');
  assert.equal(signature, body.split('\n')[1]);
  assert.ok(lines.some((line) => line.includes('dup_task_struct')));
  assert.equal(lines.join('').match(/1101/gu).length, 1);
  assert.ok(lines.some((line) => line.startsWith('│ ↳ ')));
});

test('text 围栏、长路径与普通文本缩窗不截尾，放宽会恢复可用行宽', () => {
  const text = '  SUMMARY:中文🙂/alpha/beta/' + 'Z'.repeat(57) + 'KEEP_TAIL';
  const path = 'D:\\Study\\' + 'q'.repeat(48) + '\\finish.c';
  const body = '~~~text\n' + text + '\n~~~\n\n路径： `' + path + '`\n最后：' + 'W'.repeat(33) + 'END';
  const view = { module: 'os', entries: [{ type: 'agent', text: body }] };
  const screen = (cols) => terminalFrame(view, [], 0, Infinity, cols, 42);
  const narrow = screen(34);
  const lines = narrow.lines.map(plain);
  const literalRows = lines.flatMap((row) => row.startsWith('| ') ? [row.slice(2).replace(/^> /u, '')] : []);
  assert.equal(literalRows.join(''), text);
  assert.match(lines.join(''), /finish\.c[\s\S]*END/u);
  assert.doesNotMatch(lines.filter((row) => row.startsWith('| ')).join(''), /›|…/u);
  assert.ok(narrow.lines.every((row) => widthOf(row) < 34));
  assert.ok(screen(108).length < narrow.length);
});

test('用户消息用极细竖轨区分且零背景底色，Codex 回复保留简洁元信息头', () => {
  const view = { module: 'os', entries: [
    { type: 'user', text: '帮我看看。我想知道父进程和子进程从哪里分开。' },
    { type: 'agent', text: '从复制任务结构开始。', elapsed: 2100, modelSettings: { model: 'fixture' } },
  ] };
  const frame = terminalFrame(view, [], 0, 0, 33, 18);
  const rows = frame.lines;
  const user = rows.filter((row) => plain(row).startsWith('| '));
  assert.equal(user.length, 2);
  assert.ok(user.every((row) => !row.includes('48;2;')));
  const agentHeader = rows.find((row) => plain(row).startsWith('Codex'));
  assert.match(plain(agentHeader), /^Codex \/ 2s \/ fixture$/u);
  assert.ok(rows.every((row) => !row.includes('48;2;')));
});

test('裁剪超长链接时不污染后续行的终端超链接状态', () => {
  const [row] = renderText('[可点击的长标题](https://example.org/path?x=1&y=2)', 80);
  assert.match(row, /\x1b\]8;;https:\/\/example\.org\/path\?x=1&y=2\x1b\\/u);
  const cropped = windowOf(row, 8, 2);
  assert.equal(widthOf(cropped), 8);
  assert.match(cropped, /\x1b\]8;;\x1b\\\x1b\[0m$/u);
});
