import { stewardReply } from './steward-fixture.js';
import { parseStewardTurn } from '../src/core/steward.js';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { assembleContext, loadModuleContext } from '../src/core/context.js';
import { calibrateHygiene } from '../src/core/hygiene.js';
import { openLobby } from '../src/core/lobby.js';
import { scanModules } from '../src/core/modules.js';
import { createPresenter } from '../src/tui/presenter.js';
import { testHygiene, withWorkspace } from './workspace-fixture.js';

const liveDescription = '操作者继续绕过 ABC 复发问题，未留下复查';
const deepDescription = '操作者把未理解的核心概念用于论证';
const sampleLine = '- 我明确记录临时措施与复查入口，当前继续工作不算拖延。';

test('Steward 卫生信号按字段校验、去重与限制，不解析正文尾标',()=>{
  const p=parseStewardTurn(stewardReply({hygiene:{flags:[liveDescription,liveDescription,'第二条','第三条'],
    reopens:[{id:'INC-1',reason:'新实证'},{id:'INC-1',reason:'新实证'},{id:'../bad',reason:'越界'}]}}),{learning:true});
  assert.deepEqual(p.flags,[liveDescription,'第二条']);assert.deepEqual(p.reopens,[{id:'INC-1',reason:'新实证'}]);
  assert.deepEqual(parseStewardTurn(stewardReply({hygiene:{flags:['bad\nline'],reopens:[null]}}),{learning:true}).flags,[]);
});

test('新挂载读最新样本，两个模块共享；M1 原生直连不发送标签协议', () => withWorkspace(async (workspace) => {
  const modules = await scanModules(workspace);
  for (const module of modules) {
    const context = await assembleContext(workspace, module);
    assert.ok(context.includes(testHygiene.trimEnd()));
    assert.doesNotMatch(context, /HYGIENE_FLAG|INCIDENT_REOPEN/);
    const managed=await loadModuleContext(workspace,module,{managed:true});
    assert.ok(managed.stewardContext.includes(testHygiene.trimEnd()));
    if(module.id!=='ops')assert.doesNotMatch(managed.context,/hygiene.md|incidents.json/);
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
  let latest;
  const lobby = await openLobby(workspace, { connect: async () => ({
    async send(input, delta) {
      latest=input;delta('知道了。');
      assert.match(lobby.snapshot().header,input==='变体'?/HYGIENE:/:/CLEAN$/);
      return '知道了。';
    },
    steward:()=>stewardReply({hygiene:{flags:[latest==='变体'?liveDescription.replace(' ABC ','  ａｂｃ  '):liveDescription],reopens:[]}}),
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

test('回复中断不入账；正文标签原样显示而不被当作卫生协议', () => withWorkspace(async (workspace) => {
  const path = join(workspace, 'global', 'incidents.json');
  await writeFile(path, '[]\n');
  const lobby = await openLobby(workspace, { connect: async () => ({
    async send(input, delta) {
      delta('读取中。\n[[HYGIENE_FLAG: 正文示例，不是协议信号]]');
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
  assert.match(lobby.snapshot().body,/\[\[HYGIENE_FLAG: 正文示例/);assert.doesNotMatch(lobby.snapshot().body,/系统：卫生提醒/);
  assert.equal(await readFile(path, 'utf8'), '[]\n');
  await lobby.shutdown();
}, 'ordo-hygiene-'));

test('结构化复发可从其他模块重开原 ID，不切会话；重新结案必须使用新回执', () => withWorkspace(async (workspace) => {
  const file = join(workspace, 'global', 'incidents.json');
  await writeFile(file, JSON.stringify([
    { id: 'INC-PROXY', description: '代理重复 ECONNRESET' },
    { id: 'INC-OTHER', description: '已驳回的事项', status: 'dismissed', dismissal: { reason: '暂缓有安排' } },
  ]));
  const evidence = join(workspace, 'modules', 'ops', 'evidence');
  await mkdir(evidence);
  await writeFile(join(evidence, 'old.md'), '首次连接复测：通过');
  await writeFile(join(evidence, 'new.md'), '第二次连接复测：通过');
  let calls = 0;
  let latest;
  const presenter = await createPresenter(workspace, {initialModule:'ops',refreshEvery:0,async connect({context,stewardContext}) {
    assert.doesNotMatch(context,/incidents.json/);assert.match(stewardContext,/INC-PROXY/);
    return {async send(input,delta){calls++;latest=input;delta?.('答复正文。');if(input==='中断')throw Error('中断本轮');return '答复正文。';},
      steward:()=>stewardReply({hygiene:{flags:[],reopens:[{id:latest==='复测'?'INC-PROXY':'INC-OTHER',reason:'同一场景复测再次出现 ECONNRESET'}]}}),close(){}};
  }});
  const disk = async () => (JSON.parse(await readFile(file, 'utf8')))[0];
  try {
    await presenter.submit('/incident close INC-PROXY old.md');
    assert.equal((await disk()).status, 'closed');
    await presenter.submit('/use os');
    await presenter.submit('中断');
    await presenter.submit('其它');
    assert.equal(presenter.snapshot().count, 0);
    await presenter.submit('复测');
    assert.equal(presenter.snapshot().module, 'os');
    assert.equal(presenter.snapshot().count, 1);
    assert.equal(calls, 3);
    assert.equal((await disk()).history.at(-1).source, 'auto');
    assert.deepEqual((await disk()).history.map(({ kind }) => kind), ['close', 'reopen']);
    assert.equal(presenter.snapshot().entries.filter(({ reopened }) => reopened).length, 1);
    assert.doesNotMatch(JSON.stringify(presenter.snapshot().entries), /INCIDENT_REOPEN/);
    await presenter.submit('复测');
    assert.equal((await disk()).history.length, 2);
    await presenter.submit('/use ops');
    await presenter.submit('/incident close INC-PROXY old.md');
    assert.match(presenter.snapshot().body, /不能复用旧回执/);
    await presenter.submit('/incident close INC-PROXY new.md');
    assert.equal(presenter.snapshot().count, 0);
    await presenter.submit('/list');
    await presenter.submit('/incident list');
    assert.match(presenter.snapshot().body, /已结案[\s\S]*INC-PROXY.*new\.md/);
    await presenter.submit('/incident reopen INC-PROXY 手动复查未通过');
    assert.equal(presenter.snapshot().count, 1);
    assert.equal((await disk()).history.at(-1).source, 'manual');
  } finally { await presenter.shutdown(); }
}, 'ordo-hygiene-'));

test('/close 全会话深审；拒绝无审批和预览后冲突，y 同批保留债务及校准', () => withWorkspace(async (workspace) => {
  const file = join(workspace, 'global', 'hygiene.md');
  const index = join(workspace, 'global', 'incidents.json');
  await writeFile(index, '[]\n');
  const revised = testHygiene + '\n更新于挂载后。\n';
  const lobby = await openLobby(workspace, { connect: async () => ({
    async send(input, delta, options) {
      if (!options?.outputSchema) {
        const reply = input === '第一轮的用户原话' ? '早期回复。' : '后续回复。';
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
    steward:()=>stewardReply({hygiene:{flags:[liveDescription],reopens:[]}}),
    async close() {},
  }) });
  for (const decision of ['n', '冲突', 'y']) {
    await lobby.submit('/use os');
    await writeFile(file, revised);
    await lobby.submit('第一轮的用户原话');
    await lobby.submit('后续的用户原话');
    const before = await readFile(index, 'utf8');
    await lobby.submit('/close review');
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
      await lobby.submit('/use ops');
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
