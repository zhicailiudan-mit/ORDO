import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { openMobileTerminal } from '../src/adapters/herdr-mobile.js';
import { openLobby } from '../src/core/lobby.js';
import { routeInput } from '../src/core/router.js';
import { parseTuiArgs } from '../src/tui/cli.js';
import { terminalFrame } from '../src/tui/terminal.js';
import { plain, widthOf } from '../src/tui/layout.js';
import { withWorkspace } from './workspace-fixture.js';

test('CLI 无参数进入大厅；显式模块及带空格的首问保留参数边界', () => {
  assert.deepEqual(parseTuiArgs([]), { initialModule: undefined, firstQuestion: undefined });
  assert.deepEqual(parseTuiArgs(['os']), { initialModule: 'os', firstQuestion: undefined });
  assert.deepEqual(parseTuiArgs(['--mobile', 'os', '查页表']), { initialModule: 'os', firstQuestion: '查页表', mobile: true });
  assert.throws(() => parseTuiArgs(['--mobile', '--mobile']), /用法/);
  assert.deepEqual(parseTuiArgs(['os', '  核对 swtch.S\n第二次调度。']),
    { initialModule: 'os', firstQuestion: '  核对 swtch.S\n第二次调度。' });
  assert.throws(() => parseTuiArgs(['os', '']), /用法/);
  assert.throws(() => parseTuiArgs(['os', 'a', 'b']), /用法/);
});

test('Alma 手机入口只启动指定尺寸的独立 ORDO，不把用户首句重新交给 shell', async () => {
  const prompt = '核对 swtch.S & 保留原参数';
  const result = await openMobileTerminal({ cwd: 'fixture', entry: 'src/ordo.js', args: ['os', prompt] }, (file, args, opts) => {
    assert.equal(file, 'hc');
    assert.deepEqual(args, ['connect']);
    assert.equal(opts.shell, false);
    const bridge = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
    bridge.stdin.on('data', (chunk) => {
      const request = JSON.parse(chunk);
      if (request.id === 1) {
        assert.equal(request.method, 'terminal.list');
        bridge.stdout.write(JSON.stringify({ id: 1, result: { terminals: [
          { address: 'server/t8', cwd: 'fixture', state: 'live', labels: { 'herdr.space': 'remote' } },
          { address: 't9', cwd: 'fixture', state: 'live', labels: { 'herdr.space': 'ordo-space' } },
        ] } }) + '\n');
        return;
      }
      assert.equal(request.method, 'terminal.run');
      assert.deepEqual(request.params.argv.slice(1), ['src/ordo.js', 'os', prompt]);
      assert.deepEqual(request.params.size, { cols: 44, rows: 34 });
      assert.equal(request.params.name, 'ordo-mobile');
      assert.equal(request.params.env.ORDO_HERDR_MOBILE, '1');
      assert.equal(request.params.no_parent, true);
      assert.equal(request.params.labels['herdr.space'], 'ordo-space');
      bridge.stdout.write('{"jsonrpc":"2.0","id":2,"result":{"address":"t7"}}\n');
    });
    return bridge;
  });
  assert.equal(result.address, 't7');
});

test('大厅按同一份模块顺序编号；显式 ID 与 @module 是唯一文字直达入口', () => {
  const os = { id: 'os', aliases: ['xv6', '系统', '/quit'] };
  const ops = { id: 'ops', aliases: ['系统'] };
  const modules = [ops, os];
  assert.deepEqual(routeInput('/quit', modules), { type: 'quit' });
  assert.deepEqual(routeInput('/use ops', modules), { type: 'mount', module: ops });
  assert.deepEqual(routeInput('2', modules), { type: 'mount', module: os });
  assert.deepEqual(routeInput('1', modules), { type: 'mount', module: ops });
  assert.match(routeInput('3', modules).text, /编号/);
  assert.match(routeInput('/use xv6', modules).text, /没有模块/);
  assert.match(routeInput('@xv6 怎么办', modules).text, /没有模块/);
  assert.match(routeInput('@os', modules).text, /用法/);
  const addressed = '  @os  核对 swtch.S\n再核对第二次调度  ';
  assert.deepEqual(routeInput(addressed, modules), { type: 'mount', module: os, text: '核对 swtch.S\n再核对第二次调度  ' });
  for (const text of ['进入xv6模块', '讲讲xv6调度器', 'os', '继续聊操作系统吧']) {
    assert.equal(routeInput(text, modules).type, 'choose', text);
    assert.deepEqual(routeInput(text, modules, ops), { type: 'message', text });
  }
  for (const text of ['1', '2', '@os 怎么办']) {
    assert.deepEqual(routeInput(text, modules, ops), { type: 'message', text });
  }
  assert.equal(routeInput('/close', modules, os).type, 'close');
  assert.equal(routeInput('/brief', modules, os).type, 'brief');
  assert.equal(routeInput('/brief', modules).type, 'notice');
  assert.equal(routeInput('/incident add 示例', modules, os).type, 'incident');
});

test('导航当场显示最新保存进度和下一步，第一次实际提问才连接 Codex', () => withWorkspace(async (workspace) => {
  const connections = [];
  const questions = [];
  const lobby = await openLobby(workspace, { connect: async ({ context }) => {
    connections.push(context);
    return {
      async send(text, delta) { questions.push(text); delta('本轮回答。'); },
      async close() {},
    };
  } });
  await writeFile(join(workspace, 'modules', 'os', 'state.md'), 'STATUS: 已读完调度入口\r\n- 下一步：跟踪 scheduler 调用链。\r\n');
  await lobby.submit('2');
  assert.equal(connections.length, 0);
  assert.match(lobby.snapshot().header, /MODULE: os/);
  const welcome = lobby.snapshot().body;
  assert.match(welcome, /已进入 os[\s\S]*当前进度：已读完调度入口[\s\S]*下一步：跟踪 scheduler 调用链。/);
  assert.doesNotMatch(welcome, /你:|Codex:|测试记忆/);

  await lobby.submit('scheduler 怎么挑进程？');
  assert.deepEqual(questions, ['scheduler 怎么挑进程？']);
  assert.ok(connections[0].includes('STATUS: 已读完调度入口'));
  assert.ok(connections[0].includes('下一步：跟踪 scheduler 调用链。'));
  assert.match(connections[0], /测试规则：用中文回答[\s\S]*测试记忆/);
  await lobby.submit('/use os');
  assert.equal(connections.length, 1);
  assert.equal(questions.length, 1);
  assert.match(lobby.snapshot().body, /本轮回答。/);
  assert.match(lobby.snapshot().body, /已在 os/);
  await lobby.shutdown();
}, 'ordo-nav-'));

test('大厅 /list 重读 STATUS 与卫生索引，无匹配输入不连接 Codex', () => withWorkspace(async (workspace) => {
  const lobby = await openLobby(workspace, { connect: () => assert.fail('大厅不应连接 Codex') });
  const initial = lobby.snapshot();
  assert.match(initial.header, /MODULE: lobby.*HYGIENE: DIRTY \(1\)/);
  assert.match(initial.body, /已注册模块：2[\s\S]*STATUS: OPS_ONLY[\s\S]*STATUS: ORDO_M1_CONTEXT_OK/);
  assert.match(initial.body, /INCIDENT_BODY_NOT_IN_CONTEXT/);
  await lobby.submit('我们接下来做什么？');
  assert.match(lobby.snapshot().body, /请先输入模块编号/);
  await writeFile(join(workspace, 'modules', 'os', 'state.md'), 'STATUS: 刷新后显示这一行\n');
  await writeFile(join(workspace, 'global', 'incidents.json'), '[]\n');
  await lobby.submit('/list');
  assert.match(lobby.snapshot().body, /STATUS: 刷新后显示这一行/);
  assert.doesNotMatch(lobby.snapshot().body, /ORDO_M1_CONTEXT_OK|INCIDENT_BODY_NOT_IN_CONTEXT/);
  assert.match(lobby.snapshot().header, /HYGIENE: CLEAN$/);
  await lobby.shutdown();
}, 'ordo-m2-'));

test('直达提问、同模块多轮、切换与回大厅均保持会话边界，不改模块状态', () => withWorkspace(async (workspace) => {
  const sessions = [];
  const lobby = await openLobby(workspace, {
    connect: async ({ directory, context }) => {
      const record = { directory, context, inputs: [], closed: false };
      sessions.push(record);
      return {
        async send(input, onDelta) {
          assert.equal(record.closed, false);
          record.inputs.push(input);
          onDelta('已收到');
          assert.match(lobby.snapshot().body, /已收到/);
          onDelta('这轮输入。');
        },
        async close() { record.closed = true; },
      };
    },
  });
  const statePath = join(workspace, 'modules', 'os', 'state.md');
  const incidentsPath = join(workspace, 'global', 'incidents.json');
  const oldState = await readFile(statePath, 'utf8');
  const oldIncidents = await readFile(incidentsPath, 'utf8');
  const first = '讲讲xv6调度器  ';
  await lobby.submit('@os ' + first);
  assert.match(lobby.snapshot().header, /MODULE: os/);
  assert.match(lobby.snapshot().body, /Codex: 已收到这轮输入。/);
  assert.doesNotMatch(lobby.snapshot().body, /测试规则：用中文/);
  await lobby.submit('下一步是什么？');
  assert.deepEqual(sessions[0].inputs, [first, '下一步是什么？']);
  assert.match(sessions[0].context, /STATUS: ORDO_M1_CONTEXT_OK/);
  assert.doesNotMatch(sessions[0].context, /STATUS: OPS_ONLY|INCIDENT_BODY_NOT_IN_CONTEXT/);

  await lobby.submit('/use ops');
  assert.equal(sessions[0].closed, true);
  assert.equal(sessions.length, 1);
  assert.doesNotMatch(lobby.snapshot().body, /讲讲xv6调度器|下一步是什么/);
  await lobby.submit('查看状态');
  assert.match(sessions[1].context, /STATUS: OPS_ONLY/);
  assert.doesNotMatch(sessions[1].context, /ORDO_M1_CONTEXT_OK|测试记忆/);
  assert.equal(sessions[1].directory, join(workspace, 'modules', 'ops'));
  await lobby.submit('/list');
  assert.equal(sessions[1].closed, false);
  assert.match(lobby.snapshot().header, /MODULE: lobby/);
  await lobby.submit('/quit');
  assert.equal(sessions[1].closed, true);
  assert.equal(lobby.snapshot().stopped, true);
  assert.equal(await readFile(statePath, 'utf8'), oldState);
  assert.equal(await readFile(incidentsPath, 'utf8'), oldIncidents);
}, 'ordo-m2-'));

test('连接期间退出，迟到的 Codex 会话也会释放', () => withWorkspace(async (workspace) => {
  let closed = false;
  const pending = Promise.withResolvers();
  const opening = Promise.withResolvers();
  const lobby = await openLobby(workspace, { connect: () => {
    opening.resolve();
    return pending.promise;
  } });
  const turn = lobby.submit('@os 连接后不应继续对话');
  await opening.promise;
  const stop = lobby.shutdown();
  pending.resolve({ send: () => assert.fail('退出后不应发送输入'), close: () => { closed = true; } });
  await Promise.all([turn, stop]);
  assert.equal(closed, true);
}, 'ordo-m2-'));

test('终端固定首尾栏，按中文宽度换行，转义序列不能改写画面', () => {
  const view = { module: 'os', busy: false, body: '你好甲乙丙丁\n尾行\n\x1b[2J仅文本' };
  const end = terminalFrame(view, ['查', 'x'], 1, 0, 12, 4);
  assert.match(plain(end.lines[0]), /^ORDO\s+CLEAN$/u);
  assert.deepEqual(end.lines.slice(1).map(plain), ['尾行', '仅文本', '> 查x']);
  assert.doesNotMatch(end.lines.join(''), /\x1b\[2J/);
  assert.equal(end.cursor, 5);
  assert.equal(end.cursorRow, 4);
  const top = terminalFrame(view, [], 0, 99, 12, 4);
  assert.deepEqual(top.lines.slice(1).map(plain), ['你好甲乙丙', '丁', '> ']);
  assert.equal(top.offset, 2);
  assert.equal(widthOf('\x1b[31m中Ａe\u0301👩‍💻\x1b[0m'), 7);
});
