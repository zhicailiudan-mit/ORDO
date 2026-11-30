import { stewardReply } from './steward-fixture.js';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createPresenter } from '../src/tui/presenter.js';
import { openWeb } from '../src/web/http.js';
import { withWorkspace } from './workspace-fixture.js';

export async function verifyConflictMemoryWeb(page, { shots = {} } = {}) {
  const shot = async (key, width, height) => {
    if (!shots[key]) return;
    const raw = await page.cdp('Page.captureScreenshot', {
      format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 }, fromSurface: true,
    });
    await writeFile(shots[key], Buffer.from(raw.data, 'base64'));
  };
  const shows = async (sel, needle, timeout = 8000) => {
    try { await page.waitForFunction(([s, n]) => document.querySelector(s)?.innerText.includes(n), [sel, needle], { timeout }); }
    catch (e) { throw Error(`未显示 ${sel} → ${needle}，页面：${await page.evaluate(() => document.body.innerText.slice(0, 400))}`, { cause: e }); }
  };
  const setView = async (width, height, mobile = false) => {
    await page.cdp('Emulation.setDeviceMetricsOverride', { width, height, mobile, deviceScaleFactor: 1 });
    await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  };
  const toggle = async sel => {
    await page.evaluate(s => document.querySelector(s)?.scrollIntoView({ block: 'center' }), sel);
    await page.click(sel);
  };

  await withWorkspace(async workspace => {
    const dir = join(workspace, 'modules/os');
    const memPath = join(dir, 'memory.md');
    const oldMem = '- 旧偏好：先看完整源码再画图。';
    const revisedMem = '- 以后改为先看结构图再查关键行。';
    const addedMem = '排查锁时总是先记持有者';
    const secondRevised = '- 先跑最小复现再看图。';
    await writeFile(memPath, oldMem + '\n');

    const msg1 = '以后改为先看结构图再查关键行。';
    const msg2 = '排查锁时总是先记持有者；另外把旧流程改成先跑最小复现再看图。';
    let calls = 0, evolution = null;
    const p = await createPresenter(workspace, {
      initialModule: 'os', refreshEvery: 0,
      connect: async ({}) => ({
        close() {}, refreshContext() {}, steward: () => stewardReply({ evolution }),
        async send(text, emit) {
          evolution = null; calls++;
          if (text.includes(msg1)) {
            (evolution = {
              basis: 'durable_feedback',
              memories: [{ quote: msg1, conflictsWith: oldMem }],
              proposal: {
                file: 'memory.md', remove: oldMem, insert: revisedMem,
                reason: '新偏好与原有记忆冲突，需本人确认替换。', expected: '确认后替换原有阅读偏好。',
                evidence: [{ role: 'user', quote: msg1 }],
              },
            });
            const r = '已记录冲突记忆修订提案，等待你确认。'; emit(r); return r;
          }
          if (text.includes(msg2)) {
            (evolution = {
              basis: 'durable_feedback',
              memories: [
                { quote: addedMem, conflictsWith: null },
                { quote: '先跑最小复现再看图。', conflictsWith: revisedMem },
              ],
              proposal: {
                file: 'memory.md', remove: revisedMem, insert: secondRevised,
                reason: '新流程偏好与已保存记忆冲突，需确认替换。', expected: '确认后更新流程偏好。',
                evidence: [{ role: 'user', quote: '另外把旧流程改成先跑最小复现再看图。' }],
              },
            });
            const r = '已记下新排查习惯，并整理了旧流程的替换提案。'; emit(r); return r;
          }
          const r = '普通回答。'; emit(r); return r;
        },
      }),
    });
    const web = await openWeb(p, { workspace, port: 0, deviceTrust: async () => undefined });

    try {
      await setView(1440, 900, false);
      await page.goto(web.desktopURL());
      await page.waitForFunction(() => document.querySelector('#scope-label')?.dataset.moduleId === 'os');

      // 1. Standalone conflict memory (method=null, assets=[], pendingMemory={before,after,triggers}).
      await page.fill('#message-input', msg1);
      await page.click('#send-btn');
      await shows('#content', '已记录冲突记忆修订提案，等待你确认。');
      await shows('details.turn-change.is-pending', '当时未写入');
      await shows('details.turn-change.is-pending', '本轮提出记忆修订 · 当时未写入');
      assert.equal((await readFile(memPath, 'utf8')).trim(), oldMem, '冲突记忆在未确认前不能自动写入');

      await toggle('details.turn-change.is-pending > summary');
      await shows('details.turn-change.is-pending', '旧偏好：先看完整源码再画图。');
      await shows('details.turn-change.is-pending', '以后改为先看结构图再查关键行。');
      await shows('details.turn-change.is-pending', '当轮未自动写入');
      assert.equal(await page.evaluate(() => /尚未写入文件|待你决定|待确认 · 未写入/u.test(document.querySelector('details.turn-change.is-pending').innerText)), false);
      await shot('conflictMemoryProposed', 1440, 900);

      // 2. Approve via /evolve -> reload -> Turn 1 historical card stays truthful (past-tense, no false unwritten claim).
      await page.fill('#message-input', '/evolve');
      await page.click('#send-btn');
      await page.waitForSelector('#approve-btn', { state: 'visible' });
      await page.click('#approve-btn');
      await page.waitForFunction(() => document.querySelector('#approval-bar').hidden, undefined, { timeout: 8000 });
      assert.equal((await readFile(memPath, 'utf8')).trim(), revisedMem, '批准后 memory.md 应写入新记忆');

      await page.reload();
      await shows('details.turn-change.is-pending', '本轮提出记忆修订 · 当时未写入');
      await toggle('details.turn-change.is-pending > summary');
      await shows('details.turn-change.is-pending', '后续是否采纳以当前记忆或 /evolve 为准');
      assert.equal(await page.evaluate(() => /目前尚未写入|尚未写入文件|待你决定|待确认 · 未写入/u.test(document.querySelector('details.turn-change.is-pending').innerText)), false, '批准后旧回执不能误报目前尚未写入或待决定');
      await shot('conflictMemoryAfterApprove', 1440, 900);

      // 3. Same turn with BOTH legally added asset (assets=[memory.md]) AND conflict memory (pendingMemory).
      await page.fill('#message-input', msg2);
      await page.click('#send-btn');
      await shows('#content', '已记下新排查习惯，并整理了旧流程的替换提案。');
      await shows('details.turn-change.is-mixed', '已写入 + 当时提案');
      await shows('details.turn-change.is-mixed', '本轮已写入新记忆；另提出记忆修订（当时未写入）');
      const diskMixed = await readFile(memPath, 'utf8');
      assert.ok(diskMixed.includes(addedMem) && diskMixed.includes(revisedMem) && !diskMixed.includes(secondRevised));

      await toggle('details.turn-change.is-mixed > summary');
      await shows('details.turn-change.is-mixed .is-written-asset', '本轮已写入 · memory.md（新增记忆）');
      await shows('details.turn-change.is-mixed .is-written-asset', addedMem);
      await shows('details.turn-change.is-mixed .is-pending-memory', '本轮提出记忆修订 · memory.md（当时未写入）');
      await shows('details.turn-change.is-mixed .is-pending-memory', '先跑最小复现再看图。');
      await page.evaluate(() => document.querySelector('details.turn-change.is-mixed')?.scrollIntoView({ block: 'end' }));
      await shot('conflictMemoryMixedExpanded', 1440, 900);

      // 4. Reject via /evolve -> mobile reload -> both Turn 1 & Turn 2 historical cards stay truthful with zero overflow.
      await page.fill('#message-input', '/evolve');
      await page.click('#send-btn');
      await page.waitForSelector('#reject-btn', { state: 'visible' });
      await page.click('#reject-btn');
      await page.waitForFunction(() => document.querySelector('#approval-bar').hidden, undefined, { timeout: 8000 });
      assert.equal(await readFile(memPath, 'utf8'), diskMixed, '拒绝后冲突修订不写入，合法新增保留');

      await setView(390, 844, true);
      await page.reload();
      await page.waitForFunction(() => document.querySelectorAll('details.turn-change').length === 2, undefined, { timeout: 8000 });
      assert.deepEqual(await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth > innerWidth,
        states: [...document.querySelectorAll('details.turn-change')].map(d => d.dataset.changeState),
        falsePresent: [...document.querySelectorAll('details.turn-change')].some(d => /目前尚未写入|尚未写入文件|待你决定|待确认 · 未写入/u.test(d.innerText)),
      })), { overflow: false, states: ['pending', 'mixed'], falsePresent: false });
      await shot('conflictMemoryAfterRejectMobile', 390, 844);
      assert.equal(calls, 2);
    } finally {
      await web.close();
      await p.shutdown();
    }
  }, 'ordo-conflict-memory-web-');
}
