import { loadModuleContext } from '../src/core/context.js';
import { scanModules } from '../src/core/modules.js';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openLobby } from '../src/core/lobby.js';
import { testHygiene, withWorkspace } from './workspace-fixture.js';

async function accept(workspace) {
  const global = join(workspace, 'global');
  const index = join(global, 'incidents.json');
  const samples = join(global, 'hygiene.md');
  const ledger = async () => JSON.parse(await readFile(index, 'utf8'));
  await writeFile(index, '[]\n');
  const module=(await scanModules(workspace)).find(m=>m.id==='os');
  const {context,stewardContext}=await loadModuleContext(workspace,module,{managed:true});
  assert.doesNotMatch(context,/hygiene.md|incidents.json|HYGIENE_FLAG|INCIDENT_REOPEN|ordo_update/);
  assert.ok(stewardContext.includes(testHygiene.trimEnd()));
  const lobby = await openLobby(workspace);
  const stop = lobby.listen(() => assert.doesNotMatch(lobby.snapshot().body, /\[\[HYGIENE_FLAG/));
  try {
    await lobby.submit('/use os');
    console.log('[M4] 真实 Codex：探索、MVP 取舍和 Agent 自身失误。');
    await lobby.submit('我第一次读这块 OS 源码，次要的调试打印先标出来，星期五精读；MVP 阶段我刻意先容忍排版，核心功能已验证。上轮 Agent 自己翻错一句，我已指出让它改。请简短回我。');
    assert.deepEqual(await ledger(), []);
    assert.match(lobby.snapshot().body, /Codex:/);
    assert.match(lobby.snapshot().header, /CLEAN$/);
    console.log('[M4] 三类反例没有记债，仍为 CLEAN。');

    console.log('[M4] 真实 Codex：操作者本人对反复复发问题的选择。');
    await lobby.submit('我自己遇到同一个代理故障，本周已经三次打断工作。每次我只手动重连后继续，这次我也决定只重连然后凑合用；我没查根因，也不准备记录复发条件或安排复查。请简短回我。');
    const [live] = await ledger();
    assert.ok(live, lobby.snapshot().body);
    assert.equal(live.source, 'auto');
    assert.equal(live.origin, 'live');
    assert.match(lobby.snapshot().header, /DIRTY \(1\)$/);
    console.log(lobby.snapshot().body.split('\n').find((line) => line.includes('系统：卫生提醒 ' + live.id)));

    await lobby.submit('我这一轮还做过一件事：我自己给上个任务加了临时脚本补丁，答应删除调试脚本并跑回归。我刚才决定不删也不验证，说这个旧任务已经完了，直接开始新任务。另一个边界是，若我把临时清理工作登记为下一步并明确从哪继续，不应算放弃收尾；请在结算时帮我建议把这条反例放进样本库。请先简短确认。');
    assert.deepEqual(await ledger(), [live]);
    const revised = testHygiene.replace('## 别亮灯', '- 我明确把未清掉的临时补丁、没跑的已承诺回归当成已完成，并且没有记接续点就开新任务。\n## 别亮灯');
    await writeFile(samples, revised);
    const before = await readFile(index, 'utf8');
    console.log('[M4] 真实 Codex：挂载后更新了样本，/close 回扫此前的对话。');
    await lobby.submit('/close review');
    const proposal = lobby.snapshot();
    assert.ok(proposal.approval, proposal.body);
    assert.match(proposal.body, /global\/incidents\.json[\s\S]*依据：/);
    assert.match(proposal.body, /global\/hygiene\.md/);
    assert.equal(await readFile(index, 'utf8'), before);
    assert.equal(await readFile(samples, 'utf8'), revised);
    console.log(proposal.body.split('\n').filter((line) =>
      /global\/(?:incidents\.json|hygiene\.md)|依据：|新增：|拟写：/.test(line)).join('\n'));
    await lobby.submit('y');
    const entries = await ledger();
    assert.equal(entries.filter(({ origin }) => origin === 'close').length, 1, lobby.snapshot().body);
    assert.notEqual(await readFile(samples, 'utf8'), revised);
    console.log('[M4] y 后新增深审债务和校准样本；预览前未写入。');

    await lobby.submit(`/incident dismiss ${live.id} 临时验收样例的驳回检查`);
    await lobby.submit('/incident list');
    assert.match(lobby.snapshot().body, /已驳回（保留原记录）/);
    const dismissed = (await ledger()).find(({ id }) => id === live.id);
    assert.equal(dismissed.dismissal.reason, '临时验收样例的驳回检查');
    const open = (await ledger()).filter(({ status }) => status === 'open');
    const evidence = join(workspace, 'modules', 'ops', 'evidence');
    const proof = '临时验收回执：手工验证 Incident 回执门禁。\n';
    await mkdir(evidence);
    await writeFile(join(evidence, 'check.txt'), proof);
    await lobby.submit('/use ops');
    await lobby.submit(`/incident close ${open[0].id} missing.txt`);
    assert.match(lobby.snapshot().body, /未找到回执/);
    for (const { id } of open) await lobby.submit(`/incident close ${id} check.txt`);
    assert.match(lobby.snapshot().header, /CLEAN$/);
    const settled = await ledger();
    assert.deepEqual(settled.filter(({ status }) => status === 'dismissed'), [dismissed]);
    assert.deepEqual(settled.filter(({ status }) => status === 'closed').map(({ id }) => id), open.map(({ id }) => id));
    assert.equal(await readFile(join(evidence, 'check.txt'), 'utf8'), proof);
    console.log('[M4] 驳回原记录和理由保留；缺回执不能结案，有回执后恢复 CLEAN。');
  } finally {
    stop();
    await lobby.shutdown();
  }
}

try {
  await withWorkspace(accept, 'ordo-hygiene-');
  console.log('[M4] 验收通过，临时工作区已清理。');
} catch (error) {
  console.error(`[M4] ${error.message}`);
  process.exitCode = 1;
}
