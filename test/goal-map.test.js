import assert from 'node:assert/strict';
import test from 'node:test';
import { link, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGoalMap, readGoalMap } from '../src/core/goal-map.js';
import { proposeExamSettlement, saveExamSettlement, examSettlementPreview } from '../src/core/exam.js';
import { moduleLedger } from '../src/core/workbench.js';
import { withWorkspace } from './workspace-fixture.js';

const charter=[
  '# 工程主线','**最终目标：** 独立维护一个服务。','# 阶段路线','阶段之间允许交叉。',
  '## Phase 1：Observe','### 观察状态','**阶段目标：**','能够定位变化发生在哪里。',
  '**主要学习任务：**','1. 取样。','2. 时间戳。','不要求逐字背诵命令。',
  '**参考资料：**','- 一本参考书','**高层验收标准：**','- 独立解释一次故障。',
  '## Phase 2：Recover','### 恢复运行','**阶段目标：**','从中断恢复。','**主要学习任务：**','1. 取样。','2. 回滚。',
  '**研究原则：**','适用时参考：','- 备用环境','**高层验收标准：**','- 实测恢复。',
  '# 优先级','- P0：必须掌握。','- P1：按需研究。','<!-- ORDO:GOAL_DIGEST_START -->',
  '## Phase 3：不重复渲染的摘要','<!-- ORDO:GOAL_DIGEST_END -->',
  '~~~markdown','## Phase 4：示例，不是路线','~~~',
].join('\n');
const pass=topic=>({kind:'PASS',topic,at:'2026-11-26',detail:'能独立解释和验证。',source:'evidence/test.md'});

test('路线把任务放回阶段，并保留验收、可略读边界与各自的原文行',()=>{
  const m=buildGoalMap(charter);
  assert.equal(m.mode,'phases');
  assert.deepEqual(m.stages.map(s=>[s.label,s.title]),[['Phase 1','观察状态'],['Phase 2','恢复运行']]);
  assert.equal(m.purpose.text,'独立维护一个服务。');
  const [a,b]=m.stages;
  assert.equal(a.aimRef,'goal.md:8');
  assert.deepEqual(a.topics.map(x=>x.title),['取样。','时间戳。']);
  assert.equal(a.topics[1].ref,'goal.md:11');
  assert.equal(a.criteria[0].ref,'goal.md:16');
  assert.equal(a.limits[0].text,'不要求逐字背诵命令。');
  assert.equal(b.topics.length,2,'研究原则的举例不充当任务');
  assert.deepEqual(m.guidance.map(g=>g.ref),['goal.md:4','goal.md:30','goal.md:31']);
  assert.equal(m.truncated,false);
});

test('只在明确定位时连到断点和考核，重复名称、泛泛提及和待复习都不标掌握',()=>{
  const p=buildGoalMap(charter).stages[1];
  const options={status:'STATUS: 当前阶段：Phase 2',checkpoint:'尝试逐步回退。',evidence:[
    pass(p.topics[0].examTopic),pass('取样'),pass('讨论如何采样和回滚'),pass('时间戳'),
  ]};
  const m=buildGoalMap(charter,options);
  assert.equal(m.current.nodeId,p.id);
  assert.equal(m.current.text,options.checkpoint);
  assert.deepEqual(m.evidence.map(e=>e.nodeId),[p.topics[0].id,null,null,m.stages[0].topics[1].id]);
  assert.equal(buildGoalMap(charter,{checkpoint:'之后再到 Phase 2',status:'准备练习回滚'}).current.nodeId,null);
  assert.equal(buildGoalMap(charter,{checkpoint:p.topics[0].ref}).current.nodeId,p.topics[0].id);
});

test('无阶段格式回退到原文分区，围栏、摘要和资料列表不会变成任务',()=>{
  const m=buildGoalMap('# 网络\n## 第一站\n从协议出发。\n- 独立分析握手。\n## 禁考项\n- 背诵字段偏移。');
  assert.equal(m.mode,'outline');assert.equal(m.stages[0].aim,'从协议出发。');
  assert.equal(m.stages[0].topics[0].title,'独立分析握手。');
  assert.equal(m.stages[1].limits[0].ref,'goal.md:6');assert.equal(m.stages[1].topics.length,0);
  const flat=buildGoalMap('- 确定接口\n- 测量耗时');
  assert.equal(flat.stages[0].topics.length,2);assert.notEqual(flat.stages[0].id,flat.stages[0].topics[0].id);
  assert.equal(buildGoalMap('<!-- 只有注释 -->'),null);
  assert.equal(buildGoalMap('## Stage 1: Systems\n### 协议\n- 追踪握手').stages[0].title,'Systems');
});

test('提问引用过只接受最近普通问答的明确标题与行号配对，不能替人判定掌握',()=>{
  const [s1,s2]=buildGoalMap(charter).stages, t=s1.topics[1], repeated=s1.topics[0];
  const q=n=>`「${n.title}」（${n.ref}）`;
  const past=[{turnId:'outside-window',text:q(s1)}];
  const discussion=Array.from({length:30},(_,i)=>({turnId:'t'+i,text:'读过一些相关资料。'}));
  Object.assign(discussion[0],{text:'我想深入'+q(t)+'。'});
  Object.assign(discussion[1],{text:'沿'+q(s2)+'的主线继续。本场先略过：'+q(s1)+'。'});
  Object.assign(discussion[2],{text:'只贴链接 '+s1.ref+'，以及标题「'+s1.title+'」，没有声明对应关系。'});
  Object.assign(discussion[3],{text:'仅提过「'+s1.title+'」。去看另一节 '+s2.ref+'。'});
  Object.assign(discussion[4],{text:'不按相同题名猜归属：'+q(repeated)+'。'});
  Object.assign(discussion[5],{text:'我想深入'+q(t)+'。Sensitive private words.'});
  const m=buildGoalMap(charter,{discussions:[...past,...discussion]});
  assert.deepEqual(m.discussed,[{nodeId:t.id,turnId:'t5'},{nodeId:s2.id,turnId:'t1'}]);
  assert.equal(m.evidence.length,0);assert.ok(!JSON.stringify(m).includes('Sensitive private words.'));
});

test('只读取当前模块的普通 goal.md；无文件、外部硬链接、超大文本均有明确结果',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'ordo-goal-map-')),file=join(dir,'goal.md');
  try {
    assert.equal(await readGoalMap(dir),null);
    await writeFile(file,charter);
    assert.equal((await readGoalMap(dir)).stages.length,2);
    const other=join(dir,'other.md');await link(file,other);
    await assert.rejects(readGoalMap(dir),/普通文件/);
    await rm(file);await writeFile(file,'x'.repeat(512*1024+1));
    await assert.rejects(readGoalMap(dir),/512 KiB/);
  } finally {await rm(dir,{recursive:true,force:true});}
});

test('从节点选题后，PASS 与 GAP 按原选题归位，同时保留判定实际覆盖的范围',()=>withWorkspace(async workspace=>{
  const module={id:'os',name:'操作系统',directory:join(workspace,'modules/os')};
  const n=buildGoalMap(charter).stages[1].topics[0];
  const exam={topic:n.examTopic,startedAt:Date.now(),durationLabel:'30m'};
  const actual='只考到一项更小的行为';
  for(const verdict of ['PASS','GAP']) {
    const session={send:async()=>JSON.stringify({verdict,topic:actual,summary:'独立完成对比。',
      verified_points:['能解释一次取样。'],gaps:['需要解释两次取样的差异。']})};
    const proposal=await proposeExamSettlement({module,exam,session,transcript:[]});
    assert.ok(examSettlementPreview(proposal).includes('原选主题：'+n.examTopic));
    await saveExamSettlement(proposal);
  }
  const {evidence}=await moduleLedger(module);
  const m=buildGoalMap(charter,{evidence});
  assert.deepEqual(m.evidence.map(r=>r.kind).sort(),['GAP','PASS']);
  for(const r of m.evidence){
    assert.equal(r.nodeId,n.id);assert.equal(r.link,'selected');
    assert.equal(r.topic,actual);assert.equal(r.requestedTopic,n.examTopic);
  }
},'ordo-goal-receipts-'));
