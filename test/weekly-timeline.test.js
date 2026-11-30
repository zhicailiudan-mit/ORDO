import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withWorkspace } from './workspace-fixture.js';
import { createJournal } from '../src/core/session-log.js';
import { weeklyReview, reviewSource } from '../src/core/weekly-review.js';
import { weeklyTimeline } from '../src/core/weekly-timeline.js';

test('周时间线按真实会话交织，归档不抹除历史、考场和私域不入公共轨道', () => withWorkspace(async workspace => {
  const directory=join(workspace,'modules/os');
  const first=createJournal(directory),second=createJournal(directory);
  const a=await first.begin({text:'谁拥有这个对象？'});
  await first.finish(a,{text:'先核对所有权，再跟踪转移。'});
  const b=await first.begin({text:'什么条件下不适用？'});
  await first.finish(b,{text:'对象已释放时不沿用旧引用。'});
  const c=await second.begin({text:'换一个场景核对。'});
  await second.finish(c,{text:'这是另一个场次。'});
  await first.finish(await first.begin({text:'闭卷内容',mode:'EXAM'}),{text:'不能泄露'});
  await second.begin({text:'未完成的草稿'});
  const ops=createJournal(join(workspace,'modules/ops'));
  await ops.finish(await ops.begin({text:'跨模块讨论'}),{text:'工程记录'});
  await writeFile(join(directory,'module.yaml'),'name: 已归档学科\narchivedAt: 2026-12-01T00:00:00Z\n');
  const review=await weeklyReview(workspace);
  assert.equal(review.timeline.sessions.length,3);
  assert.deepEqual(review.timeline.sessions.filter(s=>s.moduleId==='os').map(s=>s.turns.length).sort(),[1,2]);
  assert.ok(review.timeline.modules.find(m=>m.id==='os').archivedAt);
  assert.doesNotMatch(JSON.stringify(review),/闭卷内容|未完成的草稿/);
  const source=await reviewSource(workspace,'os',{key:'sessions/active.jsonl',id:a});
  assert.equal(source.question,'谁拥有这个对象？');assert.equal(source.answer,'先核对所有权，再跟踪转移。');
  assert.equal(source.sessionId,first.session);
  await writeFile(join(directory,'module.yaml'),'name: 私人\nprivate: true\n');
  assert.ok((await weeklyReview(workspace)).timeline.sessions.every(s=>s.moduleId!=='os'));
  await assert.rejects(reviewSource(workspace,'os',{key:'sessions/active.jsonl',id:a}),/不存在/);
}));

test('共性只从带真实来源的已存归并/待审提取，不凭关键词虚构连线', () => {
  const at='2026-11-30T09:00:00.000Z',range={start:'2026-11-30T00:00:00.000Z',end:'2026-12-07T00:00:00.000Z'};
  const rule={when:'遇到新机制',structure:'核对对象与输入输出',whenNot:'局部事实不重画全景',evidence:[{turn:'t1',role:'user',quote:'先看对象'}]};
  const insert='- 认知 When：遇到新机制\n  Structure：核对对象与输入输出\n  When NOT：局部事实不重画全景\n';
  const promotion={id:'pending',kind:'global_promotion',peerModule:'ops',peerQuote:'核对对象',insert,
    after:'- When：别的规则\n  Structure：无关全局规则\n  When NOT：不适用\n'+insert,evidence:rule.evidence};
  const rows=[{module:{id:'os',name:'学科'},items:[{at,source:{id:'t1'},turn:{sessionId:'s1',startedAt:at,question:'先看对象',answer:'核对输入输出'}}],
    book:{history:[{id:'accepted',kind:'consolidation',axioms:[rule],acceptedAt:at,evidence:rule.evidence}],pending:promotion}},
    {module:{id:'ops',name:'工程'},items:[],book:{history:[]}}];
  const timeline=weeklyTimeline(rows,range);
  assert.equal(timeline.connections.length,2);
  assert.equal(timeline.connections[1].status,'pending');
  assert.deepEqual(timeline.connections[1].moduleIds,['os','ops']);
  assert.doesNotMatch(JSON.stringify(timeline.connections),/无关全局规则/);
  rows[0].book.pending.peerModule='private';
  assert.equal(weeklyTimeline(rows,range).connections.length,1);
});
