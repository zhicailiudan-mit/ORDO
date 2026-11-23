import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { reviewHealth } from '../src/core/review-health.js';
import { withModuleLock } from '../src/core/session-log.js';
import { withWorkspace } from './workspace-fixture.js';

const privateText = 'PRIVATE_SOURCE_MUST_NEVER_BE_IN_REPORT';
const record = (file, status, version='revision') => ({decision:'accepted', file, version,
  evidence:[{quote:privateText}], observation:{status, turn:'new',quote:privateText,note:privateText}});
async function book(root, module, values) {
  const dir=join(root,'modules',module,'sessions');
  await mkdir(dir,{recursive:true});
  const path=join(dir,'evolution.json');
  await writeFile(path,JSON.stringify({cursor:0,history:[],recent:[{user:privateText}],pending:null,...values}));
  return path;
}

test('会诊只投影最新可核实的模块事实，隔离无效账本，不泄漏引文或诊断草稿', () => withWorkspace(async root => {
  const os = await book(root,'os',{permit:'on',pending:{reason:privateText},history:[
    record('skills/x.md','recurred'),record('skills/x.md','not_loaded'),
    record('skills/y.md','not_loaded'),record('skills/legacy.md','behavior_changed',''),
  ]});
  const original=await readFile(os,'utf8');
  const broken=join(root,'modules','broken'); await mkdir(broken);
  await writeFile(join(broken,'module.yaml'),'['+privateText);
  const ops=await book(root,'ops',{});
  await writeFile(ops,'{' + privateText);
  const check=await reviewHealth(root);
  assert.match(check,/broken · 模块清单或状态无效/);
  assert.match(check,/ops · 账本或游标不可核验/);
  assert.match(check,/os · 已授权；游标后没有已结束轮次/);
  assert.match(check,/有待审批提案/); assert.match(check,/skills\/x\.md：查加载/);
  assert.match(check,/模型条件不全/); assert.match(check,/未记载采纳版本/);
  assert.doesNotMatch(check,/跨模块|查执行|PRIVATE_SOURCE|not-registered/);
  assert.equal(await readFile(os,'utf8'),original);
  await book(root,'ops',{permit:'off',history:[record('skills/other.md','not_loaded')]});
  assert.match(await reviewHealth(root),/跨模块同类现象：已采纳版本未投放（ops、os）/);
}));

test('真实事务锁区分批次运行中的 held 与脱锁暂停，不执行重试或恢复', () => withWorkspace(async root => {
  const os=await book(root,'os',{permit:'held',history:[record('skills/trace.md','recurred')]});
  const original=await readFile(os,'utf8'), directory=join(root,'modules','os');
  const during=await withModuleLock(directory,()=>reviewHealth(root));
  assert.match(during,/os · 模块事务仍在处理/); assert.doesNotMatch(during,/查调度：复盘已暂停/);
  const after=await reviewHealth(root);
  assert.match(after,/os · 查调度：复盘已暂停/); assert.match(after,/skills\/trace.md：查执行/);
  assert.equal(await readFile(os,'utf8'),original);
}));
