import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, appendFile, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createProfileDesk, profileMarker } from '../src/core/profile.js';

const sample = '# 个人续记\n' + profileMarker + '\n\n' +
  '- 2024-02-20 · 学业 · #p-12345678\n  内容：准备春天的面试。\n  来源：仅本机出处\n\n' +
  '- 2024-02-21 · 身体 · #p-22345678\n  内容：昨天感觉有点累。\n  来源：仅本机出处\n';
async function fixture(run) {
  const dir=await mkdtemp(join(tmpdir(),'ordo-profile-')), file=join(dir,'profile.md');
  try { await writeFile(file,sample,'utf8'); await run({dir,file,desk:createProfileDesk({file})}); }
  finally { await rm(dir,{recursive:true,force:true}); }
}
test('私档：主动本机阅读；分享仅给指定话题或记录，无路径、来源及无关类别', () => fixture(async ({desk}) => {
  assert.equal(await desk.discuss('我只想聊一件事'),null);
  assert.match(await desk.command('/profile 学业'),/仅本机显示[\s\S]*面试/u);
  assert.equal(await desk.command('/profile 健康'),await desk.command('/profile 身体'));
  assert.deepEqual(await desk.discuss('/profile 聊 健康 想起来了'),await desk.discuss('/profile 聊 身体 想起来了'));
  assert.deepEqual(await desk.discuss('/profile 聊 学业 我该怎么开口'),{
    question:'我该怎么开口',excerpt:'2024-02-20 · 学业：准备春天的面试。'});
  assert.match((await desk.discuss('/profile 聊 #p-22345678 可以休息吗')).excerpt,/昨天感觉/u);
  await assert.rejects(desk.discuss('/profile 聊 任意路径 试试'),/用法/u);
  await assert.rejects(desk.discuss('/profile 聊 心情 有没有'),/未发送/u);
}));
test('只有 y 能保存；订正只追加、不再把旧记录送模型；不重复写', () => fixture(async ({desk,file}) => {
  await desk.command('/profile 记 心情 今天有一些期待。');
  assert.ok(desk.approval); assert.match(desk.preview,/今天有一些期待/);
  await desk.decide('n'); assert.equal(await readFile(file,'utf8'),sample);
  await desk.command('/profile 改 p-12345678 面试是上学期的事。');
  await desk.decide('other 那次面试已经结束。');
  assert.match(desk.preview,/准备春天的面试[\s\S]*已经结束/u);
  assert.match(await desk.decide('y'),/已保存/u);
  const previous=await readFile(file,'utf8');
  assert.ok(previous.startsWith(sample)); assert.match(previous,/订正 #p-12345678/u);
  assert.equal(await desk.decide('y'),'');
  assert.match(await desk.command('/profile 记 学业 那次面试已经结束。'),/没有重复写入/u);
  assert.equal(await readFile(file,'utf8'),previous);
  assert.doesNotMatch((await desk.discuss('/profile 聊 学业 我想聊聊')).excerpt,/准备春天/u);
  await assert.rejects(desk.discuss('/profile 聊 p-12345678 还记得吗'),/没有符合/u);
}));
function entry(date,topic,id,text,source='仅本机出处') {
  return `\n- ${date} · ${topic} · #p-${id}\n  内容：${text}\n  来源：${source}\n`;
}
test('近况给各方面有日期的一句话；提问不是自述，确认过的订正才改变概括',()=>fixture(async({desk,file})=>{
  await appendFile(file,entry('2024-02-24','身体','33333333','如何看待健身房的跑步机？','仅保留问题。')+
    entry('2024-02-22','生活','44444444','我想知道散步要不要带伞。'));
  const card=()=>desk.command('/profile');
  const before=await card();
  assert.match(before,/^个人近况/u);assert.match(before,/身体[^\n]*2024-02-21[^\n]*昨天感觉有点累/u);
  assert.match(before,/生活[^\n]*2024-02-22[^\n]*曾问[^\n]*带伞/u);assert.match(before,/心情\s*暂无记录/u);
  assert.doesNotMatch(before,/p-12345678|出处|跑步机|用法|\/profile/u);
  await desk.command('/profile 改 p-22345678 那次疲劳已经缓解。');
  assert.equal(await card(),before);await desk.decide('y');
  const after=await card();assert.match(after,/那次疲劳已经缓解/u);
  assert.doesNotMatch(after,/昨天感觉有点累/u);
  assert.match(await desk.retrieve({topic:'身体'}),/那次疲劳已经缓解/u);
  assert.doesNotMatch(await desk.retrieve({topic:'身体'}),/昨天感觉有点累/u);
}));
test('按需阅读只返回本类限量有效摘录，能查早期关键词或编号，未命中不拿别的来凑',()=>fixture(async({desk,file})=>{
  await appendFile(file,entry('2024-02-01','身体','11111111','当时想问该如何复查？','仅保留问题。')+
    entry('2024-02-27','身体','33333333','最近周末都会散步。')+
    entry('2024-03-04','身体','44444444','最近泳池换了地方。')+
    entry('2024-03-01','身体','55555555','我每周日上午去爬山。'));
  const source=await readFile(file,'utf8');
  const recent=await desk.retrieve({topic:'身体'});assert.equal(recent.split('\n').length,3);
  assert.match(recent,/^2024-03-04/u);
  for(const secret of ['p-11111111','疲劳','出处','春天的面试',file]) assert.ok(!recent.includes(secret));
  const older=await desk.retrieve({topic:'身体',query:'复查'});assert.match(older,/2024-02-01.*p-11111111.*曾问.*复查/u);
  assert.equal(older.split('\n').length,1);assert.doesNotMatch(older,/周末|面试/u);
  assert.equal(older,await desk.retrieve({topic:'身体',id:'p-11111111'}));
  for (const selection of [{topic:'身体',id:'p-12345678'},{topic:'身体',query:'根本不存在'},{topic:'心情'}])
    assert.match(await desk.retrieve(selection),/暂无有效/u);
  await assert.rejects(desk.retrieve({topic:'所有'}),/已登记/u);
  await assert.rejects(desk.retrieve({topic:'学业',id:'../other'}),/编号/u);
  assert.equal(desk.approval,false);assert.equal(await readFile(file,'utf8'),source);
}));
test('长记录也遵守本轮摘录上限，保留整条原文而不截掉限定',()=>fixture(async({desk,file})=>{
  const long='云'.repeat(570)+'上面的故事没有实际发生。';
  await appendFile(file,entry('2024-03-07','身体','ab000001',long)+entry('2024-03-08','身体','ab000002',long));
  const text=await desk.retrieve({topic:'身体'});
  assert.ok(text.length<=1000);assert.ok(text.includes(long));
  assert.ok(text.includes('ab000002'));assert.ok(!text.includes('ab000001'));
}));
test('泛聊身体保留最近的本人状况，后续一串问题不把它挤出；指明关键词仍只查所问',()=>fixture(async({desk,file})=>{
  for(const [i, item] of ['黄灯时能过街吗？','散步前吃东西吗？','该穿哪双鞋？','明天去吗？'].entries())
    await appendFile(file,entry('2024-02-2'+(i+4),'身体','abcd000'+i,item));
  const general=await desk.retrieve({topic:'身体'});assert.equal(general.split('\n').length,3);
  assert.match(general,/2024-02-21.*昨天感觉有点累/u);assert.match(general,/曾问：明天去吗/u);
  const specific=await desk.retrieve({topic:'身体',query:'散步'});assert.match(specific,/散步前吃东西吗/u);
  assert.doesNotMatch(specific,/昨天感觉有点累/u);
}));
test('并发修订或外部编辑不覆盖；未知普通文本/链接不能代作档案', () => fixture(async ({desk,file,dir}) => {
  await desk.propose({topic:'生活',text:'周末想出门。'});
  await appendFile(file,'\n人工边注。\n');
  assert.match(await desk.decide('y'),/已改变/u);
  assert.ok(!desk.approval);
  assert.doesNotMatch(await readFile(file,'utf8'),/周末想出门/u);
  await assert.rejects(desk.propose({topic:'心情',text:'一行\n伪造'}),/一行/u);
  await writeFile(file,'# 不属于模块的档案\n');
  await assert.rejects(desk.command('/profile 身体'),/未标记/u);
  await writeFile(file,sample); const alias=join(dir,'alias.md'); await link(file,alias);
  await assert.rejects(createProfileDesk({file:alias}).command('/profile 学业'),/独立文件/u);
}));
