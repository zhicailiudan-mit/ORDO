import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture} from './v1-fixture.js';
import {validate} from '../src/web/request-guards.js';
import {personaContext} from '../src/core/persona.js';
import {findModule} from '../src/core/modules.js';
import {savePersona} from '../src/core/persona.js';
import {withWorkspace} from './workspace-fixture.js';
import {createPresenter} from '../src/tui/presenter.js';
test('V1 离线创建、四字段长断点、字节 CAS、软归档和恢复',()=>fixture(async({workspace,request})=>{
  const created=await request('/api/modules','POST',{id:'reading',name:'阅读',recipe:'reading'});
  assert.equal(created.status,201);validate('ModuleDetail',created.data);assert.equal(created.data.engine,'codex');
  const path=join(workspace,'modules/reading/state.md'),source='STATUS: '+'长'.repeat(256)+'\r\n下一步：暂不继续\r\n\r\n## 自由章节\r\n自由正文包含下一步不应被抹。\r\n';
  await writeFile(path,source);
  const url='/api/asset?scope=module&moduleId=reading&key=state.md',read=await request(url);
  validate('Asset',read.data);assert.equal(read.data.projection.title,'阅读');assert.ok(read.data.projection.summary.includes('长'.repeat(256)));
  assert.equal(read.data.projection.nextAction,'暂不继续');assert.equal(await readFile(path,'utf8'),source);
  const write={expectedVersion:read.data.version,mode:'state',title:'新断点',summary:'核验两种条件',nextAction:null};
  assert.equal((await request(url,'PUT',write)).status,200);
  const stale=await request(url,'PUT',write);assert.equal(stale.status,409);assert.equal(stale.data.code,'STALE');
  assert.match(await readFile(path,'utf8'),/自由正文包含下一步/u);
  let m=(await request('/api/modules/reading')).data;
  m=(await request('/api/modules/reading/archive','PUT',{expectedVersion:m.version,archived:true})).data;
  assert.equal((await request('/api/modules')).data.modules.length,0);
  assert.equal((await request('/api/modules?includeArchived=true')).data.modules.length,1);
  assert.equal((await request('/api/modules/reading/archive','PUT',{expectedVersion:m.version,archived:false})).status,200);
}));
test('画像按模块、引擎和本地日历匹配；未变化 updatedAt 保留，撤销生效',()=>fixture(async({workspace,request})=>{
  await request('/api/modules','POST',{id:'reading',name:'阅读',recipe:'reading'});
  const q='/api/asset?scope=global&key=persona.md',entry={id:'p-demo',kind:'cognition',text:'先画时间线。',moduleIds:['reading'],engines:['codex'],validFrom:'2026-01-01',validUntil:'2026-12-31'};
  let result=await request(q,'PUT',{expectedVersion:null,mode:'persona',entries:[entry]});assert.equal(result.status,200);validate('Asset',result.data);
  const at=result.data.persona[0].updatedAt;
  result=await request(q,'PUT',{expectedVersion:result.data.version,mode:'persona',entries:[entry]});assert.equal(result.data.persona[0].updatedAt,at);
  const m=await findModule(workspace,'reading');assert.match(await personaContext(workspace,m,new Date('2026-06-01T12:00:00')),/先画时间线/u);
  assert.equal(await personaContext(workspace,{...m,engine:'claude'},new Date('2026-06-01')),'');
  assert.equal(await personaContext(workspace,m,new Date('2027-01-01')),'');
  await request(q,'PUT',{expectedVersion:result.data.version,mode:'persona',entries:[]});assert.equal(await personaContext(workspace,m),'');
}));
test('EXAM_GAP 保护区不可通过文本编辑器擦除或伪造',()=>fixture(async({workspace,request})=>{
  await request('/api/modules','POST',{id:'study',name:'学科',recipe:'study'});
  await writeFile(join(workspace,'modules/study/memory.md'),'正文\n<!-- ORDO:EXAM_GAP 2026-11-01 topic -->\n- 已确认盲区\n<!-- /ORDO:EXAM_GAP -->\n');
  const url='/api/asset?scope=module&moduleId=study&key=memory.md',asset=(await request(url)).data;
  assert.equal((await request(url,'PUT',{expectedVersion:asset.version,mode:'text',content:'正文'})).status,403);
}));

test('画像三类精确装配，撤销后释放旧引擎上下文而非把旧画像留在提供方历史', () => withWorkspace(async workspace => {
  const inputs = ['cognition', 'focus', 'role'].map(kind => ({ id: 'p-' + kind, kind, text: 'PERSONA_' + kind,
    moduleIds: ['os'], engines: ['codex'], validFrom: null, validUntil: null }));
  const file = join(workspace, 'global/persona.md');
  await writeFile(file, await savePersona('', inputs, workspace));
  const contexts = []; let closed = 0;
  const p = await createPresenter(workspace, { initialModule: 'os', refreshEvery: 0, connect: async ({ context }) => {
    contexts.push(context);
    return { close() { closed++; }, refreshContext() {}, send(_q, delta) { delta('普通答复'); return '普通答复'; } };
  } });
  try {
    await p.submit('第一次问题'); assert.equal(contexts.length, 1);
    for (const input of inputs) assert.ok(contexts[0].includes(input.text));
    await writeFile(file, await savePersona(await readFile(file, 'utf8'), [], workspace));
    await p.submit('撤销后的问题');
    assert.equal(contexts.length, 2); assert.ok(closed >= 1);
    assert.doesNotMatch(contexts[1], /PERSONA_/u);
  } finally { await p.shutdown(); }
}));
