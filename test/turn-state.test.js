import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseStewardTurn } from '../src/core/steward.js';
import { stewardReply } from './steward-fixture.js';
import { createDialogue } from '../src/core/dialogue.js';
import { assembleContext, loadModuleContext } from '../src/core/context.js';
import { scanModules } from '../src/core/modules.js';
import { readJournal, recentJournal } from '../src/core/session-log.js';
import { turnBasis } from '../src/core/workbench.js';
import { createPresenter } from '../src/tui/presenter.js';
import { bridge } from '../src/web/bridge.js';
import { withWorkspace } from './workspace-fixture.js';

const posture={layer:'mechanism',assumed:'已知 epoll 的就绪队列',episode:{kind:'mismatch',reason:'本人明确说尚未理解就绪队列'}};

test('结构化姿态逐字段容错，不从正文提取标签',()=>{
  for(const layer of ['overview','mechanism','local','skeleton','concept'])
    assert.deepEqual(parseStewardTurn(stewardReply({posture:{layer,assumed:'已知队列'}}),{learning:true}).turnState,{layer,assumed:'已知队列'});
  for(const assumed of ['', 'continue', 'follow-up', 'clarify', 'followup', 'a'.repeat(81)]){
    const parsed=parseStewardTurn(stewardReply({posture:{layer:'mechanism',assumed},episode:posture.episode,steer:'先抽离具体代码解释通用模型。'}),{learning:true});
    assert.equal(parsed.turnState,undefined);assert.deepEqual(parsed.episode,posture.episode);assert.ok(parsed.steer);
  }
  assert.throws(()=>parseStewardTurn('not JSON',{learning:true}));
  assert.equal(parseStewardTurn(stewardReply({steer:'a'.repeat(161)}),{learning:true}).steer,null);
});

test('双脑上下文隔离，左脑只读纯对话，右脑持有卫生与元认知协议',()=>withWorkspace(async workspace=>{
  const module=(await scanModules(workspace)).find(m=>m.id==='os');
  const {context,stewardContext}=await loadModuleContext(workspace,module,{managed:true});
  assert.doesNotMatch(context,/\[\[STATE|\[\[EPISODE|HYGIENE_FLAG|INCIDENT_REOPEN|incidents.json|hygiene.md|ordo_update|ordo_learning_target|ordo_note/);
  assert.match(context,/默认空手直答/);assert.match(context,/不自行读路径代替加载/);
  assert.match(stewardContext,/Steward[\s\S]*可证伪[\s\S]*execution_lapse[\s\S]*dismissed/);
  const ops=(await scanModules(workspace)).find(m=>m.id==='ops');
  assert.match((await loadModuleContext(workspace,ops,{managed:true})).context,/hygiene.md/);
  assert.equal((await loadModuleContext(workspace,{...module,foreground:{provider:'agy'}},{managed:true})).stewardContext,undefined);
}));

test('成功普通轮坐标落 complete、completedTurns、lastJournalTurn；私域/EXAM/失败不记',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os');
  let provider='codex',fail=false;
  const dialogue=createDialogue({workspace,directory,foreground:()=>({provider}),connect:async()=>({
    close(){},refreshContext(){},steward:()=>stewardReply({posture:{layer:posture.layer,assumed:posture.assumed},episode:posture.episode}),send(_text,emit){
      const reply='按输入改讲队列。';
      for(const char of reply)emit(char);
      if(fail)throw Error('isolated failure');
      return reply;
    },
  })});
  try {
    await dialogue.speak('尚未理解就绪队列',reply=>assert.doesNotMatch(reply,/\[|STATE|EPISODE/));
    assert.deepEqual(turnBasis(dialogue.lastJournalTurn).posture,posture);
    assert.deepEqual(turnBasis(dialogue.completedTurns[0]).posture,posture);
    let records=await readJournal(directory);
    assert.deepEqual(turnBasis(records.turns[0]).posture,posture);
    assert.deepEqual(turnBasis((await recentJournal(directory))[0]).posture,posture);
    provider='agy';await dialogue.speak('私域问题',()=>{});
    assert.equal(dialogue.lastJournalTurn.turnState,undefined);assert.equal(dialogue.completedTurns.at(-1).episode,undefined);
    provider='codex';await dialogue.speak('考场问题',()=>{},[],{mode:'EXAM'});
    assert.equal(dialogue.lastJournalTurn.turnState,undefined);
    fail=true;await assert.rejects(dialogue.speak('失败问题',()=>{}),/isolated failure/);
    records=await readJournal(directory);
    assert.deepEqual(records.turns.map(t=>Boolean(t.turnState)),[true,false,false,false]);
    assert.equal(records.turns.at(-1).status,'interrupted');
    assert.doesNotMatch(records.turns.map(t=>t.assistant).join(''),/\[\[STATE|\[\[EPISODE/);
    assert.equal(turnBasis({}).posture,null);
    const events=(await readFile(join(directory,'sessions/active.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(events.filter(e=>e.turnState).length,1);assert.equal(events.find(e=>e.turnState).kind,'complete');
  } finally {await dialogue.close();}
}));

test('实际桥接当前/重挂显示 posture，私域与 EXAM 隐藏 basis，历史无坐标不补造',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os');
  await mkdir(join(workspace,'global/skills/active-gate'),{recursive:true});
  await writeFile(join(workspace,'global/skills/active-gate/SKILL.md'),'只按本场作答裁决。');
  const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async()=>({close(){},refreshContext(){},
    steward:()=>stewardReply({posture:{layer:posture.layer,assumed:posture.assumed},episode:posture.episode}),
    send(_text,emit){const reply='解释队列。';emit(reply);return reply;}})});
  const b=bridge(p);
  try {
    await b.ready();await p.submit('尚未理解队列');
    const first=b.snapshot().entries.at(-1);assert.deepEqual(first.basis.posture,posture);
    await p.submit('/list');await p.submit('/use os');await b.ready();
    assert.deepEqual(b.snapshot().entries.find(e=>e.turnId===first.turnId && e.role==='assistant').basis.posture,posture);
    await p.submit('/exam 1m 队列');assert.ok(b.snapshot().entries.every(e=>!Object.hasOwn(e,'basis')));
    await p.submit('/exam abort');await p.submit('/list');
    await writeFile(join(directory,'module.yaml'),'name: 隔离私域\nforeground: {provider: agy, model: private}\n');
    await p.submit('/use os');await b.ready();
    assert.ok(b.snapshot().entries.every(e=>!Object.hasOwn(e,'basis')));
  } finally {b.dispose();await p.shutdown();}
}));
