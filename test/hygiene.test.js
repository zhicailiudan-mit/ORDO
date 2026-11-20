import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { assembleContext } from '../src/core/context.js';
import { calibrateHygiene, filterHygieneReply } from '../src/core/hygiene.js';
import { openLobby } from '../src/core/lobby.js';
import { scanModules } from '../src/core/modules.js';
import { testHygiene, withWorkspace } from './workspace-fixture.js';

const flag = (text) => `[[HYGIENE_FLAG: ${text}]]`;
const liveDescription = '操作者继续绕过 ABC 复发问题，未留下复查';
const deepDescription = '操作者把未理解的核心概念用于论证';
const sampleLine = '- 我明确记录临时措施与复查入口，当前继续工作不算拖延。';

test('正则只认独立末尾协议行；标记跨任意块不泄漏，引用和示例不记账', () => {
  const reply = '先继续读源码。\r\n' + flag(liveDescription) + '\r\n\r\n';
  for (let i = 1; i <= reply.length; i++) {
    const partial = filterHygieneReply(reply.slice(0, i), true);
    assert.doesNotMatch(partial.text, /\[|HYGIENE_FLAG|操作者继续/);
    assert.deepEqual(partial.flags, []);
  }
  const finished = filterHygieneReply(reply);
  assert.equal(finished.text.trim(), '先继续读源码。');
  assert.deepEqual(finished.flags, [liveDescription]);
  for (const example of [
    '> ' + flag(liveDescription), '    ' + flag(liveDescription),
    '```text\n' + flag(liveDescription) + '\n```',
    '~~~\n' + flag(liveDescription),
    '关于协议：' + flag(liveDescription), flag(liveDescription) + '\n这是示例。',
    flag('   '), flag('双重' + flag(liveDescription)),
  ]) assert.deepEqual(filterHygieneReply(example).flags, [], example);
});

test('新挂载读最新样本，两个模块共享；M1 原生直连不发送标签协议', () => withWorkspace(async (workspace) => {
  const modules = await scanModules(workspace);
  for (const module of modules) {
    const context = await assembleContext(workspace, module);
    assert.ok(context.includes(testHygiene.trimEnd()));
    assert.match(context, /操作者本人.*HYGIENE_FLAG/);
    const direct = await assembleContext(workspace, module, { hygieneSignals: false });
    assert.ok(direct.includes(testHygiene.trimEnd()));
    assert.doesNotMatch(direct, /HYGIENE_FLAG/);
  }
  await writeFile(join(workspace, 'global', 'hygiene.md'), testHygiene + sampleLine + '\n');
  assert.ok((await assembleContext(workspace, modules[0])).includes(sampleLine));
}, 'ordo-hygiene-'));

test('实时写入后才亮灯；去重、带理由驳回留档、人工可重新记债', () => withWorkspace(async (workspace) => {
  const path = join(workspace, 'global', 'incidents.json');
  const disk = async () => JSON.parse(await readFile(path, 'utf8'));
  await writeFile(path, '[]\n');
  const lobby = await openLobby(workspace, { connect: async () => ({
    async send(input, delta) {
      const signal = flag(input === '变体' ? liveDescription.replace(' ABC ', '  ａｂｃ  ') : liveDescription);
      delta('知道了。\n[[');
      delta(signal.slice(2, 18));
      assert.match(lobby.snapshot().header, input === '变体' ? /HYGIENE:/ : /CLEAN$/);
      delta(signal.slice(18));
      return '知道了。\n' + signal;
    },
    async close() {},
  }) });
  const removeListener = lobby.listen(() => assert.doesNotMatch(lobby.snapshot().body, /\[\[|HYGIENE_FLAG/));
  await lobby.submit('/use os');
  await lobby.submit('首次');
  const [entry] = await disk();
  assert.equal(entry.source, 'auto');
  assert.equal(entry.origin, 'live');
  assert.match(lobby.snapshot().header, /DIRTY \(1\)$/);
  assert.ok(lobby.snapshot().body.includes('系统：卫生提醒 ' + entry.id));
  await lobby.submit('变体');
  assert.equal((await disk()).length, 1);
  assert.equal((lobby.snapshot().body.match(/系统：卫生提醒/g) ?? []).length, 1);
  await lobby.submit('/incident dismiss ' + entry.id + '  ');
  assert.match(lobby.snapshot().body, /需要理由/);
  assert.deepEqual(await disk(), [entry]);
  const reason = '已有明确复查安排';
  await lobby.submit(`/incident dismiss ${entry.id} ${reason}`);
  assert.equal((await disk())[0].dismissal.reason, reason);
  assert.equal((await disk())[0].status, 'dismissed');
  assert.match(lobby.snapshot().header, /CLEAN$/);
  await lobby.submit('变体');
  assert.equal((await disk()).length, 1);
  await lobby.submit('/incident list');
  assert.match(lobby.snapshot().body, /已驳回（保留原记录）/);
  assert.ok(lobby.snapshot().body.includes(reason));
  await lobby.submit('/incident add ' + liveDescription);
  assert.equal((await disk())[1].source, 'manual');
  assert.match(lobby.snapshot().header, /DIRTY \(1\)$/);
  removeListener();
  await lobby.shutdown();
}, 'ordo-hygiene-'));

test('回复中断不入账；非最终 Agent 文本中的标记不冒充本轮信号', () => withWorkspace(async (workspace) => {
  const path = join(workspace, 'global', 'incidents.json');
  await writeFile(path, '[]\n');
  const lobby = await openLobby(workspace, { connect: async () => ({
    async send(input, delta) {
      delta('读取中。\n' + flag(liveDescription));
      if (input === '中断') throw new Error('测试：回复中断');
      delta('\n\n继续。');
      return '继续。';
    },
    async close() {},
  }) });
  await lobby.submit('/use os');
  await lobby.submit('中断');
  await lobby.submit('正常');
  assert.match(lobby.snapshot().header, /CLEAN$/);
  assert.doesNotMatch(lobby.snapshot().body, /HYGIENE_FLAG|系统：卫生提醒/);
  assert.equal(await readFile(path, 'utf8'), '[]\n');
  await lobby.shutdown();
}, 'ordo-hygiene-'));

test('/close 全会话深审；拒绝无审批和预览后冲突，y 同批保留债务及校准', () => withWorkspace(async (workspace) => {
  const file = join(workspace, 'global', 'hygiene.md');
  const index = join(workspace, 'global', 'incidents.json');
  await writeFile(index, '[]\n');
  const revised = testHygiene + '\n更新于挂载后。\n';
  const lobby = await openLobby(workspace, { connect: async () => ({
    async send(input, delta, options) {
      if (!options) {
        const reply = input === '第一轮的用户原话' ? '早期回复。\n' + flag(liveDescription) : '后续回复。';
        delta(reply);
        return reply;
      }
      assert.match(input, /更新于挂载后/);
      assert.ok(input.includes('[本会话已实时处理的信号]\n' + JSON.stringify([liveDescription])));
      const history = JSON.parse(input.split('[完整会话]\n').at(-1));
      assert.deepEqual(history, [
        { role: 'user', text: '第一轮的用户原话' }, { role: 'assistant', text: '早期回复。' },
        { role: 'user', text: '后续的用户原话' }, { role: 'assistant', text: '后续回复。' },
      ]);
      return JSON.stringify({
        state: 'STATUS: ORDO_M1_CONTEXT_OK\n下一步：查验状态交接。', memory: null, skills: [],
        hygiene: {
          incidents: [{ description: liveDescription, reason: '合并重复' }, { description: deepDescription, reason: '早期回合的用户表述' }],
          sample: { action: 'append', anchor: '## 别亮灯', sample: sampleLine, reason: '校准临时措施' },
        },
      });
    },
    async close() {},
  }) });
  for (const decision of ['n', '冲突', 'y']) {
    await lobby.submit('/use os');
    await writeFile(file, revised);
    await lobby.submit('第一轮的用户原话');
    await lobby.submit('后续的用户原话');
    const before = await readFile(index, 'utf8');
    await lobby.submit('/close');
    const view = lobby.snapshot();
    assert.equal(view.approval, true, view.body);
    assert.match(view.body, /global\/incidents\.json[\s\S]*早期回合的用户表述/);
    assert.match(view.body, /global\/hygiene\.md/);
    assert.ok(view.body.includes(sampleLine));
    assert.equal(await readFile(index, 'utf8'), before);
    assert.equal(await readFile(file, 'utf8'), revised);
    if (decision === '冲突') {
      const edited = before + '\n';
      await writeFile(index, edited);
      await lobby.submit('y');
      assert.match(lobby.snapshot().body, /incidents\.json 在归档期间已变化/);
      assert.equal(await readFile(index, 'utf8'), edited);
      assert.equal(await readFile(file, 'utf8'), revised);
      await lobby.submit('/list');
      continue;
    }
    await lobby.submit(decision);
    if (decision === 'n') {
      assert.equal(await readFile(index, 'utf8'), before);
      assert.equal(await readFile(file, 'utf8'), revised);
    }
  }
  const stored = JSON.parse(await readFile(index, 'utf8'));
  assert.deepEqual(stored.map(({ source, origin }) => [source, origin]), [['auto', 'live'], ['auto', 'close']]);
  assert.equal(stored[1].description, deepDescription);
  assert.ok((await readFile(file, 'utf8')).includes(sampleLine));
  await lobby.shutdown();
}, 'ordo-hygiene-'));

test('校准替换限定一个可定位的样本；歧义锚点不会生成改动', () => {
  const anchor = testHygiene.split('\n').find((line) => line.startsWith('- '));
  const proposal = { action: 'replace', anchor, sample: sampleLine, reason: '核对校准' };
  assert.equal(calibrateHygiene(testHygiene, proposal).after, testHygiene.replace(anchor, sampleLine));
  assert.throws(() => calibrateHygiene(testHygiene + anchor + '\n', proposal), /不唯一/);
});
