import { stewardReply, targetReply } from './steward-fixture.js';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJournal } from '../src/core/session-log.js';
import { createPresenter } from '../src/tui/presenter.js';
import { openWeb } from '../src/web/http.js';
import { withWorkspace } from './workspace-fixture.js';

const WRITING_TARGET_A = {
  ability: '能把一段含糊结论改写成先给主张、再用两条事实支撑的短段落',
  criterion: '拿一段真实草稿改写后，读者能在十秒内复述核心主张与依据',
  boundary: '先不抠修辞润色与全文篇幅结构',
};
const WRITING_TARGET_B = {
  ability: '能把长段落拆成因果递进的两句短断言',
  criterion: '删掉连接词后每句仍独立成立且前后顺序不可互换',
  boundary: '先不改标题层级与引用格式',
};

async function verifyPwaShellAssets(baseUrl) {
  const pubDir = fileURLToPath(new URL('../src/web/public/', import.meta.url));
  const sw = await (await fetch(baseUrl + '/sw.js')).text();
  assert.match(sw, /ordo-shell-\d+\.\d+\.\d+-[a-f0-9]{8}/u);
  const listed = new Set(JSON.parse(/const SHELL_ASSETS = new Set\((\[[^;]+\])\);/u.exec(sw)[1]));
  const files = await readdir(pubDir, { recursive:true });
  for (const name of files) {
    if (name === 'sw.js' || name === 'desktop-login.js') continue;
    if (!(await stat(join(pubDir,name))).isFile()) continue;
    const path = '/' + name.replaceAll('\\','/');
    assert.ok(listed.has(path), 'PWA SHELL_ASSETS 缺少静态资源：' + path);
    assert.equal((await fetch(baseUrl + path)).status, 200, '静态资源无法读取：' + path);
  }
}

export function verifyLearningTargetExam(page, { splitFocusShot, mobileFocusShot, splitRouteShot } = {}) {
  return withWorkspace(async workspace => {
    const dir = join(workspace, 'modules/writing'), journal = createJournal(dir);
    await mkdir(join(dir, 'skills'), { recursive: true });
    await writeFile(join(dir, 'module.yaml'), 'name: 技术写作\n');
    await writeFile(join(dir, 'state.md'), 'STATUS: 练习清晰表达结论\n接下来用一篇真实短评练习先亮结论再给证据。\n');
    await writeFile(join(dir, 'skills/active-gate.md'), '闭卷自测不展示旧学习内容，只按本场独立作答裁决。');
    const goalPath = join(dir, 'goal.md');
    await writeFile(goalPath, ['# 写作训练路线', '**最终目标：** 能把复杂判断写得短而可核对。', '## Phase 1：段落主张',
      '**阶段目标：** 每段先说清一个可检验结论。', '**主要学习任务：**', '1. 结论前置', '2. 证据收敛',
      '**高层验收标准：**', '- 独立把散乱笔记改写成一段结论加证据。'].join('\n'));
    const oldExplain = '旧讲解正文：把结论放到段首，把背景挪到支撑句里。';
    await journal.finish(await journal.begin({ text: '闲聊一下，今天先看看上次写到哪。' }), { text: '旧历史回复：上次停在段落结构。' });

    let mode = 'none', sends = 0;
    const prompts = [];
    const p = await createPresenter(workspace, {
      initialModule: 'writing', refreshEvery: 0,
      connect: async o => ({
        close() {}, refreshContext() {},
        steward:()=>mode==='targetA'?targetReply(WRITING_TARGET_A):mode==='targetB'?targetReply(WRITING_TARGET_B):mode==='clear'?targetReply(null):stewardReply(),
        async send(text, delta) {
          sends++; prompts.push(text);
          const examTurn = text.startsWith('进入 EXAM');
          const reply = examTurn ? '新情境自测：请把这段散乱会议纪要独立改写成结论前置的一段话。'
            : mode === 'clear' ? '好的，先聊到这里，放松一下。' : oldExplain;
          delta?.(reply); return reply;
        },
      }),
    });
    const web = await openWeb(p, { workspace, port: 0, deviceTrust: async () => null });
    const click = async sel => {
      await page.waitForSelector(sel, { state: 'visible' });
      await page.waitForFunction(s => { const b = document.querySelector(s); return Boolean(b && !b.disabled); }, sel, { timeout: 6000 });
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
          let parsed = null; try { parsed = JSON.parse(init.body); } catch {}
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
    const setViewport = async (width, height, mobile) => {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width, height, mobile, deviceScaleFactor: 1 });
      await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: mobile });
    };
    try {
      await verifyPwaShellAssets(web.url);
      // 分屏视口（680x860）启动非 OS 模块
      await setViewport(680, 860, false);
      await page.goto(web.desktopURL());
      await shows('#content', '旧历史回复');
      await installActionSpy();

      // 1. 无目标闲聊：无空卡、无强制任务、闭卷按钮为安静次要工具（不高亮）
      assert.deepEqual(await page.evaluate(() => {
        const f = document.querySelector('details.learning-focus'), b = document.querySelector('#exam-btn');
        return { focusHidden: f.hidden, focusEmpty: f.innerHTML === '', hasTargetAttr: b.dataset.hasTarget ?? null,
          isExam: document.querySelector('#app').classList.contains('is-exam'),
          border: getComputedStyle(b).borderTopColor };
      }), { focusHidden: true, focusEmpty: true, hasTargetAttr: null, isExam: false, border: 'rgba(0, 0, 0, 0)' });

      // 2. 目标地图（非 OS 模块）：区分「先看全貌」与「从这点动手学」两条意图，保留原文指针与既有草稿，闭卷仅为页脚次要链接
      await page.fill('#message-input', '先记一句已有想法');
      await click('#show-route');
      await shows('#route-view', '写作训练路线');
      await click('.route-node:nth-of-type(2)');
      await shows('.route-reader', '结论前置');
      const routeButtons = await page.evaluate(() => ({
        actions: [...document.querySelectorAll('.route-actions button')].map(b => [b.textContent, b.classList.contains('btn-primary')]),
        examInActions: Boolean(document.querySelector('.route-actions .route-exam-link')),
        examInFoot: document.querySelector('.route-foot .route-exam-link')?.textContent ?? null,
      }));
      assert.deepEqual(routeButtons, {
        actions: [['从这点动手学 ↗', true], ['先看全貌 ↗', false]],
        examInActions: false, examInFoot: '闭卷自测这点',
      });
      await shot(splitRouteShot, 680, 860);
      // 2a. 阶段/全景入口「先看全貌」：只问角色、关系与可略过处，不布置动手动作，且不覆盖已有草稿
      await page.evaluate(() => [...document.querySelectorAll('.route-actions button')].find(b => b.textContent === '先看全貌 ↗')?.click());
      await page.waitForFunction(() => document.querySelector('#route-view').hidden);
      const overviewDraft = await page.evaluate(() => document.querySelector('#message-input').value);
      assert.ok(overviewDraft.startsWith('先记一句已有想法\n'), '应保留既有草稿而非覆盖');
      assert.match(overviewDraft, /「段落主张」（goal\.md:\d+）.*角色.*关系.*略过/u);
      assert.doesNotMatch(overviewDraft, /自己能动手做什么|怎样看结果/u);
      assert.equal(sends, 0, '看全貌只准备普通草稿，不调模型或开考');
      // 2b. 节点动手入口「从这点动手学」：带节点原文指针并明确动手做什么与怎样看结果，不硬编码 OS
      await page.fill('#message-input', '');
      await click('#show-route');
      await click('.route-node:nth-of-type(2)');
      await click('.route-actions .btn-primary');
      await page.waitForFunction(() => document.querySelector('#route-view').hidden);
      const routeDraft = await page.evaluate(() => document.querySelector('#message-input').value);
      assert.match(routeDraft, /「结论前置」（goal\.md:\d+）/u);
      assert.match(routeDraft, /动手做什么.*怎样看结果.*放一放/u);
      assert.doesNotMatch(routeDraft, /机制|内核|源码/u);
      assert.equal(sends, 0, '路线点选只生成普通草稿，不直接调模型或开考');

      // 3. 有目标非考试路径：发普通消息后直接在对话流呈现「接下来自己能做什么 / 怎样看结果 / 哪些先放一放」，无需打开闭卷弹窗
      mode = 'targetA';
      await click('#send-btn');
      await shows('#content', oldExplain);
      for (const piece of ['当前一步', '接下来自己能做什么', '怎样看结果', '哪些先放一放',
        WRITING_TARGET_A.ability, WRITING_TARGET_A.criterion, WRITING_TARGET_A.boundary])
        await shows('details.learning-focus', piece);
      assert.deepEqual(await page.evaluate(() => ({
        dialogOpen: document.querySelector('#exam-dialog').open,
        focusOpen: document.querySelector('details.learning-focus').open,
        examHighlighted: document.querySelector('#app').classList.contains('is-exam') || Boolean(document.querySelector('#exam-btn').dataset.hasTarget),
        overflowX: document.documentElement.scrollWidth > innerWidth,
      })), { dialogOpen: false, focusOpen: true, examHighlighted: false, overflowX: false });
      await page.fill('#message-input', '先保留在正常对话里的草稿');
      await page.setInputFiles('#image-input', [fileURLToPath(new URL('../src/web/public/icon-180.png', import.meta.url))]);
      await shot(splitFocusShot, 680, 860);

      // 切到手机视口（390x844）：正常对话内目标可读、可折叠展开、无横向溢出、草稿与图片保留
      await setViewport(390, 844, true);
      await page.evaluate(() => document.querySelector('details.learning-focus').scrollIntoView({ block: 'end' }));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await shot(mobileFocusShot, 390, 844);
      await click('summary.learning-focus-head');
      assert.equal(await page.evaluate(() => document.querySelector('details.learning-focus').open), false);
      await click('summary.learning-focus-head');
      assert.equal(await page.evaluate(() => document.querySelector('details.learning-focus').open), true);

      // 无目标闲聊/暂停清除目标：正常对话继续，不走考试，清除后不留空卡
      mode = 'clear'; await p.submit('先歇会儿，随便聊聊');
      await shows('#content', '放松一下');
      assert.deepEqual(await page.evaluate(() => {
        const f = document.querySelector('details.learning-focus');
        return { hidden: f.hidden, empty: f.innerHTML === '', draft: document.querySelector('#message-input').value,
          imgHidden: document.querySelector('#attachment-bar').hidden };
      }), { hidden: true, empty: true, draft: '先保留在正常对话里的草稿', imgHidden: false });

      // 4. 可选闭卷自测：过期 409 不静默改题、换个范围不带旧目标、确认目标开考、考中隔离且计时/取消/结案好找
      const mobilePick = async label => {
        await click('#more-btn');
        await page.waitForSelector('#mobile-sheet', { state: 'visible' });
        await page.evaluate(l => [...document.querySelectorAll('#mobile-sheet button')].find(b => b.textContent.includes(l))?.click(), label);
      };
      mode = 'targetA'; await p.submit('回来继续练结论前置');
      await shows('details.learning-focus', WRITING_TARGET_A.ability);
      await mobilePick('闭卷自测');
      await shows('#exam-body', WRITING_TARGET_A.ability);
      mode = 'targetB'; await p.submit('把范围收窄到两句因果断言');
      await shows('#content', '把范围收窄到两句因果断言');
      const sendsBeforeStale = sends;
      assert.equal(await page.evaluate(s => document.querySelector('#exam-body').innerText.includes(s), WRITING_TARGET_A.ability), true);
      await click('#exam-body [data-exam-action="start"]');
      await shows('#exam-body .panel-error', '学习范围已变化');
      const staleReq = await lastAction();
      assert.equal(staleReq.status, 409);
      assert.equal(staleReq.body.text, '/exam 30m');
      assert.deepEqual(staleReq.body.learningTarget, WRITING_TARGET_A);
      assert.equal(sends, sendsBeforeStale);
      await click('#exam-body [data-exam-action="reload"]');
      await shows('#exam-body', WRITING_TARGET_B.ability);
      await click('#exam-body [data-exam-action="custom"]');
      await page.fill('#exam-body input', '证据收敛');
      await click('#exam-body [data-exam-action="start"]');
      await shows('#exam-strip', '证据收敛');
      assert.equal(Object.hasOwn((await lastAction()).body, 'learningTarget'), false);
      await p.submit('/exam abort');
      await page.waitForFunction(() => document.querySelector('#exam-strip').hidden);

      // 路线次要入口「闭卷自测这点」仍可用，不混入无关 learningTarget
      mode = 'targetA'; await p.submit('再设一次当前目标');
      await shows('details.learning-focus', WRITING_TARGET_A.ability);
      await mobilePick('学习路线');
      await click('.route-node:nth-of-type(2)');
      await click('.route-foot .route-exam-link');
      await shows('#exam-body', '所选路线节点');
      await shows('#exam-body', '段落主张 / 结论前置');
      await click('#exam-body [data-exam-action="start"]');
      await shows('#exam-strip', '结论前置');
      assert.equal(Object.hasOwn((await lastAction()).body, 'learningTarget'), false);
      await p.submit('/exam abort');
      await page.waitForFunction(() => document.querySelector('#exam-strip').hidden);

      // 确认目标开考：考中隐藏 .learning-focus 与旧内容，顶栏高亮「本场自测」与倒计时，可找到结案/放弃，退出后恢复草稿与图片
      mode = 'targetA'; await p.submit('确认后自愿开考');
      await shows('details.learning-focus', WRITING_TARGET_A.ability);
      await mobilePick('闭卷自测');
      await click('#exam-body [data-exam-action="start"]');
      await shows('#exam-strip', WRITING_TARGET_A.ability);
      await shows('#content', '新情境自测');
      const examState = await page.evaluate(() => ({
        text: document.body.innerText, focusHidden: document.querySelector('details.learning-focus').hidden,
        focusEmpty: document.querySelector('details.learning-focus').innerHTML === '',
        isExam: document.querySelector('#app').classList.contains('is-exam'),
        btnText: document.querySelector('#exam-btn').textContent,
        clock: document.querySelector('#exam-clock').textContent,
        draft: document.querySelector('#message-input').value,
      }));
      assert.equal(examState.focusHidden, true);
      assert.equal(examState.focusEmpty, true);
      assert.equal(examState.isExam, true);
      assert.equal(examState.btnText, '本场自测');
      assert.match(examState.clock, /^剩余 \d{2}:\d{2}$/u);
      assert.equal(examState.draft, '');
      for (const forbidden of [oldExplain, '旧历史回复', WRITING_TARGET_A.criterion, WRITING_TARGET_A.boundary, '接下来自己能做什么', '怎样看结果', '哪些先放一放'])
        assert.ok(!examState.text.includes(forbidden), '开考期间不应显示旧目标或学习内容：' + forbidden);
      await click('#exam-btn');
      await shows('#exam-body', '结束并评定');
      await shows('#exam-body', '放弃本场自测');
      await click('#exam-close');
      await p.submit('/exam abort');
      await page.waitForFunction(() => document.querySelector('#exam-strip').hidden);
      assert.deepEqual(await page.evaluate(() => [document.querySelector('#message-input').value, document.querySelector('#attachment-bar').hidden]), ['先保留在正常对话里的草稿', false]);

      // 5. 无 goal.md 旧会话也能自愿开考（按钮入口 + 保留 /exam 旧路径），待定范围不展示旧学习内容，取消入口好找
      await unlink(goalPath);
      mode = 'none'; await p.submit('移除目标后的普通提问');
      await shows('#content', '移除目标后的普通提问');
      assert.equal(await page.evaluate(() => document.querySelector('#show-route').hidden), true);
      await mobilePick('闭卷自测');
      await shows('#exam-body', '按当前断点自测');
      await shows('#exam-body', '确认本场范围后计时');
      await click('#exam-body [data-exam-action="start"]');
      await shows('#exam-strip', '待补本场考核范围');
      assert.equal(await page.evaluate(() => document.querySelector('#app').classList.contains('is-exam') && document.querySelector('details.learning-focus').hidden), true);
      await click('#exam-btn');
      await shows('#exam-body', '取消待定自测');
      await click('#exam-body [data-exam-action="abort"]');
      await page.waitForFunction(() => document.querySelector('#exam-strip').hidden);
      // 保留输入框直接 /exam 旧路径（不污染原草稿，先移除图片后测试命令）
      await click('#attachment-remove');
      await page.fill('#message-input', '/exam 15m 会议纪要改写');
      await click('#send-btn');
      await shows('#exam-strip', '待补本场考核范围');
      assert.equal((await lastAction()).body.text, '/exam 15m 会议纪要改写');
      assert.equal(Object.hasOwn((await lastAction()).body, 'learningTarget'), false);
      await p.submit('/exam abort');
      await page.waitForFunction(() => document.querySelector('#exam-strip').hidden);
    } catch (error) {
      const view = await page.evaluate(() => document.body.innerText.slice(0, 1000)).catch(() => '');
      throw Error(error.message + '，当前页面：' + view, { cause: error });
    } finally { await web.close(); await p.shutdown(); }
  }, 'ordo-target-exam-');
}
