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
test('阅读待批与档案写入分开；展示所选文字，核准后只给它；取消、离开、修订不发送',()=>fixture(async({desk,file})=>{
  const ask=()=>desk.requestRead({topic:'学业',question:'想结合档案聊面试。'});
  await ask();assert.match(desk.preview,/准备春天的面试/);assert.doesNotMatch(desk.preview,/有点累|出处/);
  assert.match(await desk.decide('n'),/没有发送/);await ask();desk.cancelRead();assert.equal(await desk.decide('y'),'');
  await ask();assert.deepEqual(await desk.decide('y'),{question:'想结合档案聊面试。',excerpt:'2024-02-20 · 学业：准备春天的面试。'});
  assert.equal(await readFile(file,'utf8'),sample);
  await ask();await writeFile(file,sample.replace('春天','秋天'));assert.match(await desk.decide('y'),/没有发送/);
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
