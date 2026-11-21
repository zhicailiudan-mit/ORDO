import assert from 'node:assert/strict';
import { readFile, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { openLobby } from '../src/core/lobby.js';
import { driveTerminal } from '../src/tui/terminal.js';
import { withWorkspace } from './workspace-fixture.js';

const recordOnly = '请确认收到以下工作记录即可，不用调用工具。\n';
const correction = '我纠正了讲解顺序：以后讲原理，先回答我问的核心机制，再补必要背景；保留原始函数名。';

async function accept(workspace) {
  const directory = join(workspace, 'modules', 'os');
  const skills = join(directory, 'skills');
  await unlink(join(skills, 'trace.md'));
  const collect = async () => [
    await readFile(join(directory, 'state.md'), 'utf8'),
    await readFile(join(directory, 'memory.md'), 'utf8'),
    await readdir(skills),
  ];
  const original = await collect();
  const lobby = await openLobby(workspace);
  const input = Object.assign(new PassThrough(), { setRawMode() {} });
  let frame = '';
  const output = Object.assign(new Writable({
    write(chunk, _encoding, done) {
      if (chunk.includes('\x1b[H')) {
        frame = chunk.toString().replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/(?:\r?\n){3,}/g, '\n\n').trim();
      }
      done();
    },
  }), { columns: 96, rows: 44 });
  let pressed;
  const terminal = driveTerminal({
    ...lobby,
    submit(text) {
      const result = lobby.submit(text);
      pressed?.resolve(result);
      return result;
    },
  }, { input, output });

  async function press(key) {
    pressed = Promise.withResolvers();
    const timer = setTimeout(() => pressed.reject(new Error(`终端没有处理 ${key}。`)), 2_000);
    input.write(key);
    try {
      await pressed.promise;
    } finally {
      clearTimeout(timer);
      pressed = undefined;
    }
  }

  async function propose(notes) {
    await lobby.submit('/use os');
    await lobby.submit(recordOnly + notes);
    await lobby.submit('/close review');
    await new Promise(setImmediate);
    const view = lobby.snapshot();
    assert.ok(view.approval, view.body);
    assert.match(frame, /归档预览（尚未写入）/);
    assert.match(frame, /y 保存 · n 丢弃/);
    const nextStatus = view.body.match(/拟写：\n(STATUS:[^\r\n]+)/)?.[1];
    assert.ok(nextStatus && nextStatus !== original[0].split(/\r?\n/)[0], view.body);
    assert.deepEqual(await collect(), original);
    return view.body;
  }

  try {
    console.log('[M3] 真实 Codex：一次长期讲解偏好。');
    const reject = await propose(
      '刚才读完了 xv6 进程切换概览，下一步去看调度调用链。' + correction);
    assert.match(reject, /memory\.md/);
    assert.doesNotMatch(reject, /── skills\//);
    console.log(frame);
    await press('n');
    assert.deepEqual(await collect(), original);
    assert.match(lobby.snapshot().body, /已丢弃.*没有写入/);
    console.log('[M3] n：未写入状态、记忆或 Skill。');

    console.log('[M3] 真实 Codex：只实践过一次、但值得复用的源码学习方法。');
    const approve = await propose([
      '这次用一种我第一次尝试的学习方法读懂了 xv6 sleep/wakeup：先提出一个能从代码回答的问题（为什么不会丢唤醒），只追最短调用链，然后画两条线程的时序，改动一个关键顺序找反例，最后合上源码自己讲一遍必要的约束。',
      '如果复述只剩函数名，就回到时序补出因果，再看一遍相关分支。这次让我真正理解了锁和条件检查的配合，而不是只记住函数名。',
      '这次复盘已经完成；下次读等待队列还想沿用同一方法。' + correction,
    ].join('\n'));
    assert.match(approve, /memory\.md/);
    const skillPaths = [...approve.matchAll(/^── (skills\/[a-z0-9-]+\.md) · 新建 ──$/gm)].map((match) => match[1]);
    assert.ok(skillPaths.length, approve);
    console.log(frame);
    await press('y');
    const [state, memory, skillFiles] = await collect();
    assert.notEqual(state, original[0]);
    assert.ok(memory.startsWith(original[1]) && memory.length > original[1].length);
    assert.deepEqual(skillFiles.sort(), skillPaths.map((file) => file.slice('skills/'.length)).sort());
    for (const file of skillPaths) assert.ok((await readFile(join(directory, file), 'utf8')).trim());
    const status = state.split(/\r?\n/)[0];
    assert.match(status, /^STATUS:/);
    assert.ok(lobby.snapshot().body.includes(status));
    console.log(`[M3] y：已保存 state.md、memory.md、${skillPaths.join('、')}。`);
    console.log(`[M3] 大厅已重读：${status}`);
  } finally {
    input.end();
    await terminal;
  }
}

try {
  await withWorkspace(accept, 'ordo-m3-');
  console.log('[M3] 验收通过，临时工作区已清理。');
} catch (error) {
  console.error(`[M3] ${error.message}`);
  process.exitCode = 1;
}
