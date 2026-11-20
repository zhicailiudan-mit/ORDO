import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { openLobby } from '../src/core/lobby.js';
import { routeInput } from '../src/core/router.js';
import { terminalFrame } from '../src/tui/terminal.js';
import { plain, widthOf } from '../src/tui/layout.js';
import { withWorkspace } from './workspace-fixture.js';

test('L0 优先；L1 原样转交输入；未命中或别名冲突时请用户选择', () => {
  const os = { id: 'os', aliases: ['xv6', 'os', '系统', '/quit'] };
  const ops = { id: 'ops', aliases: ['系统', 'ops'] };
  const modules = [os, ops];
  assert.deepEqual(routeInput('/quit', modules), { type: 'quit' });
  assert.deepEqual(routeInput('/use ops', modules), { type: 'mount', module: ops });
  const text = '  XV6：讲讲调度器  ';
  assert.deepEqual(routeInput(text, modules), { type: 'mount', module: os, text });
  assert.equal(routeInput('xv6pro', modules).type, 'choose');
  assert.match(routeInput('系统 怎么开始', modules).text, /多个模块.*\/use/);
  assert.equal(routeInput('/close', modules, os).type, 'close');
  assert.equal(routeInput('/incident add 示例', modules, os).type, 'incident');
  assert.deepEqual(routeInput('ops 如何排障', modules, os), { type: 'message', text: 'ops 如何排障' });
});

test('大厅识别句中中英别名，不误匹配更长的英文标识', () => {
  const os = { id: 'os', aliases: ['xv6', 'os', '操作系统'] };
  const ops = { id: 'ops', aliases: ['排障'] };
  const modules = [os, ops];
  for (const text of ['讲讲xv6调度器', '继续讲xv6', '继续聊操作系统吧', '  讲讲ＸＶ６调度器  ',
    'Can we discuss xv6?', '对比xv6pro和xv6']) {
    assert.deepEqual(routeInput(text, modules), { type: 'mount', module: os, text });
  }
  for (const text of ['xv6pro', 'prexv6', 'pro_xv6版', 'cosmic', '先讲xv63']) {
    assert.equal(routeInput(text, modules).type, 'choose', text);
  }
  assert.match(routeInput('讲讲xv6的排障思路', modules).text, /多个模块.*\/use/);
});

test('口语导航只切换；带具体问题的输入原样交接，模块内普通提及不越界', () => {
  const os = { id: 'os', name: '操作系统学习', aliases: ['xv6', '操作系统'] };
  const ops = { id: 'ops', name: '工程卫生', aliases: ['排障'] };
  const modules = [os, ops];
  for (const text of ['进入xv6模块', '帮我打开 ＸＶ６ 模块吧。', '我想切到操作系统学习', 'xv6', 'xv6模块']) {
    assert.deepEqual(routeInput(text, modules), { type: 'mount', module: os });
  }
  assert.deepEqual(routeInput('请进工程卫生模块', modules, os), { type: 'mount', module: ops });
  for (const text of ['讲讲xv6调度器', '进入xv6模块后有哪些可用资料？', '切到xv6模块，讲讲调度器']) {
    assert.deepEqual(routeInput(text, modules), { type: 'mount', module: os, text });
  }
  const combined = '进入xv6模块，讲讲调度器';
  assert.deepEqual(routeInput(combined, modules, ops), { type: 'mount', module: os, text: combined });
  assert.deepEqual(routeInput('xv6', modules, ops), { type: 'message', text: 'xv6' });
  assert.deepEqual(routeInput('排障过程怎么做？', modules, os), { type: 'message', text: '排障过程怎么做？' });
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
  await lobby.submit('进入xv6模块');
  assert.equal(connections.length, 0);
  assert.match(lobby.snapshot().header, /MODULE: os/);
  const welcome = lobby.snapshot().body;
  assert.match(welcome, /已进入 os[\s\S]*当前进度：已读完调度入口[\s\S]*下一步：跟踪 scheduler 调用链。/);
  assert.doesNotMatch(welcome, /你:|Codex:|测试记忆/);

  await lobby.submit('scheduler 怎么挑进程？');
  assert.deepEqual(questions, ['scheduler 怎么挑进程？']);
  assert.ok(connections[0].includes('STATUS: 已读完调度入口'));
  assert.ok(connections[0].includes('下一步：跟踪 scheduler 调用链。'));
  assert.match(connections[0], /测试规则：用中文回答[\s\S]*hygiene\.md[\s\S]*测试记忆/);
  await lobby.submit('打开xv6模块');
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
  assert.match(lobby.snapshot().body, /没有匹配的别名/);
  await writeFile(join(workspace, 'modules', 'os', 'state.md'), 'STATUS: 刷新后显示这一行\n');
  await writeFile(join(workspace, 'global', 'incidents.json'), '[]\n');
  await lobby.submit('/list');
  assert.match(lobby.snapshot().body, /STATUS: 刷新后显示这一行/);
  assert.doesNotMatch(lobby.snapshot().body, /ORDO_M1_CONTEXT_OK|INCIDENT_BODY_NOT_IN_CONTEXT/);
  assert.match(lobby.snapshot().header, /HYGIENE: CLEAN$/);
  await lobby.shutdown();
}, 'ordo-m2-'));

test('别名进入、同模块多轮、切换与回大厅均保持会话边界并且零写回', () => withWorkspace(async (workspace) => {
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
  const first = '  讲讲xv6调度器  ';
  await lobby.submit(first);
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
  assert.equal(sessions[1].closed, true);
  assert.match(lobby.snapshot().header, /MODULE: lobby/);
  await lobby.submit('/quit');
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
  const turn = lobby.submit('xv6 连接后不应继续对话');
  await opening.promise;
  const stop = lobby.shutdown();
  pending.resolve({ send: () => assert.fail('退出后不应发送输入'), close: () => { closed = true; } });
  await Promise.all([turn, stop]);
  assert.equal(closed, true);
}, 'ordo-m2-'));

test('终端固定首尾栏，按中文宽度换行，转义序列不能改写画面', () => {
  const view = { module: 'os', busy: false, body: '你好甲乙丙丁\n尾行\n\x1b[2J仅文本' };
  const end = terminalFrame(view, ['查', 'x'], 1, 0, 12, 4);
  assert.match(plain(end.lines[0]), /● CLEAN$/u);
  assert.deepEqual(end.lines.slice(1).map(plain), ['尾行', '仅文本', '❯ 查x']);
  assert.doesNotMatch(end.lines.join(''), /\x1b\[2J/);
  assert.equal(end.cursor, 5);
  assert.equal(end.cursorRow, 4);
  const top = terminalFrame(view, [], 0, 99, 12, 4);
  assert.deepEqual(top.lines.slice(1).map(plain), ['你好甲乙丙', '丁', '❯ ']);
  assert.equal(top.offset, 2);
  assert.equal(widthOf('\x1b[31m中Ａe\u0301👩‍💻\x1b[0m'), 7);
});
