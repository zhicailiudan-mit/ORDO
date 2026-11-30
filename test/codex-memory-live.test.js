import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, openSync, closeSync, unlinkSync, appendFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { withWorkspace } from './workspace-fixture.js';
import { createJournal } from '../src/core/session-log.js';
import { createDialogue } from '../src/core/dialogue.js';
import { readModule } from '../src/core/modules.js';
import { loadModuleContext } from '../src/core/context.js';
import { readEvolution } from '../src/core/evolution-store.js';
import { openCodexSession } from '../src/adapters/codex-session.js';
import { openCodexRpc } from '../src/adapters/codex-rpc.js';

// Explicit opt-in only. A durable reservation is made BEFORE each potentially paid request.
test('真实 Codex：普通轮归并、边界投放与跨模块待确认（累计最多六次）', {
  skip: process.env.ORDO_CODEX_REAL_MEMORY !== '1', timeout: 600000,
}, async () => {
  const budget = process.env.ORDO_CODEX_MEMORY_BUDGET;
  assert.ok(budget && isAbsolute(budget), '必须指定绝对路径预算账本，失败后重跑不重置次数');
  const lock = budget + '.lock';
  closeSync(openSync(lock, 'wx'));
  try {
    try { writeFileSync(budget, '', { flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const reserve = role => {
      const used = readFileSync(budget, 'utf8').trim().split('\n').filter(Boolean).length;
      assert.ok(used < 6, '真实调用累计上限六次，禁止自动追加预算');
      appendFileSync(budget, JSON.stringify({ number: used + 1, role, at: new Date().toISOString() }) + '\n');
      console.log(`真实验证 ${used + 1}/6 · ${role}`);
    };
    const results = [];
    const flush=()=>writeFileSync(budget + '.results.json',JSON.stringify(results,null,2));
    const record = value => {
      results.push(value);
      flush();return value;
    };
    const optionalText = path => readFile(path,'utf8').catch(e=>e.code==='ENOENT'?'':Promise.reject(e));
    await withWorkspace(async workspace => {
      const os = join(workspace, 'modules/os'), ops = join(workspace, 'modules/ops');
      await writeFile(join(os, 'memory.md'), '- 进入陌生机制先给整体地图，但局部问题不必展开全景。\n');
      const past = createJournal(os);
      await past.finish(await past.begin({ text: '上次学页表，你直接列了全部函数。我还不清楚谁持有页表、什么时候切换，先给对象和状态的关系，再选一条路径。' }),
        { text: '先建立地址空间、页表和进程状态的对应关系，再深入切换路径。' });
      const connect = options => openCodexSession(options, async (...args) => {
        const rpc = await openCodexRpc(...args);
        return { ...rpc, async request(method, params) {
          if (method === 'turn/start') reserve(params.outputSchema ? 'Steward' : 'Actor');
          return rpc.request(method, params);
        } };
      });
      async function dialogue(directory) {
        const module = await readModule(directory);
        const context = await loadModuleContext(workspace, module, { managed: true });
        return createDialogue({ workspace, directory, context: context.context, stewardContext: context.stewardContext, connect, learning: true });
      }
      const d = await dialogue(os);
      try {
        const reply = await d.speak('这次只是问 RUNNABLE 由谁写入，不用从操作系统全景重新讲起。以后也请区分：陌生机制先建对象与状态地图，局部分支就直接解释。', () => {});
        const first=record({ scenario: 'local-abstraction', answer: reply.text, notice: reply.notice });
        first.memory=await optionalText(join(os,'memory.md'));first.book=await readEvolution(os);flush();
        const refreshed = await loadModuleContext(workspace, await readModule(os), { managed: true });
        d.updateContext(refreshed.context); await d.updateStewardContext(refreshed.stewardContext);
        const next = await d.speak('只解释一个局部点：RUNNABLE 和 RUNNING 在调度器看来有什么区别？四句话以内。', () => {});
        record({ scenario: 'local-boundary', answer: next.text, notice: next.notice });
      } finally { await d.close(); }
      const other = await dialogue(ops);
      try {
        const next = await other.speak('排障时也一样：陌生链路先核对对象、输入输出和状态关系，再沿当前路径找证据；已经定位的局部事实不要重走全景。这个准则以后也适用。请用一个短例子说明。', () => {});
        const last=record({scenario:'cross-module',answer:next.text,notice:next.notice});
        last.memory=await optionalText(join(ops,'memory.md'));last.book=await readEvolution(ops);
        last.global=await optionalText(join(workspace,'global/memory.md'));flush();
      } finally { await other.close(); }
    }, 'ordo-real-memory-');
    writeFileSync(budget + '.results.json', JSON.stringify(results, null, 2));
    assert.match(results[0].memory, /When[：:]/u, '真实普通轮应将两段明确反馈转为有边界的结构');
    assert.ok(results[0].book.history.some(h => h.kind === 'consolidation' && h.axioms?.[0].evidence.length));
    assert.equal(results[2].global, '', '跨模块自动发现不能绕过本人确认');
    assert.equal(results[2].book.pending?.kind, 'global_promotion', '同构证据应成为待确认提案');
  } finally { unlinkSync(lock); }
});
