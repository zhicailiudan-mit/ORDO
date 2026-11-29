import { stewardReply, targetReply } from './steward-fixture.js';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import test from 'node:test';
import { assembleContext } from '../src/core/context.js';
import { formatCountdown, parseExamArgs } from '../src/core/exam.js';
import { openLobby } from '../src/core/lobby.js';
import { readGoal } from '../src/core/goal.js';
import { readSkillByName, scanSkills } from '../src/core/skills.js';
import { plain, widthOf } from '../src/tui/layout.js';
import { createPresenter } from '../src/tui/presenter.js';
import { driveTerminal, terminalFrame } from '../src/tui/terminal.js';
import { withWorkspace } from './workspace-fixture.js';
import { turnInterrupted } from '../src/adapters/codex-session.js';

const learningIntents = [
  ['实作', '我自己写的串口输出已出现，只想定位下一步，不要代写。', {ability:'本人给最小内核加一条可观察的输出',criterion:'运行后能看到新输出，已有启动现象直接引用',boundary:'先不研究多核与文件系统'}],
  ['排障', '页分配出现重叠，从这个现象一起查，不是考我。', {ability:'本人用一个小实验定位页分配重叠',criterion:'对照两次分配地址和释放后的现象',boundary:'先不深读通用分配器'}],
  ['论文', '我已写了一段自己的理解，帮我看这个取舍。', {ability:'本人修正笔记中对方法取舍的理解',criterion:'已有笔记能对应原文假设和反例，不重写整篇',boundary:'先不复现训练与性能实验'}],
  ['备考', '按我的备考目标做这道题，不要再让我讲一遍概念。', {ability:'本人做一道范围内的练习题',criterion:'按本题条件核对答案和关键步骤',boundary:'不扩展题外理论'}],
  ['浏览', '只看整体地图，今天不做任务。', null],
];

for (const [intent, question, target] of learningIntents) test(`${intent}走普通学习：按目的观察已有产出，不强制目标/提交/闭卷或制造掌握`,()=>withWorkspace(async workspace=>{
  const dir=join(workspace,'modules/os'), before=await Promise.all(['state.md','memory.md'].map(f=>readFile(join(dir,f),'utf8')));
  const observed='STATUS: 本人报告串口输出已出现，待定位下一步\n下一步：沿当前产物选择一个可观察的小步。\n';
  let calls=0, closing=0;
  const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async o=>{
    assert.match(o.context,/先用已有地图定位/);
    assert.doesNotMatch(o.context,/ordo_learning_target|ordo_update|hygiene.md/);assert.match(o.stewardContext,/产物或现象观察办法/);
    assert.match(o.context,/已有产物直接核对/);
    assert.match(o.context,/闭卷仅在本人显式使用 \/exam/);
    return {close(){},refreshContext(){},steward(text,options){
      return options.outputSchema.properties.posture ? targetReply(target) : this.send(text,undefined,options);
    },async send(text,delta,options){
      calls++;
      if(options?.outputSchema){
        closing++;assert.match(text,/引用本场确实已有的产物位置[\s\S]*普通产出不升级为掌握[\s\S]*自然结束/);
        const t=JSON.parse(text.slice(text.lastIndexOf('\n')+1)).turns[0];
        return JSON.stringify({state:intent==='实作'?{text:observed,evidence:[{turn:t.id,role:'user',quote:question}]}:null,memories:[],proposal:null,observations:[]});
      }
      assert.equal(text,question);
      return intent==='浏览'?'这是允许留白的整体地图，先看到这里。':'沿用你已有的成果，按当前目的观察，今天可以到这里。';
    }};
  }});
  try{
    await p.submit(question);
    assert.equal(calls,1,p.snapshot().text);assert.equal(p.snapshot().mode,'EXPLORE');assert.equal(p.snapshot().exam,undefined);
    assert.equal(p.snapshot().approval,false);assert.deepEqual(p.snapshot().learningTarget,target);
    assert.deepEqual(await readdir(join(dir,'evidence')),['example.txt']);
    await p.submit('/close');assert.ok(p.snapshot().home);assert.equal(closing,1);
    const after=await Promise.all(['state.md','memory.md'].map(f=>readFile(join(dir,f),'utf8')));
    assert.deepEqual(after,intent==='实作'?[observed.replace(/\n/g,'\r\n'),before[1]]:before);
    if(intent==='实作')assert.doesNotMatch(after[0],/PASS|已掌握|待考|欠账/);
    assert.deepEqual(await readdir(join(dir,'evidence')),['example.txt']);
  }finally{await p.shutdown();}
},'ordo-action-'));

const currentAbility = { ability: '能预测新进程是否共享地址空间', criterion: '在新情境中独立说明对象变化并解释共享条件', boundary: '不考汇编、位域数值与无关错误分支' };

const activeGateBody = `---
name: active-gate
description: 主动闭卷门禁考核协议。
---

# Active Gate
ACTIVE_GATE_IRON_LAW_MARKER
`;

const criticalAuditBody = `---
name: critical-audit
description: 批判性审查与压力测试。
---

# Critical Audit
CRITICAL_AUDIT_BODY_MARKER
`;

const examGoal = `# OS 目标
## 当前阶段标准
能独立解释机制并推演一个边界条件。
## 考核蓝图与禁考项
不考代码行号；用两个场景核对因果链。
<!-- ORDO:GOAL_DIGEST_START -->
把核心机制讲透。
<!-- ORDO:GOAL_DIGEST_END -->
`;

test('新学习模块通过清单与同一协议带读，不需要 Core 增加模块名分支',()=>withWorkspace(async workspace=>{
  const dir=join(workspace,'modules/papers'); await mkdir(join(dir,'skills'),{recursive:true});
  await writeFile(join(dir,'module.yaml'),'name: 论文研读\n');await writeFile(join(dir,'state.md'),'STATUS: 读设计\n');
  await writeFile(join(dir,'skills/design-reading.md'),'# 设计研读\n比较取舍。');
  let loaded=false;
  const p=await createPresenter(workspace,{initialModule:'papers',refreshEvery:0,connect:async o=>{
    assert.match(o.context,/相关专门方法按需加载/);assert.match(o.context,/skills\/design-reading.md/);
    return {close(){},steward:()=>targetReply(currentAbility),async send(){await o.loadSkill('design-reading');loaded=true;return '按本次材料讨论取舍。';}};
  }});
  try{await p.submit('比较设计');assert.ok(loaded);assert.deepEqual(p.snapshot().learningTarget,currentAbility);}
  finally{await p.shutdown();}
},'ordo-learning-'));

async function seedGlobalSkills(workspace) {
  await mkdir(join(workspace, 'global', 'skills', 'active-gate'), { recursive: true });
  await mkdir(join(workspace, 'global', 'skills', 'critical-audit'), { recursive: true });
  await writeFile(join(workspace, 'global', 'skills', 'active-gate', 'SKILL.md'), activeGateBody);
  await writeFile(join(workspace, 'global', 'skills', 'critical-audit', 'SKILL.md'), criticalAuditBody);
  await writeFile(join(workspace, 'modules', 'os', 'goal.md'), examGoal);
}

for(const fromTarget of [true,false])test(`显式闭卷不偷换实作标准：${fromTarget?'目标快照':'历史主题入口'}不适用时结束为未裁决，不发实作PASS或GAP`,()=>withWorkspace(async workspace=>{
  await seedGlobalSkills(workspace);
  const target=learningIntents[0][2],dir=join(workspace,'modules/os');
  const before=await Promise.all(['state.md','memory.md'].map(f=>readFile(join(dir,f),'utf8')));
  const context=[],sent=[];let opened=0, invalidPoints=fromTarget;
  const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async o=>{
    opened++;context.push(o.context);
    return {close(){},refreshContext(c){context.push(c);},steward:()=>targetReply(target),async send(text,delta,options){
      sent.push(text);
      if(options?.outputSchema){
        assert.ok(options.outputSchema.properties.verdict.enum.includes('UNASSESSED'));
        assert.match(text,/不能闭卷验证的实作[\s\S]*verdict 必须 UNASSESSED/);
        if(fromTarget)assert.ok(text.includes(target.criterion));
        return JSON.stringify({verdict:'UNASSESSED',topic:'串口输出实作',summary:'本场口头回答不能证明内核运行后出现新输出；原实作标准未被验证。',verified_points:invalidPoints?['不应混入通过点']:[],gaps:[]});
      }
      if(text==='普通动手'){return '沿用已有内核产物，由本人添加新输出。';}
      return '这个目标需要实际运行观察，不能用背诵替代。';
    }};
  }});
  try{
    await p.submit('普通动手');
    await p.submit(fromTarget?'/exam 30m':'/exam 30m 运行后出现新输出',fromTarget?{learningTarget:target}:undefined);
    assert.equal(p.snapshot().mode,'EXAM');assert.match(context.at(-1),/不能改成背诵[\s\S]*给实作发 PASS/);
    await p.submit('我可以口头讲输出流程，但这不证明已运行。');await p.submit('/exam end');
    if(invalidPoints){
      assert.equal(p.snapshot().mode,'EXAM');assert.equal(p.snapshot().approval,false);
      assert.match(p.snapshot().text,/未裁决不能同时登记通过点或盲区/);
      assert.deepEqual(await readdir(join(dir,'evidence')),['example.txt']);
      invalidPoints=false;await p.submit('/exam end');
    }
    assert.equal(p.snapshot().mode,'EXPLORE');assert.equal(p.snapshot().approval,false);assert.equal(opened,1);
    assert.match(p.snapshot().text,/本场未裁决，未写入考核回执或盲区/);
    assert.deepEqual(await Promise.all(['state.md','memory.md'].map(f=>readFile(join(dir,f),'utf8'))),before);
    assert.deepEqual(await readdir(join(dir,'evidence')),['example.txt']);
    assert.equal(p.snapshot().exam,undefined);
  }finally{await p.shutdown();}
},'ordo-exam-scope-'));

test('日常带读真实装配，普通追问不重复报目标；同目标新情境独立作答后才可确认裁决', () => withWorkspace(async workspace => {
  await seedGlobalSkills(workspace);
  const dir = join(workspace, 'modules/os'), originals = await Promise.all(['state.md','memory.md'].map(f=>readFile(join(dir,f),'utf8')));
  const requests = [], contexts = []; let report, count = 0, verdictInput;
  const p = await createPresenter(workspace, {initialModule:'os', refreshEvery:0, connect:async o=>{
    report = o.reportLearningTarget; assert.equal(report,undefined); contexts.push(o.context);
    return {close(){},refreshContext(c){contexts.push(c);},steward:()=>count===1?targetReply(currentAbility):stewardReply(),async send(text,delta,opts){
      requests.push(text);
      if(opts?.outputSchema){verdictInput=text; return JSON.stringify({verdict:'PASS',topic:'共享条件',summary:'本场独立解释了对象变化与边界。',verified_points:['现场预测并说明共享条件'],gaps:[]});}
      if(++count===1){await o.loadSkill('trace'); return '本次看共享条件，独立说明对象变化即可停。原答案不能搬入题面。';}
      if(count===2)return '你已作出的判断沿用，不重复测验。';
      return '给定新的分支条件，请独立预测。';
    }};
  }});
  try {
    assert.equal(p.snapshot().learningTarget,null);
    assert.match(contexts.join(''),/^$/); // Mounting alone is not a model request.
    await p.submit('读这一条进程创建路径');
    assert.match(contexts[0],/相关专门方法按需加载/);assert.equal(report,undefined);
    assert.equal(p.snapshot().entries.at(-1).receipt.skills[0].path,'skills/trace.md');
    assert.deepEqual(p.snapshot().learningTarget,currentAbility);
    await p.submit('所以这里共享对象？'); // no repeated tool call
    assert.deepEqual(p.snapshot().learningTarget,currentAbility);
    await writeFile(join(workspace,'global/quotes.md'),'- 无关等待语录 | 测试\n');
    await p.submit('/brief'); assert.deepEqual(p.snapshot().learningTarget,currentAbility);
    assert.deepEqual(await Promise.all(['state.md','memory.md'].map(f=>readFile(join(dir,f),'utf8'))), originals);
    assert.deepEqual((await readdir(join(dir,'evidence'))),['example.txt']);
    await p.submit('/exam 45m',{learningTarget:{...currentAbility}});
    assert.equal(p.snapshot().mode,'EXAM'); assert.equal(p.snapshot().learningTarget,null);
    const opening=requests.at(-1);
    for(const text of Object.values(currentAbility))assert.ok(opening.includes(text));
    assert.match(opening,/同范围的新情境/); assert.doesNotMatch(opening,/原答案不能搬入题面|你已作出的判断/);
    await p.submit('/exam end');
    assert.equal(p.snapshot().approval,false); assert.match(p.snapshot().text,/没有独立作答/);
    await p.submit('新情境仍由共享条件决定；先区分结构体与底层对象。');
    await p.submit('/exam end');
    assert.match(verdictInput,/只依据本场独立作答/);
    assert.ok(verdictInput.includes(currentAbility.criterion)); assert.ok(verdictInput.includes(currentAbility.boundary));
    assert.equal(p.snapshot().approvalKind,'exam');
    assert.deepEqual(await readdir(join(dir,'evidence')),['example.txt']);
    await p.submit('y'); assert.equal(p.snapshot().mode,'EXPLORE');
    assert.equal((await readdir(join(dir,'evidence'))).length,2);
    assert.equal(p.snapshot().learningTarget,null);
  } finally { await p.shutdown(); }
},'ordo-learning-'));

test('目标仅由成功的原模块轮次发布；暂停、换题、中断、材料更新与重挂均不误用旧目标', () => withWorkspace(async workspace=>{
  await seedGlobalSkills(workspace);
  let report, kind='set';
  const enter=Promise.withResolvers(), release=Promise.withResolvers();
  const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async o=>{
    report=o.reportLearningTarget;assert.equal(report,undefined);
    return {close(){},refreshContext(){},steward:()=>kind==='clear'?targetReply(null):targetReply(currentAbility),async send(){
      if(kind==='interrupt'){enter.resolve();await release.promise;throw Object.assign(Error('中断'),{code:turnInterrupted});}
      return '普通讲解或自然练习，不是考核。';
    }};
  }});
  try{
    await assert.rejects(async()=>report({target:currentAbility}));
    await p.submit('带读'); assert.deepEqual(p.snapshot().learningTarget,currentAbility);
    assert.equal(report,undefined);
    kind='clear'; await p.submit('暂停，换题'); assert.equal(p.snapshot().learningTarget,null);
    kind='set'; await p.submit('新主题');
    kind='interrupt'; const pending=p.submit('先看另一个机制'); await enter.promise;
    assert.equal(p.snapshot().learningTarget,null); release.resolve(); await pending;
    assert.equal(p.snapshot().learningTarget,null);
    kind='set'; await p.submit('恢复');
    await writeFile(join(workspace,'modules/os/goal.md'),examGoal+'\n本场材料有变化。\n');
    await p.submit('/brief'); assert.equal(p.snapshot().learningTarget,null);
    await p.submit('继续'); await p.submit('/list'); await p.submit('/use os');
    assert.deepEqual(p.snapshot().learningTarget,currentAbility,'同模块暂离保留原会话的目标');
    await p.submit('继续'); await p.submit('/use ops');
    assert.equal(p.snapshot().learningTarget,null);
  } finally { release.resolve(); await p.shutdown(); }
},'ordo-learning-'));

test('当前能力目标不能绕过无 goal 的范围确认；原有显式主题不混入该能力目标', () => withWorkspace(async workspace=>{
  await seedGlobalSkills(workspace); await unlink(join(workspace,'modules/os/goal.md'));
  let calls=0;const contexts=[];
  const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async o=>{
    contexts.push(o.context);
    return {close(){},refreshContext(c){contexts.push(c);},steward:()=>targetReply(currentAbility),async send(){calls++;return '本轮答复';}};
  }});
  try{
    await p.submit('深读');
    await p.submit('/exam 30m',{learningTarget:currentAbility});
    assert.equal(calls,1);assert.ok(p.snapshot().examRequest);assert.equal(p.snapshot().exam,undefined);
    assert.equal(p.snapshot().learningTarget,null);
    await p.submit('仅核对能力目标，不考汇编与数值。');
    assert.equal(calls,2);assert.equal(p.snapshot().mode,'EXAM');
    assert.ok(contexts.at(-1).includes(currentAbility.criterion));
    await p.submit('/exam abort');
    await p.submit('/exam 30m 手填其他主题');await p.submit('考设计不考实现细节');
    assert.match(contexts.at(-1),/考核主题：手填其他主题/);
    assert.doesNotMatch(contexts.at(-1),/本场冻结的能力目标/);
  } finally {await p.shutdown();}
},'ordo-learning-'));

test('双层 Skill 自动合并且同名模块优先；普通上下文只列清单不塞正文', () => withWorkspace(async (workspace) => {
  await seedGlobalSkills(workspace);
  const osDir = join(workspace, 'modules', 'os');
  const merged = await scanSkills(workspace, osDir);
  assert.deepEqual(merged.map(({ name, scope }) => [name, scope]), [
    ['trace', 'module'],
    ['active-gate', 'global'],
    ['critical-audit', 'global'],
  ]);
  const ctx = await assembleContext(workspace, { id: 'os', name: '操作系统', directory: osDir, resources: {} });
  assert.match(ctx, /skills\/trace\.md/);
  assert.match(ctx, /\[global\] active-gate.*主动闭卷门禁考核协议/);
  assert.match(ctx, /\[global\] critical-audit.*批判性审查与压力测试/);
  assert.doesNotMatch(ctx, /ACTIVE_GATE_IRON_LAW_MARKER|CRITICAL_AUDIT_BODY_MARKER/);

  // 同名模块专属覆盖全局 Skill
  await writeFile(join(osDir, 'skills', 'active-gate.md'), '---\nname: active-gate\ndescription: OS 专属闭卷\n---\nOS_LOCAL_ACTIVE_GATE\n');
  const overridden = await scanSkills(workspace, osDir);
  assert.equal(overridden.filter(({ id }) => id === 'active-gate').length, 1);
  assert.equal(overridden.find(({ id }) => id === 'active-gate').scope, 'module');
  const loaded = await readSkillByName(workspace, osDir, 'active-gate');
  assert.match(loaded.content, /OS_LOCAL_ACTIVE_GATE/);
}, 'ordo-exam-'));

test('考核参数保持兼容；ops 不启动考核或计时，学习模块照常使用', () => withWorkspace(async (workspace) => {
  await seedGlobalSkills(workspace);
  assert.deepEqual(parseExamArgs(''), { action: 'start', durationMs: 30 * 60_000, durationLabel: '30m', topic: '' });
  assert.deepEqual(parseExamArgs('45m 写时复制'), { action: 'start', durationMs: 45 * 60_000, durationLabel: '45m', topic: '写时复制' });
  assert.deepEqual(parseExamArgs('1h30m 页表'), { action: 'start', durationMs: 90 * 60_000, durationLabel: '1h30m', topic: '页表' });
  assert.deepEqual(parseExamArgs('写时复制'), { action: 'start', durationMs: 30 * 60_000, durationLabel: '30m', topic: '写时复制' });
  assert.match(parseExamArgs('5s').error, /10s 至 4h/);
  assert.equal(formatCountdown(90 * 60_000 - 1000), '1:29:59');
  assert.equal(formatCountdown(-42_000), '+00:42');

  const refreshed = [];
  const lobby = await openLobby(workspace, {
    async connect({ context }) {
      refreshed.push(context);
      return {
        async refreshContext(next) { refreshed.push(next); },
        async send(_input, delta) { delta?.('直接开考：请解释根因定位。'); return '直接开考：请解释根因定位。'; },
        async close() {},
      };
    },
  });
  try {
    await lobby.submit('/use ops');
    assert.match(lobby.snapshot().header, /MODE: GATE/);
    await lobby.submit('/exam 45m 根因排查');
    assert.match(lobby.snapshot().header, /MODE: GATE/);
    assert.match(lobby.snapshot().notice, /ops 不使用 EXAM/);
    assert.equal(refreshed.length, 0);
    await lobby.submit('/use os');
    await lobby.submit('/exam 45m 写时复制');
    assert.match(lobby.snapshot().header, /MODE: EXAM/);
    assert.equal(lobby.snapshot().exam.durationMs, 45 * 60_000);
    assert.match(refreshed.at(-1), /L4 ## 考核蓝图与禁考项[\s\S]*写时复制[\s\S]*ACTIVE_GATE_IRON_LAW_MARKER/);
    await lobby.submit('/exam abort');
    assert.match(lobby.snapshot().header, /MODE: EXPLORE/);
    assert.equal(lobby.snapshot().exam, undefined);
    await lobby.submit('继续普通排查');
    assert.match(refreshed.at(-1), /EXAM 闭卷考核已结束/);
  } finally {
    await lobby.shutdown();
  }
}, 'ordo-exam-'));

test('缺少目标先确认考核范围，不启动模型或倒计时；确认后可结束考核', () => withWorkspace(async (workspace) => {
  await seedGlobalSkills(workspace);
  await unlink(join(workspace, 'modules', 'os', 'goal.md'));
  const messages = [];
  const presenter = await createPresenter(workspace, { initialModule: 'os', refreshEvery: 0, async connect({ context }) {
    messages.push(context);
    return { async send(input) {
      messages.push(input);
      return '说明页表分级的依据。';
    }, async close() {} };
  } });
  try {
    await presenter.submit('/exam 30m 页表');
    assert.equal(messages.length, 0);
    assert.equal(presenter.snapshot().exam, undefined);
    assert.equal(presenter.snapshot().quickStart, false);
    assert.match(presenter.snapshot().note, /侧重.*禁考项.*开始计时/);
    await presenter.submit('/exam abort');
    assert.equal(presenter.snapshot().examRequest, undefined);
    await presenter.submit('/exam 30m 页表');
    await presenter.submit('侧重页表设计，不考位数背诵。');
    assert.match(messages[0], /本场侧重与禁考边界：侧重页表设计，不考位数背诵/);
    assert.equal(presenter.snapshot().mode, 'EXAM');
    assert.equal(presenter.snapshot().entries.filter(({ type }) => type === 'agent').at(-1).text, '说明页表分级的依据。');
  } finally { await presenter.shutdown(); }
}, 'ordo-exam-'));

test('纲领索引保留 CRLF 行号，跳过围栏；无摘要时不倾倒长章节', () => withWorkspace(async (workspace) => {
  const directory = join(workspace, 'modules', 'os'), goal = join(directory, 'goal.md');
  assert.equal(await readGoal(directory), undefined);
  await writeFile(goal, ['# 标题', '正文边界', '```md', '## 伪标题', '<!-- ORDO:GOAL_DIGEST_START -->', '```',
    '## 阶段', ...Array.from({ length: 40 }, (_, i) => `细则 ${i + 1}`)].join('\r\n'));
  const fallback = await readGoal(directory);
  assert.deepEqual(fallback.headings.map(({ line, title }) => [line, title]), [[1, '标题'], [7, '阶段']]);
  assert.equal(fallback.anchored, false);
  assert.equal(fallback.digest.split('\n').length, 15);
  assert.doesNotMatch(fallback.digest, /细则 40|正文边界/);
  await writeFile(goal, '# 总目标\n' + '细则\n'.repeat(26) + '末尾不注入\n');
  assert.doesNotMatch((await readGoal(directory)).digest, /末尾不注入/);
}, 'ordo-exam-'));

test('EXAM PASS 经 [y/n] 落盘 evidence/ 并实时刷新座舱计数；同日同主题自动避重', () => withWorkspace(async (workspace) => {
  await seedGlobalSkills(workspace);
  const verdict = {
    verdict: 'PASS',
    topic: 'Linux copy_mm 写时复制',
    summary: '核心数据结构、引用计数与写保护页表变更闭环。',
    verified_points: ['区分 CLONE_VM 共享与 dup_mm 独立地址空间', '解释 copy_pte_range 清写位触发缺页', '说明 _mapcount/refcount 回收边界'],
    gaps: [],
  };
  let verdictInput = '';
  const presenter = await createPresenter(workspace, {
    initialModule: 'os',
    refreshEvery: 0,
    async connect() {
      return {
        async refreshContext() {},
        async send(_input, delta, options) {
          if (options?.outputSchema) { verdictInput = _input; return JSON.stringify(verdict); }
          delta?.('请脱稿讲清 copy_mm 的两条分支。');
          return '请脱稿讲清 copy_mm 的两条分支。';
        },
        async close() {},
      };
    },
  });
  try {
    const initialEvidence = presenter.snapshot().cockpit.evidenceCount;
    assert.deepEqual(presenter.snapshot().cockpit.globalSkills, ['active-gate', 'critical-audit']);
    const briefText = terminalFrame(presenter.snapshot(), [], 0, Infinity, 70, 22).lines.map(plain).join('\n');
    assert.match(briefText, /3 skills \(2 global\)/);

    await presenter.submit('/exam 30m copy_mm');
    assert.equal(presenter.snapshot().mode, 'EXAM');
    assert.equal(presenter.snapshot().entries[0].text, '开始闭卷考核（30m · copy_mm）');
    await presenter.submit('普通 fork 不带 CLONE_VM，走 dup_mm 复制页表并清写位。');
    await presenter.submit('/close');
    assert.match(presenter.snapshot().note, /先用 \/exam end 结案/);

    // 在 EXAM 态下用 /explain 触发结案
    await presenter.submit('/explain');
    assert.match(verdictInput, /重新读取考核蓝图、禁考项和当前阶段标准.*适用的及格线/);
    assert.equal(presenter.snapshot().approval, true);
    assert.equal(presenter.snapshot().approvalKind, 'exam');
    assert.match(presenter.snapshot().body, /EXAM 结案裁决 · PASS[\s\S]*evidence\/\d{4}-\d{2}-\d{2}-/);

    await presenter.submit('y');
    assert.equal(presenter.snapshot().approval, false);
    assert.equal(presenter.snapshot().mode, 'EXPLORE');
    assert.equal(presenter.snapshot().cockpit.evidenceCount, initialEvidence + 1);
    const files = (await readdir(join(workspace, 'modules', 'os', 'evidence'))).filter((f) => f.endsWith('.md'));
    assert.equal(files.length, 1);
    const receipt = await readFile(join(workspace, 'modules', 'os', 'evidence', files[0]), 'utf8');
    assert.match(receipt, /# EXAM PASS · Linux copy_mm 写时复制[\s\S]*Verdict: PASS[\s\S]*dup_mm/);

    // 同日同主题第二次 PASS 不覆盖原回执
    await presenter.submit('/exam copy_mm');
    await presenter.submit('再次验证通过。');
    await presenter.submit('/exam end');
    await presenter.submit('y');
    const filesAfter = (await readdir(join(workspace, 'modules', 'os', 'evidence'))).filter((f) => f.endsWith('.md'));
    assert.equal(filesAfter.length, 2);
    assert.equal(presenter.snapshot().cockpit.evidenceCount, initialEvidence + 2);
  } finally {
    await presenter.shutdown();
  }
}, 'ordo-exam-'));

test('EXAM GAP 不写 evidence/，经 y 写入 memory.md 并立即进入座舱雷区', () => withWorkspace(async (workspace) => {
  await seedGlobalSkills(workspace);
  const gapVerdict = {
    verdict: 'GAP',
    topic: '上下文切换与锁释放',
    summary: '对 swtch() 交接前后 p->lock 由谁释放存在断层。',
    verified_points: [],
    gaps: ['混淆 sched() 持锁进入 swtch() 后由 scheduler() 释放 p->lock 的交接点（核对 kernel/proc.c:sched 与 scheduler）'],
  };
  const presenter = await createPresenter(workspace, {
    initialModule: 'os',
    refreshEvery: 0,
    async connect() {
      return {
        async refreshContext() {},
        async send(_input, delta, options) {
          if (options?.outputSchema) return JSON.stringify(gapVerdict);
          delta?.('请说明进入 swtch() 前后谁持有 p->lock？');
          return '请说明进入 swtch() 前后谁持有 p->lock？';
        },
        async close() {},
      };
    },
  });
  try {
    const beforeEvidence = presenter.snapshot().cockpit.evidenceCount;
    await presenter.submit('/exam 上下文切换');
    await presenter.submit('大概是在 swtch 里面释放的吧');
    await presenter.submit('/exam end');
    assert.equal(presenter.snapshot().approvalKind, 'exam');
    assert.equal(presenter.snapshot().exam.verdict, 'GAP');

    // 先测 n 放弃写入
    await presenter.submit('n');
    assert.equal(presenter.snapshot().mode, 'EXPLORE');
    assert.equal(presenter.snapshot().cockpit.evidenceCount, beforeEvidence);
    assert.doesNotMatch(await readFile(join(workspace, 'modules', 'os', 'memory.md'), 'utf8'), /scheduler\(\) 释放/);

    // 再测 y 写入 memory.md 并刷新座舱雷区
    await presenter.submit('/exam 上下文切换');
    await presenter.submit('还是不太确定');
    await presenter.submit('/exam end');
    await presenter.submit('y');
    assert.equal(presenter.snapshot().mode, 'EXPLORE');
    assert.equal(presenter.snapshot().cockpit.evidenceCount, beforeEvidence);
    assert.match(await readFile(join(workspace, 'modules', 'os', 'memory.md'), 'utf8'), /scheduler\(\) 释放 p->lock/);
    assert.ok(presenter.snapshot().cockpit.watchouts.some((item) => item.includes('scheduler() 释放 p->lock')));
  } finally {
    await presenter.shutdown();
  }
}, 'ordo-exam-'));

test('倒计时到点不打断流式回复或输入草稿，窄栏展示暖琥珀倒计时与朱红超时', (t) => withWorkspace(async (workspace) => {
  await seedGlobalSkills(workspace);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const release = Promise.withResolvers();
  const presenter = await createPresenter(workspace, {
    initialModule: 'os',
    refreshEvery: 0,
    async connect() {
      let calls = 0;
      return {
        async refreshContext() {},
        async send(_input, delta) {
          calls++;
          if (calls === 1) { delta?.('第一题：解释页表多级索引。'); return '第一题：解释页表多级索引。'; }
          delta?.('正在评估你的回答');
          await release.promise;
          delta?.('，请继续补齐 TLB 刷新时机。');
          return '正在评估你的回答，请继续补齐 TLB 刷新时机。';
        },
        async close() {},
      };
    },
  });
  const input = Object.assign(new PassThrough(), { setRawMode() {} });
  let painted = '';
  const output = Object.assign(new Writable({ write(chunk, _e, done) { painted += chunk; done(); } }), { columns: 70, rows: 24 });
  const running = driveTerminal(presenter, { input, output });
  try {
    await presenter.submit('/exam 30m 页表');
    const exam = presenter.snapshot().exam;
    const normal = terminalFrame(presenter.snapshot(), [], 0, 0, 70, 24, { clock: exam.startedAt + 28_000 });
    assert.match(plain(normal.lines[0]), /ORDO  os · EXAM · 29:32/u);
    assert.match(normal.lines[0], /38;2;212;154;74mEXAM · 29:32/u);
    assert.ok(normal.lines.every((line) => widthOf(line) < 70));

    // 用户输入草稿的同时正在进行一轮流式回复，推进时间越过 30m 触发超时
    const midTurn = presenter.submit('三级页表用虚拟地址高 27 位逐级索引');
    input.write('准备补充的草稿');
    await new Promise(setImmediate);
    t.mock.timers.tick(30 * 60_000 + 15_000);
    await new Promise(setImmediate);

    assert.equal(presenter.snapshot().exam.timedOut, true);
    assert.match(plain(painted), /准备补充的草稿/u);
    const overdue = terminalFrame(presenter.snapshot(), ['草', '稿'], 2, 0, 70, 24, { clock: exam.startedAt + 30 * 60_000 + 42_000 });
    assert.match(plain(overdue.lines[0]), /EXAM · \+00:42 超时/u);
    assert.match(overdue.lines[0], /38;2;229;72;77mEXAM · \+00:42 超时/u);
    assert.match(plain(overdue.lines.join('\n')), /EXAM 时间到/);

    // 流式回复未被截断，正常完成
    release.resolve();
    await midTurn;
    assert.match(presenter.snapshot().entries.at(-1).text, /TLB 刷新时机/);
  } finally {
    release.resolve();
    input.end();
    await running;
  }
}, 'ordo-exam-'));

test('/close 提示词包含四层职责分离、合并 Skill 清单与轻量演进观察钩子', () => withWorkspace(async (workspace) => {
  await seedGlobalSkills(workspace);
  let closePrompt = '';
  const lobby = await openLobby(workspace, {
    async connect() {
      return {
        async send(input, delta, options) {
          if (!options?.outputSchema) { delta?.('已讨论内核源码阅读。'); return '已讨论内核源码阅读。'; }
          closePrompt = input;
          return JSON.stringify({
            state: 'STATUS: 完成内核阅读\n下一步：继续页表。',
            memory: { entries: ['Skill 观察：多次需要对照两个分支字段差异（后续可用 create-skill 锻造）'], reason: '反复出现的方法需求' },
            skills: [],
            hygiene: { incidents: [], sample: null },
            goal_check: { drift: '偏离阶段任务，转去完善配色。', calibration: '实际复测已满足本阶段标准。' },
          });
        },
        async close() {},
      };
    },
  });
  try {
    await lobby.submit('/use os');
    await lobby.submit('分析这两条路径');
    await lobby.submit('/close review');
    assert.match(closePrompt, /四层职责分离/);
    assert.match(closePrompt, /严禁把未验证的猜测/);
    assert.match(closePrompt, /轻量 Skill 演进观察/);
    assert.match(closePrompt, /\[global\] critical-audit/);
    assert.match(closePrompt, /最新 goal\.md 摘要[\s\S]*把核心机制讲透/);
    assert.doesNotMatch(closePrompt, /不考代码行号/);
    assert.equal(lobby.snapshot().approval, true);
    assert.match(lobby.snapshot().body, /Skill 观察/);
    assert.match(lobby.snapshot().body, /目标偏航：偏离阶段任务[\s\S]*\[GOAL校准建议\].*\/open goal/);
    await lobby.submit('y');
    assert.equal(await readFile(join(workspace, 'modules', 'os', 'goal.md'), 'utf8'), examGoal);
  } finally {
    await lobby.shutdown();
  }
}, 'ordo-exam-'));
