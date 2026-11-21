import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFile, link, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { createJournal, hasJournalWork, readJournal, recoveryContext, withModuleLock } from '../src/core/session-log.js';
import { withWorkspace } from './workspace-fixture.js';

test('断尾不冒充已完成；读取与第一次恢复都不改原话，续写只修尾', () => withWorkspace(async (ws) => {
  const dir = join(ws, 'modules/os'), path = join(dir, 'sessions/active.jsonl');
  assert.equal(await recoveryContext(dir), '');
  assert.equal(await hasJournalWork(dir), false);
  await assert.rejects(stat(join(dir, 'sessions')), { code: 'ENOENT' });
  const journal = createJournal(dir);
  const id = await journal.begin({ text: '从这个疑问继续', mode: 'EXAM',
    attachments: [{ type: 'file', ref: 'file #1', path: 'example.c', data: 'secret bytes' }] });
  await appendFile(path, Buffer.from([123, 34, 0xe4]));
  assert.match(await recoveryContext(dir), /unfinished.*从这个疑问继续/u);
  assert.ok(!(await readFile(path, 'utf8')).includes('secret bytes'));
  assert.deepEqual(await readJournal(dir), { turns: [], through: 0 });
  const skills = [{ id: 'method', path: 'skills/method/SKILL.md', version: 'v1' }];
  await journal.finish(id, { interrupted: true, text: '半段可见正文', skills });
  const { turns: [t], through } = await readJournal(dir);
  assert.equal(t.status, 'interrupted');
  assert.equal(t.assistant, '半段可见正文');
  assert.equal(t.mode, 'EXAM');
  assert.deepEqual(t.skills, skills);
  assert.equal(await recoveryContext(dir, through), '');
  assert.equal(await recoveryContext(join(ws, 'modules/ops')), '');
  await assert.rejects(journal.finish(id));
  await appendFile(path, 'broken interior\n');
  await assert.rejects(readJournal(dir), /损坏/);
}));

test('游标按完成顺序：多会话交错、大段中文、跨块 JSONL 和有界接续', () => withWorkspace(async (ws) => {
  const dir = join(ws, 'modules/os');
  const a = createJournal(dir), b = createJournal(dir);
  const [one, two] = await Promise.all([a.begin({ text: '长问' }), b.begin({ text: '短问' })]);
  await b.finish(two, { text: '先完成' });
  const firstCursor = (await readJournal(dir)).through;
  assert.match(await recoveryContext(dir, firstCursor), /unfinished.*长问/);
  await a.finish(one, { text: '首' + '测试'.repeat(60000) + '尾' });
  let { turns, through } = await readJournal(dir, { limit: 1 });
  assert.equal(turns[0].user, '短问');
  const next = await readJournal(dir, { after: through });
  assert.deepEqual(next.turns.map((t) => [t.id, t.user, t.status]), [[one, '长问', 'complete']]);
  assert.equal(await hasJournalWork(dir, next.through), false);
  const context = await recoveryContext(dir);
  assert.match(context, /先完成.*长问.*首.*节选.*尾/);
  assert.ok(context.length < 2400);
  await assert.rejects(readJournal(dir, { after: 3 }), /位置不一致/);
}));

test('不同进程互斥；强杀持有者后可立即接续未完成的问题并复盘', () => withWorkspace(async (ws) => {
  const dir = join(ws, 'modules/os'), module = new URL('../src/core/session-log.js', import.meta.url).href;
  const code = `const {withModuleLock,createJournal}=await import(process.argv[1]);
    await withModuleLock(process.argv[2],async()=>{
      await createJournal(process.argv[2]).begin({text:'强关窗口前的原话'});
      process.stdout.write('ready'); await new Promise(()=>{});
    });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, module, dir], {
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  const exited = once(child, 'exit');
  try {
    await Promise.race([once(child.stdout, 'data'), exited.then(() => { throw new Error('未获取锁'); })]);
    await assert.rejects(withModuleLock(dir, () => assert.fail('双重持有')), { code: 'ORDO_BUSY' });
    assert.equal(await withModuleLock(join(ws, 'modules/ops'), () => 5), 5);
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    await exited;
  }
  assert.equal(await withModuleLock(dir, () => 6), 6);
  assert.match(await recoveryContext(dir), /unfinished.*强关窗口前的原话/);
}));

test('不向链接的日志写入模块外文件', () => withWorkspace(async (ws) => {
  const dir = join(ws, 'modules/os'), journal = createJournal(dir);
  await journal.begin({ text: '输入' });
  await link(join(dir, 'sessions/active.jsonl'), join(ws, 'other-file'));
  const before = await readFile(join(ws, 'other-file'));
  await assert.rejects(journal.begin({ text: '不应写入' }), /普通文件/);
  assert.deepEqual(await readFile(join(ws, 'other-file')), before);
}));
