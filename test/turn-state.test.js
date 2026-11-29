import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { filterHygieneReply } from '../src/core/hygiene.js';
import { createDialogue } from '../src/core/dialogue.js';
import { assembleContext } from '../src/core/context.js';
import { scanModules } from '../src/core/modules.js';
import { readJournal, recentJournal } from '../src/core/session-log.js';
import { turnBasis } from '../src/core/workbench.js';
import { createPresenter } from '../src/tui/presenter.js';
import { bridge } from '../src/web/bridge.js';
import { withWorkspace } from './workspace-fixture.js';

const state='[[STATE: layer=mechanism | assumed=已知 epoll 的就绪队列]]';
const episode='[[EPISODE: kind=mismatch | reason=本人明确说尚未理解就绪队列]]';
const posture={layer:'mechanism',assumed:'已知 epoll 的就绪队列',episode:{kind:'mismatch',reason:'本人明确说尚未理解就绪队列'}};
const permutations=xs=>xs.length ? xs.flatMap((x,i)=>permutations(xs.filter((_,j)=>i!==j)).map(t=>[x,...t])) : [[]];

test('四种尾标任意混排：每个流式半前缀均隐藏，完成后独立提取',()=>{
  const controls=[state,episode,'[[HYGIENE_FLAG: 真实卫生盲区]]','[[INCIDENT_REOPEN: INC-1 | 同场复测又失败]]'];
  for(const order of permutations(controls)) {
    const reply='继续看队列。\r\n'+order.join('\r\n')+'\r\n';
    for(let n=1;n<=reply.length;n++) {
      const part=filterHygieneReply(reply.slice(0,n),true);
      assert.doesNotMatch(part.text,/\[|STATE|EPISODE|HYGIENE_FLAG|INCIDENT_REOPEN/);
      assert.deepEqual(part.flags,[]);assert.deepEqual(part.reopens,[]);
      assert.equal(part.turnState,undefined);assert.equal(part.episode,undefined);
    }
    const done=filterHygieneReply(reply);
    assert.equal(done.text.trim(),'继续看队列。');
    assert.deepEqual(done.turnState,{layer:posture.layer,assumed:posture.assumed});assert.deepEqual(done.episode,posture.episode);
    assert.deepEqual(done.flags,['真实卫生盲区']);assert.deepEqual(done.reopens,[{id:'INC-1',reason:'同场复测又失败'}]);
  }
});

test('围栏、引用与内联示例不误删记账；只有尾部有效，非法坐标静默丢弃',()=>{
  for(const fence of ['```','~~~~']) {
    const example=fence+'text\n'+state+'\n'+episode+'\n'+fence;
    for(let n=1;n<=example.length;n++) assert.equal(filterHygieneReply(example.slice(0,n),true).text,example.slice(0,n));
    assert.equal(filterHygieneReply(example).text,example);
    assert.equal(filterHygieneReply(example).turnState,undefined);
    assert.equal(filterHygieneReply(example).episode,undefined);
  }
  for(const example of ['> '+state,'    '+state,'示例 '+episode]) assert.equal(filterHygieneReply(example).text,example);
  assert.equal(filterHygieneReply(state+'\n正文继续').turnState,undefined);
  for(const invalid of ['layer=wide | assumed=队列','layer=local | assumed=clarify','layer=local | assumed=followup',
    'layer=local | assumed=continue','layer=local | assumed=','layer=local | assumed='+'长'.repeat(81),'layer=local | assumed=队列\u202e']) {
    const done=filterHygieneReply('正文\n[[STATE: '+invalid+']]\n'+episode);
    assert.equal(done.text.trim(),'正文');assert.equal(done.turnState,undefined);assert.deepEqual(done.episode,posture.episode);
  }
  assert.equal(filterHygieneReply('正文\n'+state+'\n[[EPISODE: kind=guess | reason=猜测下一步]]').episode,undefined);
  assert.equal(filterHygieneReply('正文\n[[STATE: malformed').text.trim(),'正文');
  for(const incomplete of ['[[','[[STA','[[STATE','[[STATE broken','[[EPISO','[[EPISODE malformed'])
    assert.equal(filterHygieneReply('正文\n'+incomplete).text.trim(),'正文');
  assert.deepEqual(filterHygieneReply('正文\n[[STATE: layer=skeleton | assumed=none]]').turnState,{layer:'skeleton',assumed:'none'});
});

test('仅 managed 工程模块注入清醒态协议，原 ordo_update 契约仍存在',()=>withWorkspace(async workspace=>{
  const module=(await scanModules(workspace)).find(m=>m.id==='os');
  assert.doesNotMatch(await assembleContext(workspace,module),/\[\[STATE:/);
  const context=await assembleContext(workspace,module,{managed:true});
  assert.match(context,/\[\[STATE:/);assert.match(context,/ordo_update/);assert.match(context,/临时换展示粒度/);
  assert.match(context,/默认空手直答/);assert.match(context,/不自行读路径代替加载/);
  assert.match(context,/上轮前提/);assert.match(context,/本轮成功落盘后核验发布/);
  assert.doesNotMatch(context,/ordo_note/);
  assert.doesNotMatch(await assembleContext(workspace,{...module,foreground:{provider:'agy'}},{managed:true}),/\[\[STATE:|\[\[EPISODE:/);
}));

test('成功普通轮坐标落 complete、completedTurns、lastJournalTurn；私域/EXAM/失败不记',()=>withWorkspace(async workspace=>{
  const directory=join(workspace,'modules/os');
  let provider='codex',fail=false;
  const dialogue=createDialogue({workspace,directory,foreground:()=>({provider}),connect:async()=>({
    close(){},refreshContext(){},send(_text,emit){
      const reply='按输入改讲队列。\n'+state+'\n'+episode;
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
    send(_text,emit){const reply='解释队列。\n'+state+'\n'+episode;emit(reply);return reply;}})});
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
