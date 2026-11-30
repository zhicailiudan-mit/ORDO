import { stewardReply } from './steward-fixture.js';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createPresenter } from '../src/tui/presenter.js';
import { openWeb } from '../src/web/http.js';
import { withWorkspace } from './workspace-fixture.js';

export async function verifyTurnChangeWeb(page, { shots = {} } = {}) {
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

  await withWorkspace(async workspace => {
    const dir = join(workspace, 'modules/os');
    const authDir = join(workspace, 'resident-turn-change');
    const skillFile = 'skills/trace.md';
    const original = await readFile(join(dir, skillFile), 'utf8');
    await mkdir(join(workspace, 'global/skills/active-gate'), { recursive: true });
    await writeFile(join(workspace, 'global/skills/active-gate/SKILL.md'), '闭卷独立作答。');
    await writeFile(join(dir, 'goal.md'), '# 隔离目标\n独立说明对象关系。');

    const feedback1 = '以后先讲对象关系再挑细节。';
    const feedback2 = '另外可以整理一个独立排查清单方法。';
    let calls = 0, p, web, evolution = null;
    const startHost = async (port = 0, initialModule = 'os') => {
      p = await createPresenter(workspace, {
        ...(initialModule ? { initialModule } : {}), refreshEvery: 0,
        connect: async ({ loadSkill }) => ({
          close() {}, refreshContext() {}, steward: () => stewardReply({ evolution }),
          async send(text, emit) {
            evolution = null; const n = ++calls;
            if (text.includes(feedback1)) {
              await loadSkill('trace');
              (evolution = {
                basis: 'durable_feedback',
                memories: [{ quote: feedback1, conflictsWith: null }],
                proposal: {
                  file: skillFile, remove: original, insert: '先讲对象关系，再挑细节。',
                  reason: '本轮明确反馈指出应先给关系再展开细节。', expected: '下次先讲对象关系，再挑细节。',
                  evidence: [{ role: 'user', quote: feedback1 }],
                },
              });
              const r = '好的，这轮已按先讲对象关系的方式回答。'; emit(r); return r;
            }
            if (text.includes(feedback2)) {
              (evolution = {
                basis: 'method_defect', memories: [],
                proposal: {
                  file: 'skills/checklist.md', remove: '', insert: '先核对对象归属，再检查状态切换。',
                  reason: '现有方法未覆盖独立排查步骤。', expected: '新增 checklist 方法供排查使用。',
                  evidence: [{ role: 'user', quote: feedback2 }],
                },
              });
              const r = '已整理一份新的 checklist 方法建议，待你确认。'; emit(r); return r;
            }
            const r = '普通回答 #' + n + '。'; emit(r); return r;
          },
        }),
      });
      web = await openWeb(p, { workspace, port, desktopAuthDir: authDir, deviceTrust: async () => undefined });
      return Number(new URL(web.url).port);
    };
    const stopHost = async () => { await web?.close(); await p?.shutdown(); web = null; p = null; };

    try {
      const port = await startHost(0, 'os');
      await setView(1440, 900, false);
      await page.goto(web.desktopURL());
      await page.waitForFunction(() => document.querySelector('#scope-label')?.dataset.moduleId === 'os');

      // Turn 1: ordinary Q&A -> zero change cards.
      await page.fill('#message-input', '先问一个普通概念');
      await page.click('#send-btn');
      await shows('#content', '普通回答 #1。');
      assert.equal(await page.evaluate(() => document.querySelectorAll('details.turn-change').length), 0, '普通问答不能出现空回执卡');

      // Turn 2: durable feedback -> written method + memory receipt directly under Turn 2's answer.
      await page.fill('#message-input', feedback1);
      await page.click('#send-btn');
      await shows('#content', '好的，这轮已按先讲对象关系的方式回答。');
      await shows('details.turn-change.is-written', '已写入');
      await shows('details.turn-change.is-written', 'trace');

      // Turn 3: ordinary follow-up -> receipt stays on Turn 2, does NOT bleed onto Turn 3.
      await page.fill('#message-input', '继续下一个普通问题');
      await page.click('#send-btn');
      await shows('#content', '普通回答 #3。');
      const afterTurn3 = await page.evaluate(() => [...document.querySelectorAll('.entry-assistant')].map(a => ({
        text: a.querySelector('.md-body')?.innerText.trim(),
        cards: [...a.querySelectorAll('details.turn-change')].map(d => ({ state: d.dataset.changeState, summary: d.querySelector('summary')?.innerText })),
      })));
      assert.equal(afterTurn3.length, 3);
      assert.equal(afterTurn3[0].cards.length, 0);
      assert.equal(afterTurn3[1].cards.length, 1);
      assert.equal(afterTurn3[1].cards[0].state, 'written');
      assert.equal(afterTurn3[2].cards.length, 0, '下一轮普通问答不能串挂上一轮回执');

      // Turn 4: pending new skill -> distinct "当时未写入" receipt on Turn 4 while Turn 2 stays visible.
      await page.fill('#message-input', feedback2);
      await page.click('#send-btn');
      await shows('#content', '已整理一份新的 checklist 方法建议，待你确认。');
      await shows('details.turn-change.is-pending', '当时未写入');
      await shows('details.turn-change.is-pending', 'checklist');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await shot('turnChangeDesktopCollapsed', 1440, 900);

      // Verify host restart + reconnect preserves BOTH receipts on their exact turns without duplicating or re-alerting.
      web.drain();
      await stopHost();
      await shows('#conn-pill', '重连中');
      await startHost(port, 'os');
      await page.waitForFunction(() => document.querySelector('#conn-pill').hidden &&
        document.querySelectorAll('details.turn-change').length === 2, undefined, { timeout: 8000 });
      const afterReconnect = await page.evaluate(() => ({
        bannerText: document.querySelector('#banner').hidden ? '' : document.querySelector('#banner').innerText,
        perTurn: [...document.querySelectorAll('.entry-assistant')].map(a =>
          [...a.querySelectorAll('details.turn-change')].map(d => [d.dataset.changeTurnId, d.dataset.changeState])),
      }));
      assert.equal(afterReconnect.bannerText.includes('本轮已保存'), false, '重连不应把旧回执重新弹成新通知');
      assert.equal(afterReconnect.bannerText.includes('重连'), false, '重连成功后不应残留重连横幅');
      assert.deepEqual(afterReconnect.perTurn.map(c => c.length), [0, 1, 0, 1], '重连后两次变更仍在各自回答旁，无重复无错挂');
      assert.notEqual(afterReconnect.perTurn[1][0][0], afterReconnect.perTurn[3][0][0]);
      assert.equal(afterReconnect.perTurn[1][0][1], 'written');
      assert.equal(afterReconnect.perTurn[3][0][1], 'pending');

      // Expand both cards to verify diff, source quote, and past-tense point-in-time clarification.
      const toggle = async sel => {
        await page.evaluate(s => document.querySelector(s)?.scrollIntoView({ block: 'center' }), sel);
        await page.click(sel);
      };
      await toggle('details.turn-change.is-written > summary');
      await shows('details.turn-change.is-written', '先讲对象关系，再挑细节。');
      await shows('details.turn-change.is-written', 'memory.md');
      await toggle('details.turn-change.is-pending > summary');
      await shows('details.turn-change.is-pending', '当轮仅记录为待确认草案、当时未写入');
      await page.evaluate(() => document.querySelector('details.turn-change.is-pending')?.scrollIntoView({ block: 'end' }));
      await shot('turnChangeDesktopExpanded', 1440, 900);

      // Mobile viewport + reload: both receipts persist cleanly with zero overflow.
      await setView(390, 844, true);
      await page.reload();
      await page.waitForFunction(() => document.querySelectorAll('details.turn-change').length === 2, undefined, { timeout: 8000 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await shot('turnChangeMobile', 390, 844);

      // Exam mode hides all turn-change receipts.
      await p.submit('/exam 1m 对象关系');
      await page.waitForFunction(() => !document.querySelector('#exam-strip').hidden, undefined, { timeout: 8000 });
      assert.equal(await page.evaluate(() => document.querySelectorAll('details.turn-change').length), 0, '考核模式不展示回执');
      await p.submit('/exam abort');

      // Private agy module hides all turn-change receipts.
      await p.submit('/list');
      await writeFile(join(dir, 'module.yaml'), 'name: 隔离私域\nforeground: {provider: agy, model: private}\n');
      await p.submit('/use os');
      await page.waitForFunction(() => document.querySelector('#scope-label')?.dataset.moduleId === 'os');
      assert.equal(await page.evaluate(() => document.querySelectorAll('details.turn-change').length), 0, '私域模块不展示回执');
      assert.equal(calls, 5, '仅预期 4 次普通对话与 1 次闭卷开题，无多余模型调用');
    } finally {
      await stopHost();
    }
  }, 'ordo-turn-change-web-');
}
