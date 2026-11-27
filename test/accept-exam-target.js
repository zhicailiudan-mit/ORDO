import assert from 'node:assert/strict';
import { unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJournal } from '../src/core/session-log.js';
import { createPresenter } from '../src/tui/presenter.js';
import { openWeb } from '../src/web/http.js';
import { withWorkspace } from './workspace-fixture.js';

const TARGET_A = {
  ability: '能独立判断锁交接时哪个执行实体正在修改子进程状态',
  criterion: '换一个调度切换场景，能指认持锁者、状态变更顺序并说明原因',
  boundary: '不考汇编上下文切换细节与多核内存屏障实现',
};
const TARGET_B = {
  ability: '能说明父进程在子进程置为可运行后的返回路径',
  criterion: '独立追踪释放锁后的返回流程并指出父子执行流分叉点',
  boundary: '不考内核栈帧布局与寄存器保存细节',
};

async function verifyPwaShellAssets(baseUrl) {
  const sw = await fetch(baseUrl + '/sw.js');
  assert.equal(sw.status, 200);
  assert.ok((await sw.text()).includes("'/exam-sheet.js'"), '自测预览须随 PWA 外壳一起缓存');
  assert.equal((await fetch(baseUrl + '/exam-sheet.js')).status, 200);
}

export function verifyLearningTargetExam(page, { desktopPreview, mobilePreview, checkpointDesktopPreview, checkpointMobilePreview } = {}) {
  return withWorkspace(async workspace => {
    const dir = join(workspace, 'modules/os'), journal = createJournal(dir);
    const goalPath = join(dir, 'goal.md');
    const goalText = ['# 内核学习路线', '**最终目标：** 独立说明进程创建与调度。', '## Phase 1：Objects', '### 进程对象',
      '**阶段目标：**', '分清执行实体。', '**主要学习任务：**', '1. 进程身份', '2. 内存归属',
      '**高层验收标准：**', '- 闭卷解释锁交接。'].join('\n');
    await writeFile(join(dir, 'state.md'), 'STATUS: 阅读进程创建\n接下来厘清锁交接与状态迁移。\n');
    await writeFile(join(dir, 'skills/active-gate.md'), '闭卷考核不展示旧学习内容，只按本场作答裁决。');
    await writeFile(goalPath, goalText);
    const oldExplain = '旧讲解正文：父进程释放锁前已将子进程状态设为可运行。';
    await journal.finish(await journal.begin({ text: '旧学习轮次：页表怎么映射？' }), { text: '旧历史答案：按级查页表。' });

    let mode = 'none', sends = 0;
    const prompts = [];
    const p = await createPresenter(workspace, {
      initialModule: 'os', refreshEvery: 0,
      connect: async o => ({
        close() {}, refreshContext() {},
        async send(text, delta) {
          sends++; prompts.push(text);
          const exam = text.startsWith('进入 EXAM');
          if (!exam && mode === 'targetA') o.reportLearningTarget({ target: TARGET_A });
          if (!exam && mode === 'targetB') o.reportLearningTarget({ target: TARGET_B });
          if (!exam && mode === 'clear') o.reportLearningTarget({ target: null });
          const reply = exam ? '新情境考题：若两个核心同时尝试唤醒同一子进程，谁先持有锁？' : oldExplain;
          delta?.(reply); return reply;
        },
      }),
    });
    const web = await openWeb(p, { workspace, port: 0, deviceTrust: async () => null });
    const click = async sel => {
      await page.waitForSelector(sel, { state: 'visible' });
      const ok = await page.evaluate(s => {
        const b = document.querySelector(s); b.scrollIntoView({ block: 'nearest' });
        const r = b.getBoundingClientRect();
        return !b.disabled && b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      }, sel);
      assert.equal(ok, true, '控件不可点按或被遮挡：' + sel);
      await page.press(sel, 'Enter');
    };
    const shows = async (sel, needle) => {
      await page.waitForFunction(([s, n]) => document.querySelector(s)?.innerText.includes(n), [sel, needle], { timeout: 8000 });
    };
    const installActionSpy = () => page.evaluate(() => {
      window.__actions = [];
      const orig = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const res = await orig(input, init);
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.endsWith('/api/action') && init?.body) {
          let parsed = null;
          try { parsed = JSON.parse(init.body); } catch {}
          window.__actions.push({ status: res.status, body: parsed });
        }
        return res;
      };
    });
    const lastAction = () => page.evaluate(() => window.__actions.at(-1));
    const shot = async (path, width, height) => {
      if (!path) return;
      const out = await page.cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 }, fromSurface: true });
      await writeFile(path, Buffer.from(out.data, 'base64'));
    };
    const checkViewportFit = async () => {
      const fit = await page.evaluate(() => {
        const d = document.querySelector('#exam-dialog'), r = d.getBoundingClientRect();
        return { overflowX: document.documentElement.scrollWidth > innerWidth,
          fits: r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1 };
      });
      assert.deepEqual(fit, { overflowX: false, fits: true }, '预览弹窗超出视口：' + JSON.stringify(fit));
    };
    try {
      await verifyPwaShellAssets(web.url);
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, mobile: false, deviceScaleFactor: 1 });
      await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: false });
      await page.goto(web.desktopURL());
      await shows('#content', '旧历史答案');
      await installActionSpy();

      // 1. 无目标旧会话：直接呈现「按当前断点自测」预览（看得出还没有单独通过标准），不先弹白框、不伪造标准、不计时/调模型/丢草稿
      assert.equal(await page.evaluate(() => document.querySelector('#exam-btn').dataset.hasTarget ?? null), null);
      await page.fill('#message-input', '保留在旧会话的草稿');
      await page.setInputFiles('#image-input', [fileURLToPath(new URL('../src/web/public/icon-180.png', import.meta.url))]);
      await click('#exam-btn');
      for (const piece of ['按当前断点自测', '接下来厘清锁交接与状态迁移', '还没有单独的通过标准', '开始自测', '换个范围', '继续学'])
        await shows('#exam-body', piece);
      assert.equal(await page.evaluate(() => Boolean(document.querySelector('#exam-body input'))), false);
      assert.equal(await page.evaluate(() => /要能独立做什么|通过看什么|不考什么/u.test(document.querySelector('#exam-body').innerText)), false);
      await checkViewportFit();
      await shot(checkpointDesktopPreview, 1280, 860);
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, mobile: true, deviceScaleFactor: 1 });
      await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: true });
      await checkViewportFit();
      await shot(checkpointMobilePreview, 390, 844);
      await click('#exam-body [data-exam-action="cancel"]');
      await page.waitForFunction(() => !document.querySelector('#exam-dialog').open && document.querySelector('#exam-body').innerHTML === '');
      assert.equal(sends, 0);
      assert.deepEqual(await page.evaluate(() => [
        document.querySelector('#exam-strip').hidden, document.querySelector('#exam-clock').textContent,
        document.querySelector('#message-input').value, document.querySelector('#attachment-bar').hidden,
      ]), [true, '', '保留在旧会话的草稿', false]);

      // 无目标直接从断点预览开考：发 /exam 30m，不附带 learningTarget
      await click('#exam-btn');
      await click('#exam-body [data-exam-action="start"]');
      await shows('#exam-strip', '闭卷 · 当前断点');
      const cpReq = await lastAction();
      assert.equal(cpReq.status, 202);
      assert.equal(cpReq.body.text, '/exam 30m');
      assert.equal(Object.hasOwn(cpReq.body, 'learningTarget'), false);
      await p.submit('/exam abort');
      await page.waitForFunction(() => document.querySelector('#exam-strip').hidden);
      assert.deepEqual(await page.evaluate(() => [document.querySelector('#message-input').value, document.querySelector('#attachment-bar').hidden]), ['保留在旧会话的草稿', false]);

      // 2. 含有目标：桌面/手机清晰呈现三字段与三动作，退出不计时、不调用模型、不丢草稿
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, mobile: false, deviceScaleFactor: 1 });
      await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: false });
      mode = 'targetA'; await p.submit('带我读懂锁交接和状态迁移');
      await page.waitForFunction(() => document.querySelector('#exam-btn')?.dataset.hasTarget === 'true');
      const sendsAfterLearn = sends;
      await click('#exam-btn');
      for (const piece of ['要能独立做什么', '通过看什么', '不考什么', TARGET_A.ability, TARGET_A.criterion, TARGET_A.boundary, '开始自测', '换个范围', '继续学'])
        await shows('#exam-body', piece);
      await checkViewportFit();
      await shot(desktopPreview, 1280, 860);
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, mobile: true, deviceScaleFactor: 1 });
      await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: true });
      await checkViewportFit();
      await shot(mobilePreview, 390, 844);
      await click('#exam-body [data-exam-action="cancel"]');
      await page.waitForFunction(() => !document.querySelector('#exam-dialog').open && document.querySelector('#exam-body').innerHTML === '');
      assert.equal(sends, sendsAfterLearn);
      assert.deepEqual(await page.evaluate(() => [
        document.querySelector('#exam-strip').hidden, document.querySelector('#exam-clock').textContent,
        document.querySelector('#message-input').value, document.querySelector('#attachment-bar').hidden,
      ]), [true, '', '保留在旧会话的草稿', false]);

      // 3. 过期快照：目标更新后不静默改题；点开始自测带原快照并由服务端报 409，不进入考场
      await click('#exam-btn');
      await shows('#exam-body', TARGET_A.ability);
      mode = 'targetB'; await p.submit('把焦点收窄到父进程返回路径');
      await shows('#content', '把焦点收窄到父进程返回路径');
      const sendsBeforeStale = sends;
      assert.equal(await page.evaluate(s => document.querySelector('#exam-body').innerText.includes(s), TARGET_A.ability), true);
      assert.equal(await page.evaluate(s => document.querySelector('#exam-body').innerText.includes(s), TARGET_B.ability), false);
      await click('#exam-body [data-exam-action="start"]');
      await shows('#exam-body .panel-error', '学习范围已变化');
      const staleReq = await lastAction();
      assert.equal(staleReq.status, 409);
      assert.equal(staleReq.body.action, 'send');
      assert.equal(staleReq.body.text, '/exam 30m');
      assert.equal(staleReq.body.module, 'os');
      assert.ok(staleReq.body.closeRevision);
      assert.deepEqual(staleReq.body.learningTarget, TARGET_A);
      assert.equal(sends, sendsBeforeStale);
      assert.equal(await page.evaluate(() => document.querySelector('#exam-strip').hidden && document.querySelector('#message-input').value === '保留在旧会话的草稿'), true);
      await click('#exam-body [data-exam-action="reload"]');
      await shows('#exam-body', TARGET_B.ability);

      // 4. 换个范围：才展开自定义输入，不套用旧标准也不附加无关目标
      await click('#exam-body [data-exam-action="custom"]');
      await page.waitForSelector('#exam-body input', { state: 'visible' });
      assert.equal(await page.evaluate(() => Boolean(document.querySelector('.exam-target'))), false);
      await click('#exam-body [data-exam-action="back"]');
      await shows('#exam-body', TARGET_B.ability);
      await click('#exam-body [data-exam-action="custom"]');
      await page.fill('#exam-body input', '内存归属');
      await click('#exam-body [data-exam-action="start"]');
      await shows('#exam-strip', '内存归属');
      const customReq = await lastAction();
      assert.equal(customReq.status, 202);
      assert.equal(customReq.body.text, '/exam 30m 内存归属');
      assert.equal(Object.hasOwn(customReq.body, 'learningTarget'), false);
      assert.ok(!prompts.at(-1).includes(TARGET_B.criterion));
      await p.submit('/exam abort');
      await page.waitForFunction(() => document.querySelector('#exam-strip').hidden);
      assert.deepEqual(await page.evaluate(() => [document.querySelector('#message-input').value, document.querySelector('#attachment-bar').hidden]), ['保留在旧会话的草稿', false]);

      // 5. 路线明确选点：直接以所选路线节点预览（看得出无单独通过标准），不附带无关目标，支持直接开始或换个范围
      mode = 'targetA'; await p.submit('再看一遍锁交接');
      await page.waitForFunction(() => document.querySelector('#exam-btn')?.dataset.hasTarget === 'true');
      await click('#show-route');
      await shows('#route-view', '进程对象');
      await click('.route-node:nth-of-type(2)');
      await click('.route-reader details.route-guidance > summary');
      await page.evaluate(() => [...document.querySelectorAll('.route-reader button')].find(b => b.textContent === '用这点自测')?.click());
      for (const piece of ['所选路线节点', '进程对象 / 进程身份', '未单独设定通过标准', '开始自测', '换个范围'])
        await shows('#exam-body', piece);
      assert.equal(await page.evaluate(() => Boolean(document.querySelector('#exam-body input'))), false);
      assert.equal(await page.evaluate(s => document.querySelector('#exam-body').innerText.includes(s), TARGET_A.ability), false);
      await click('#exam-body [data-exam-action="start"]');
      await shows('#exam-strip', '进程身份');
      const routeReq = await lastAction();
      assert.equal(routeReq.status, 202);
      assert.equal(routeReq.body.text, '/exam 30m 进程对象 / 进程身份');
      assert.equal(Object.hasOwn(routeReq.body, 'learningTarget'), false);
      await p.submit('/exam abort');
      await page.waitForFunction(() => document.querySelector('#exam-strip').hidden);

      // 6. 确认目标开考：带原快照，考试中不得显示旧目标与学习内容
      mode = 'targetA'; await p.submit('重新锁定当前目标');
      await page.waitForFunction(() => document.querySelector('#exam-btn')?.dataset.hasTarget === 'true');
      await click('#exam-btn');
      await shows('#exam-body', TARGET_A.criterion);
      await click('#exam-body [data-exam-action="start"]');
      await shows('#exam-strip', TARGET_A.ability);
      await shows('#content', '新情境考题');
      const startReq = await lastAction();
      assert.equal(startReq.status, 202);
      assert.equal(startReq.body.action, 'send');
      assert.equal(startReq.body.text, '/exam 30m');
      assert.equal(startReq.body.module, 'os');
      assert.deepEqual(startReq.body.learningTarget, TARGET_A);
      assert.ok(Object.values(TARGET_A).every(v => prompts.at(-1).includes(v)));
      assert.ok(!prompts.at(-1).includes(oldExplain));
      const examDom = await page.evaluate(() => ({
        text: document.body.innerText, dialogOpen: document.querySelector('#exam-dialog').open,
        dialogHtml: document.querySelector('#exam-body').innerHTML,
        clock: document.querySelector('#exam-clock').textContent,
        hasTarget: document.querySelector('#exam-btn').dataset.hasTarget ?? null,
        draft: document.querySelector('#message-input').value,
        hiddenControls: [document.querySelector('#view-tabs').hidden, document.querySelector('#pick-image-btn').hidden, document.querySelector('#attachment-bar').hidden],
      }));
      assert.equal(examDom.dialogOpen, false);
      assert.equal(examDom.dialogHtml, '');
      assert.match(examDom.clock, /^剩余 \d{2}:\d{2}$/u);
      assert.equal(examDom.hasTarget, null);
      assert.equal(examDom.draft, '');
      assert.deepEqual(examDom.hiddenControls, [true, true, true]);
      for (const forbidden of [oldExplain, '旧历史答案', TARGET_A.criterion, TARGET_A.boundary, '要能独立做什么', '通过看什么', '不考什么'])
        assert.ok(!examDom.text.includes(forbidden), '考试中不应出现旧内容：' + forbidden);
      await click('#exam-btn');
      await shows('#exam-body', '结束并评定');
      assert.equal(await page.evaluate(() => /通过看什么|不考什么/u.test(document.querySelector('#exam-body').innerText)), false);
      await click('#exam-close');
      await p.submit('/exam abort');
      await page.waitForFunction(() => document.querySelector('#exam-strip').hidden);
      assert.deepEqual(await page.evaluate(() => [document.querySelector('#message-input').value, document.querySelector('#attachment-bar').hidden]), ['保留在旧会话的草稿', false]);

      // 7. 等待考核范围（无 goal.md）：不显示旧目标和学习内容，可取消待定自测
      await unlink(goalPath);
      mode = 'targetA'; await p.submit('无纲领场景下建立目标');
      await page.waitForFunction(() => document.querySelector('#exam-btn')?.dataset.hasTarget === 'true');
      await click('#exam-btn');
      await click('#exam-body [data-exam-action="start"]');
      await shows('#exam-strip', '待补本场考核范围');
      const reqDom = await page.evaluate(() => ({
        text: document.body.innerText, clock: document.querySelector('#exam-clock').textContent,
        dialogHtml: document.querySelector('#exam-body').innerHTML,
      }));
      assert.equal(reqDom.clock, '');
      assert.equal(reqDom.dialogHtml, '');
      for (const forbidden of [oldExplain, '旧历史答案', TARGET_A.ability, TARGET_A.criterion, TARGET_A.boundary, '要能独立做什么', '通过看什么', '不考什么'])
        assert.ok(!reqDom.text.includes(forbidden), '待定范围时不应出现旧内容：' + forbidden);
      await click('#exam-btn');
      await shows('#exam-body', '取消待定自测');
      await click('#exam-body [data-exam-action="abort"]');
      await page.waitForFunction(() => document.querySelector('#exam-strip').hidden);
      assert.deepEqual(await page.evaluate(() => [document.querySelector('#message-input').value, document.querySelector('#attachment-bar').hidden]), ['保留在旧会话的草稿', false]);
    } catch (error) {
      const view = await page.evaluate(() => document.body.innerText.slice(0, 1000)).catch(() => '');
      throw Error(error.message + '，当前页面：' + view, { cause: error });
    } finally { await web.close(); await p.shutdown(); }
  }, 'ordo-target-exam-');
}
