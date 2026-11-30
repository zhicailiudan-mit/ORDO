import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture } from './v1-fixture.js';
import { validate } from '../src/web/request-guards.js';
import { createPresenter } from '../src/tui/presenter.js';
import { withWorkspace } from './workspace-fixture.js';
import { recentJournal } from '../src/core/session-log.js';
import { createJournal, recoveryTurns } from '../src/core/session-log.js';
import { readModule, moduleDetail } from '../src/core/modules.js';
import { renderNote } from '../src/core/notes.js';
import { growthSnapshot } from '../src/core/growth.js';
import { localDay } from '../src/core/persona.js';
import { initializeWorkspace } from '../src/web/resident-headless.js';
import { readSkillByName } from '../src/core/skills.js';

test('记忆工作集分开规则、边界、原话与来源，手机/私域不能读取',()=>fixture(async({workspace,request,phone})=>{
  await request('/api/modules','POST',{id:'memory-test',name:'记忆测试',recipe:'study'});
  const dir=join(workspace,'modules/memory-test');
  const content='- When：进入陌生机制时\r\n  Structure：先定位对象与状态交接，再选择路径。\r\n  When NOT：局部追问不重画全景。\r\n\r\n- 旧的原话条目\r\n';
  await writeFile(join(dir,'memory.md'),content);await mkdir(join(dir,'sessions'),{recursive:true});
  const ref={turn:'old-turn',role:'user',quote:'先给对象关系'};
  await writeFile(join(dir,'sessions/evolution.json'),JSON.stringify({cursor:0,pending:null,recent:[],history:[{id:'c-memory',kind:'consolidation',file:'memory.md',decision:'accepted',after:content,evidence:[ref],axioms:[{when:'进入陌生机制时',structure:'先定位对象与状态交接，再选择路径。',whenNot:'局部追问不重画全景。',evidence:[ref]}]}]}));
  const url='/api/modules/memory-test/memory-workbench',r=await request(url);
  assert.equal(r.status,200);validate('MemoryWorkbench',r.data);
  const layer=r.data.layers[0];assert.equal(layer.rules.length,1);assert.equal(layer.rules[0].provenance,'linked');
  assert.equal(layer.rules[0].evidence[0].turnId,'old-turn');assert.equal(layer.rawNotes[0].text,'旧的原话条目');
  assert.equal((await request(url,'GET',undefined,phone)).status,403);
  await request('/api/modules','POST',{id:'memory-private',name:'私域',recipe:'private-life'});
  assert.equal((await request('/api/modules/memory-private/memory-workbench')).status,404);
}));

test('未挂载模块也可本地画路线；草案预览不写目标、不挂载、不调用模型', () => fixture(async ({ workspace, request, phone, p }) => {
  const content = '# 网络分析\n## Phase 1：解释连接\n### 学习任务\n- 画出链路\n### 验收标准\n- 独立解释超时反例\n';
  await request('/api/modules', 'POST', { id: 'network', name: '网络', recipe: 'study', goalText: content });
  const url = '/api/modules/network/goal-map';
  const map = await request(url);
  assert.equal(map.status, 200);
  assert.equal(map.data.stages[0].title, '解释连接');
  assert.equal(map.data.stages[0].topics[0].ref, 'goal.md:4');
  const draft = content.replaceAll('解释连接', '定位故障');
  const preview = await request('/api/modules/network/goal-preview', 'POST', { content: draft });
  assert.equal(preview.status, 200); assert.equal(preview.data.stages[0].title, '定位故障');
  assert.equal(await readFile(join(workspace, 'modules/network/goal.md'), 'utf8'), content);
  assert.equal((await request('/api/state')).data.module, null);
  assert.equal((await request(url, 'GET', undefined, phone)).status, 403);
  assert.equal((await request('/api/modules/network/goal-preview', 'POST', { content: draft }, phone)).status, 403);
  assert.equal((await request('/api/modules/network/goal-preview', 'POST', { content: draft, write: true })).status, 400);
  await request('/api/modules', 'POST', { id: 'private', name: '私域', recipe: 'private-life' });
  assert.equal((await request('/api/modules/private/goal-map')).status, 404);
  assert.equal((await request('/api/modules/private/goal-preview', 'POST', { content: draft })).status, 404);
  await p.submit('/use network'); await p.submit('/exam');
  assert.equal((await request(url)).status, 409);
  assert.equal((await request('/api/modules/network/goal-preview', 'POST', { content: draft })).status, 409);
}));

test('默认方法是可执行步骤与输入输出契约，初始化不覆盖本人已装版本', () => fixture(async ({ workspace }) => {
  const goal = await readSkillByName(workspace, null, 'goal-architect');
  assert.match(goal.content, /```markdown goal\.md/u);
  assert.match(goal.content, /验收标准/u);
  const path = join(workspace, 'global/skills/goal-architect/SKILL.md');
  await writeFile(path, '---\nname: goal-architect\ndescription: 本人定制\n---\n保留我的方法');
  await initializeWorkspace(workspace);
  assert.match((await readSkillByName(workspace, null, 'goal-architect')).content, /保留我的方法/u);
}));

test('引擎预览是纯本地计划；正本漂移拒应用，应用后仍不创建模型进程', () => fixture(async ({ workspace, request }) => {
  let module = (await request('/api/modules', 'POST', { id: 'reading', name: '阅读', recipe: 'reading' })).data;
  assert.match(module.permissionLabel, /受限只读/u);
  const choice = { expectedVersion: module.version, engine: 'claude', model: null, effort: null, privateGrant: null };
  let preview = await request('/api/modules/reading/engine-preview', 'POST', choice);
  assert.equal(preview.status, 200); validate('EnginePreview', preview.data);
  assert.ok(preview.data.carry.some(item => item.ref === 'state.md'));
  await writeFile(join(workspace, 'modules/reading/state.md'), 'STATUS: 已由另一窗口修改\n');
  const stale = await request('/api/modules/reading/engine-apply', 'POST', { expectedVersion: module.version, previewToken: preview.data.previewToken });
  assert.equal(stale.status, 409); assert.equal(stale.data.code, 'STALE');
  assert.equal((await request('/api/modules/reading')).data.engine, 'codex');
  preview = await request('/api/modules/reading/engine-preview', 'POST', choice);
  const applied = await request('/api/modules/reading/engine-apply', 'POST', { expectedVersion: module.version, previewToken: preview.data.previewToken });
  assert.equal(applied.status, 200); assert.equal(applied.data.engine, 'claude');
  assert.match(applied.data.permissionLabel, /无工具/u);
  validate('ModuleDetail', applied.data);
  assert.equal((await request('/api/state')).data.provider, null);
}));

test('详情权限说明区分受信工程、受限引擎和纯本地记录，且属于正式机器契约', () => withWorkspace(async workspace => {
  for (const id of ['os', 'ops']) {
    const detail = await moduleDetail(await readModule(join(workspace, 'modules', id)));
    validate('ModuleDetail', detail);
    assert.equal(detail.permissionLabel, '本机受信工程权限（与当前系统账户同权）');
  }
  const path = join(workspace, 'modules/os/module.yaml');
  await writeFile(path, 'name: 本地阅读\nengine: null\n');
  const detail = await moduleDetail(await readModule(join(workspace, 'modules/os')));
  validate('ModuleDetail', detail); assert.match(detail.permissionLabel, /纯本地.*不连接模型/u);
}));

test('引擎计划绑定缺失资产与全局方法目录，受限接续不带考场、断轮或本机附件路径', () => fixture(async ({ workspace, request }) => {
  const module = (await request('/api/modules', 'POST', { id: 'reading', name: '阅读', recipe: 'reading' })).data;
  const directory = join(workspace, 'modules/reading');
  const journal = createJournal(directory);
  const id = await journal.begin({ text: '普通完成轮', attachments: [{ type: 'image', ref: 'image #1', path: 'C:/private/attachment.png' }] });
  await journal.finish(id, { text: '有界原话', interrupted: false, skills: [] });
  const exam = await journal.begin({ text: 'EXAM_SECRET', mode: 'EXAM', attachments: [] });
  await journal.finish(exam, { text: 'EXAM_ANSWER', interrupted: false, skills: [] });
  await journal.begin({ text: 'UNFINISHED_SECRET', attachments: [] });
  const recovered = JSON.stringify(await recoveryTurns(directory, 0, {}, { restricted: true }));
  assert.match(recovered, /普通完成轮/u); assert.doesNotMatch(recovered, /EXAM_|UNFINISHED_|C:\/private/u);
  const choice = { expectedVersion: module.version, engine: 'claude', model: null, effort: null, privateGrant: null };
  const preview = async () => request('/api/modules/reading/engine-preview', 'POST', choice);
  let plan = await preview(); assert.equal(plan.status, 200);
  assert.ok(plan.data.carry.some(item => item.kind === 'turn'));
  assert.ok(plan.data.carry.some(item => item.ref === 'global/operator.md'));
  await writeFile(join(directory, 'goal.md'), '# 新建目标\n下一件小事\n');
  assert.equal((await request('/api/modules/reading/engine-apply', 'POST', { expectedVersion: module.version, previewToken: plan.data.previewToken })).status, 409);
  plan = await preview();
  await mkdir(join(workspace, 'global/skills'), { recursive: true });
  await writeFile(join(workspace, 'global/skills/added.md'), '# 新增方法\n');
  assert.equal((await request('/api/modules/reading/engine-apply', 'POST', { expectedVersion: module.version, previewToken: plan.data.previewToken })).status, 409);
}));

test('同源、JSON、角色、重复 query 和 EXAM 门禁覆盖所有资产改写方法', () => fixture(async ({ workspace, p, phone, request }) => {
  let module = (await request('/api/modules', 'POST', { id: 'study', name: '学科', recipe: 'study' })).data;
  assert.equal((await request('/api/modules/study', 'PATCH', { expectedVersion: module.version, name: '改名' }, undefined, { Origin: 'https://evil.test' })).status, 403);
  assert.equal((await request('/api/modules/study/archive', 'PUT', { expectedVersion: module.version, archived: true }, phone)).status, 403);
  assert.equal((await request('/api/modules?includeArchived=true&includeArchived=false')).status, 400);
  assert.equal((await request('/api/events?compact=1&compact=1')).status, 400);
  assert.equal((await request('/api/ledger?module=study&module=study&revision=anything')).status, 400);
  assert.equal((await request('/api/modules/study', 'PATCH', { expectedVersion: module.version, name: '改名' }, undefined, { 'Content-Type': 'text/plain' })).status, 415);
  await mkdir(join(workspace, 'global/skills'), { recursive: true });
  await writeFile(join(workspace, 'global/skills/active-gate.md'), '闭卷门禁');
  await p.refreshWorkspace(); await p.submit('/use study'); await p.submit('/exam');
  assert.equal((await request('/api/assets?scope=module&moduleId=study')).status, 409);
  assert.equal((await request('/api/weekly-review')).status, 409);
  assert.equal((await request('/api/growth')).status, 409);
  assert.equal((await request('/api/modules/study/weekly-note?weekOf=2026-11-30')).status, 409);
  assert.equal((await request('/api/modules/study/notes', 'POST', { expectedVersion: null, id: 'n-blocked', anchor: null, quote: '', judgment: '不能绕过考核速记' })).status, 409);
}));

test('周回顾分账、来源白名单和 GAP 提醒 CAS 合并保留整份复盘账本', () => fixture(async ({ workspace, p, request, phone }) => {
  await request('/api/modules', 'POST', { id: 'study', name: '学科', recipe: 'study' });
  const module = join(workspace, 'modules/study');
  await writeFile(join(module, 'memory.md'), '<!-- ORDO:EXAM_GAP 2026-11-01 topic -->\n- 还未核对边界\n<!-- /ORDO:EXAM_GAP -->\n');
  await mkdir(join(module, 'sessions'));
  await writeFile(join(module, 'sessions/evolution.json'), JSON.stringify({ cursor: 0, pending: null, history: [], recent: [], sentinel: '保留已有账本字段' }));
  await request('/api/modules/study/notes', 'POST', { expectedVersion: null, id: 'n-review', anchor: null, quote: '', judgment: '零模型速记' });
  const review = await request('/api/weekly-review'); validate('Weekly', review.data);
  const week = '?weekOf=' + review.data.weekStart;
  const noteUrl = '/api/modules/study/weekly-note' + week;
  const initial = await request(noteUrl);
  assert.equal(initial.data.item, null);
  assert.equal((await request(noteUrl, 'GET', undefined, phone)).status, 403);
  const judgment = '下一步：独立画出反例。';
  const savedReview = await request(noteUrl, 'PUT', { expectedVersion: initial.data.version, judgment });
  assert.equal(savedReview.status, 200);
  assert.match((await request(noteUrl)).data.item.judgment, /独立画出反例/u);
  assert.equal((await request(noteUrl, 'PUT', { expectedVersion: initial.data.version, judgment: '不能覆盖' })).data.code, 'STALE');
  assert.equal((await request('/api/weekly-review')).data.work.length, review.data.work.length);
  assert.equal(review.data.work[0].evidenceLevel, 'recorded');
  const source = await request('/api/modules/study/review-source?key=notes.md&id=n-review');
  assert.equal(source.data.text, '零模型速记');
  assert.equal((await request('/api/modules/study/review-source?key=module.yaml')).status, 404);
  await p.refreshWorkspace(); await p.submit('/use study');
  const state = (await request('/api/state')).data; validate('State', state);
  const gap = state.gapReminders[0]; assert.ok(gap);
  assert.equal((await request('/api/modules/study/gaps')).data.gaps[0].id, gap.id);
  await request('/api/modules', 'POST', { id: 'neighbor', name: '相邻模块', recipe: 'project' });
  assert.deepEqual((await request('/api/modules/neighbor/gaps')).data.gaps, []);
  const saved = await request('/api/modules/study/gaps/' + gap.id, 'PUT', { expectedVersion: gap.version, action: 'snooze', dueOn: '2099-01-01' });
  assert.equal(saved.status, 200);
  assert.equal(JSON.parse(await readFile(join(module, 'sessions/evolution.json'), 'utf8')).sentinel, '保留已有账本字段');
  assert.equal((await request('/api/modules/study/gaps/' + gap.id, 'PUT', { expectedVersion: gap.version, action: 'dismiss' })).status, 409);
  assert.equal((await request('/api/state')).data.gapReminders.length, 0);
}));

test('成长口径可复算：归档保留、私域排除、摘录和通过去重、复发不算闭环', () => fixture(async ({ workspace, request, phone }) => {
  const now = new Date(2026, 10, 30, 18), yday = new Date(2026, 10, 29, 10), twoDays = new Date(2026, 10, 28, 10);
  for (const [id, name, recipe] of [['reading', '精读', 'reading'], ['hidden', '私域样本', 'private-life']]) {
    assert.equal((await request('/api/modules', 'POST', { id, name, recipe })).status, 201);
  }
  function excerpt(id, date, text) {
    return renderNote({ id, createdAt: date.toISOString(), updatedAt: date.toISOString(),
      anchor: { kind: 'text', resourceId: 'res_fixture', entry: '', startLine: 1, endLine: 1 },
      quote: text, judgment: '本人判断' });
  }
  const dir = join(workspace, 'modules/reading');
  await writeFile(join(dir, 'notes.md'), excerpt('first', yday, '保留 真值') + excerpt('duplicate', twoDays, '保留\t真值'));
  await writeFile(join(workspace, 'modules/hidden/notes.md'), excerpt('private', now, '私域原句不能跨界'));
  await mkdir(join(dir, 'evidence'));
  for (const [at, name] of [[twoDays, 'early'], [yday, 'later']]) {
    const day = localDay(at);
    const receipt = `# EXAM PASS · 同一个能力\n\n- Date: ${day}\n- Module: reading · 精读\n- Elapsed: 1m\n- Verdict: PASS\n\n## Summary\n已独立证实\n\n## Verified Points\n- 能复述边界\n`;
    await writeFile(join(dir, 'evidence', day + '-' + name + '.md'), receipt);
  }
  const event = { kind: 'close', at: yday.toISOString(), receipt: 'proof.md' };
  await writeFile(join(workspace, 'global/incidents.json'), JSON.stringify([
    { id: 'DONE', description: '复测完成', status: 'closed', history: [event] },
    { id: 'REOPENED', description: '已经复发', status: 'open', history: [event, { kind: 'reopen', at: now.toISOString(), reason: '复发' }] },
  ]));
  const detail = (await request('/api/modules/reading')).data;
  assert.equal((await request('/api/modules/reading/archive', 'PUT', { expectedVersion: detail.version, archived: true })).status, 200);
  const growth = await growthSnapshot(workspace, now);
  validate('Growth', growth);
  assert.deepEqual([growth.streak, growth.subjects, growth.excerptChars, growth.verified, growth.closed], [2, 1, 4, 1, 1]);
  assert.deepEqual(growth.days.slice(-3).map(d => d.count), [2, 2, 0]);
  assert.equal(growth.milestones.find(m => m.kind === 'pass').day, localDay(twoDays));
  assert.equal((await request('/api/growth', 'GET', undefined, phone)).status, 403);
  assert.equal((await request('/api/modules/hidden/weekly-note?weekOf=2026-11-30')).status, 404);
}));

test('暂停回合不在恢复后的原会话收尾中补审，普通原话仍可读', () => withWorkspace(async workspace => {
  await writeFile(join(workspace, 'modules/os/module.yaml'), 'name: 学科\nevolvePaused: true\n');
  const reviews = [];
  const presenter = await createPresenter(workspace, { initialModule: 'os', refreshEvery: 0, connect: async () => ({
    close() {}, refreshContext() {}, send(_text, delta) { delta('普通答复'); return '普通答复'; },
    steward(text) { reviews.push(text); return JSON.stringify({ state: null, memories: [], proposal: null, observations: [] }); },
  }) });
  try {
    await presenter.submit('暂停期间的专属原话'); assert.equal(reviews.length, 0);
    await presenter.submit('/evolve on'); await presenter.submit('恢复之后的新问题');
    await presenter.submit('/close'); assert.equal(reviews.length, 2);
    assert.ok(reviews.every(text => !text.includes('暂停期间的专属原话')));
    const turns = await recentJournal(join(workspace, 'modules/os'));
    assert.equal(turns.find(turn => turn.user === '暂停期间的专属原话').evolvePaused, true);
  } finally { await presenter.shutdown(); }
}));

test('安全存量 Unicode 方法可读但不可覆盖；CRLF 保护区经浏览器 LF 编辑不丢字节', () => fixture(async ({ workspace, request }) => {
  await request('/api/modules', 'POST', { id: 'study', name: '学科', recipe: 'study' });
  await mkdir(join(workspace, 'modules/study/skills'));
  await writeFile(join(workspace, 'modules/study/skills/旧方法.md'), '# 可读旧方法\n');
  const legacy = (await request('/api/asset?scope=module&moduleId=study&key=' + encodeURIComponent('skills/旧方法.md'))).data;
  assert.equal(legacy.editable, false); assert.match(legacy.content, /可读/u);
  const memory = '正文\r\n<!-- ORDO:EXAM_GAP 2026-11-01 topic -->\r\n- 已确认盲区\r\n<!-- /ORDO:EXAM_GAP -->\r\n';
  await writeFile(join(workspace, 'modules/study/memory.md'), memory);
  const path = '/api/asset?scope=module&moduleId=study&key=memory.md', original = (await request(path)).data;
  assert.equal((await request(path, 'PUT', { expectedVersion: original.version, mode: 'text', content: memory.replaceAll('\r\n', '\n').replace('正文', '本人校订正文') })).status, 200);
  assert.match(await readFile(join(workspace, 'modules/study/memory.md'), 'utf8'), /topic -->\r\n- 已确认盲区\r\n/u);
}));
