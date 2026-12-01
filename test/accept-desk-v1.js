import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { twoPagePdf } from './pdf-fixture.js';
import { createJournal, readJournal } from '../src/core/session-log.js';
import { consolidateMemory } from '../src/core/dream-consolidation.js';
import { buildGlobalPromotion } from '../src/core/global-promotion.js';
import { readEvolution, decideEvolution } from '../src/core/evolution.js';
import { createPresenter } from '../src/tui/presenter.js';
import { openWeb } from '../src/web/http.js';
import { withWorkspace } from './workspace-fixture.js';
import { installDefaultSkills } from '../src/core/skills.js';

export async function verifyDeskV1Web(page, { shots = {} } = {}) {
  let captureScale=1;
  const shot = async (k, w, h) => {
    if (!shots[k]) return;
    const raw = await page.cdp('Page.captureScreenshot', {
      format: 'png', clip: { x: 0, y: 0, width: Math.round(w*captureScale), height: Math.round(h*captureScale), scale: 1/captureScale }, fromSurface: true,
    });
    await writeFile(shots[k], Buffer.from(raw.data, 'base64'));
  };
  const setView = async (w, h, m = false) => {
    const metrics={width:w,height:h,mobile:m,deviceScaleFactor:1};
    await page.cdp('Emulation.setDeviceMetricsOverride', metrics);
    const scale=w/await page.evaluate(()=>innerWidth);
    captureScale=scale;
    if(Math.abs(scale-1)>.01)await page.cdp('Emulation.setDeviceMetricsOverride',{...metrics,width:Math.round(w*scale),height:Math.round(h*scale)});
    await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: m });
    assert.ok(Math.abs(await page.evaluate(()=>innerWidth)-w)<=2,'验收 CSS 视口必须匹配请求尺寸');
  };
  const shows = async (s, n) => {
    try { await page.waitForFunction(([sel, str]) => document.querySelector(sel)?.innerText.includes(str), [s, n], { timeout: 8000 }); }
    catch (e) {
      const txt = await page.evaluate(() => document.body.innerText.slice(0, 600)).catch(() => '');
      throw Error(`未显示 ${s} → ${n}，当前页面：${txt}`, { cause: e });
    }
  };
  const noOverflow = async label => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `横向溢出：${label}`);
  const noteBody = () => page.evaluate(() => document.querySelector('[data-notes-editor] .ordo-codemirror')?.shadowRoot?.querySelector('.cm-content')?.textContent || '');
  const writeNote = async text => {
    await page.waitForFunction(() => Boolean(document.querySelector('[data-notes-editor] .ordo-codemirror')?.shadowRoot?.querySelector('.cm-content')));
    await page.evaluate(() => document.querySelector('[data-notes-editor] .ordo-codemirror').shadowRoot.querySelector('.cm-content').focus());
    await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.insertText(text);
  };

  await withWorkspace(async workspace => {
    await installDefaultSkills(workspace);
    const osDir = join(workspace, 'modules/os');
    // External clean directory for real xv6-like C source registration (strictly outside workspace)
    const extRoot = await mkdtemp(join(tmpdir(), 'ordo-desk-res-'));
    await mkdir(join(extRoot, 'kernel'), { recursive: true });
    const procLines = Array.from({ length: 520 }, (_, i) => {
      const n = i + 1;
      if (n === 72) return '  acquire(&child->lock);';
      if (n === 73) return '  child->state = RUNNABLE; // ORDO_TARGET_LINE_73';
      if (n === 74) return '  release(&child->lock);';
      return `// kernel/proc.c line ${n}`;
    }).join('\n') + '\n';
    await writeFile(join(extRoot, 'kernel/proc.c'), procLines);
    await writeFile(join(extRoot, 'kernel/reference.pdf'), twoPagePdf());
    await writeFile(join(extRoot,'kernel/guide.md'),'# 状态与所有权\n\n先核对对象，再观察状态变化。\n\n## 边界\n\n局部问题不重画全景。\n');

    await writeFile(join(osDir, 'module.yaml'), [
      'name: 操作系统',
      'recipe: study',
      'resources:',
      `  xv6: ${JSON.stringify(extRoot)}`,
      'resourceMeta:',
      '  xv6:',
      '    label: xv6',
      '    kind: directory',
    ].join('\n') + '\n');
    await writeFile(join(osDir, 'state.md'), [
      'STATUS: 进程调度与上下文切换边界核对——这是一段很长的旧版首行摘要，用来验证 V1 四字段投影不会把 200 字直接塞进大号粗体 H2 导致 9 行巨型标题压垮整个首屏，同时保证下一步和目标不会出现前缀重复。',
      '下一步：对比 swtch() 与 trapret 的寄存器保存边界',
    ].join('\n'));
    await writeFile(join(osDir, 'goal.md'), '# 操作系统学习路线\n**最终目标：** 独立说清进程调度与页表隔离。\n## Phase 1：进程\n### 调度与锁\n**阶段目标：** 分清持锁与释放边界。\n**主要学习任务：**\n1. 进程状态迁移\n2. 调度器切出\n');
    await writeFile(join(osDir, 'memory.md'), '<!-- ORDO:EXAM_GAP 2026-11-01 调度锁交接 -->\n- 未说明 child->lock 由调度器释放\n<!-- /ORDO:EXAM_GAP -->\n- 先看对象所有权再读函数细节\n');
    await writeFile(join(osDir, 'skills/active-gate.md'), '闭卷独立作答。');
    const journal = createJournal(osDir);
    await journal.finish(await journal.begin({ text: '为什么 child->lock 不能由 fork 直接释放？' }), {
      text: '因为子进程尚未完成上下文切入，对照 `xv6:kernel/proc.c:73`，必须由调度器在 `swtch()` 之后释放。\n\n```c xv6:kernel/proc.c\n72  acquire(&child->lock);\n73  child->state = RUNNABLE;\n74  release(&child->lock);\n```',
    });

    let modelCalls = 0;
    const plannedGoal = '# 调度机制\n## Phase 1：建立状态模型\n### 学习任务\n- 自己画进程状态图\n### 验收标准\n- 独立解释持锁交接\n## Phase 2：验证调度边界\n### 学习任务\n- 核对一次上下文切换\n';
    const p = await createPresenter(workspace, {
      refreshEvery: 0,
      connect: async () => ({
        async close() {}, refreshContext() {},
        async send(text, emit) {
          modelCalls++;
          if (text.includes('[本人本次选用的方法 goal-architect')) {
            assert.match(text, /验收标准/u);
            const r = '目标草案：\n\n```markdown goal.md\n' + plannedGoal + '```'; emit(r); return r;
          }
          const r = `收到：${text.slice(0, 24)}`; emit(r); return r;
        },
      }),
    });
    const web = await openWeb(p, { workspace, port: 0, deviceTrust: async () => null });

    try {
      await setView(1920, 1080, false);
      await page.goto(web.desktopURL());
      await page.evaluate(() => {
        window.__cspErrors = [];
        document.addEventListener('securitypolicyviolation', e => {
          const fromSelf = !e.sourceFile || e.sourceFile.startsWith(location.origin);
          if (fromSelf || /^(?:style|script|font|worker)-src/u.test(e.violatedDirective)) {
            window.__cspErrors.push(e.violatedDirective + ':' + e.blockedURI);
          }
        });
        window.addEventListener('error', e => window.__cspErrors.push('ERR:' + e.message));
      });

      // 1. Wide 1920x1080 overview: resumable focus, adjustable rail, engine status only in settings.
      await shows('.home-title', '总览');
      await shows('#desk-nav', '操作系统');
      await shows('.resume-card', '对比 swtch() 与 trapret');
      await shows('#scope-label', '总览');
      await shows('.focus-header', '当前焦点');
      await shows('.module-directory', '模块速查');
      const homeHierarchy = await page.evaluate(() => {
        const r = selector => document.querySelector(selector).getBoundingClientRect();
        const a = r('.resume-card'), b = r('.module-directory'), c = r('.growth-panel');
        return a.right <= b.left && Math.abs(a.top - b.top) < 2 && c.top >= Math.max(a.bottom, b.bottom);
      });
      assert.equal(homeHierarchy, true, '首屏并排显示焦点与模块速查，成长记录在下方');
      const growthY = await page.evaluate(() => document.querySelector('.growth-panel').getBoundingClientRect().top);
      await page.press('.module-group[data-group="project"] summary', 'Enter');
      assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.module-group[open]')].map(e => e.dataset.group)), ['project']);
      await page.fill('.module-search', '操作系统');
      assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.module-group[open] .module-card')].map(e => e.dataset.moduleId)), ['os']);
      await page.fill('.module-search', '');
      assert.equal(await page.evaluate(() => document.querySelector('.growth-panel').getBoundingClientRect().top), growthY, '折叠与筛选不推动成长记录');
      assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.module-group[open]')].map(e => e.dataset.group)), ['project']);
      const setFocus = value => page.evaluate(value => {
        const select = document.querySelector('.focus-select');
        select.value = value;
        select.dispatchEvent(new Event('change'));
      }, value);
      const routingBeforeFocus = web.desktop.snapshot().module;
      await setFocus('ops');
      await shows('.focus-identity', '工程卫生');
      assert.equal(await page.evaluate(() => document.querySelector('.growth-panel').getBoundingClientRect().top), growthY, '切焦点不推动成长记录');
      await shows('#scope-label', '总览');
      assert.equal(web.desktop.snapshot().module, routingBeforeFocus);
      assert.equal(modelCalls, 0);
      assert.equal(await page.evaluate(() => document.querySelector('.module-card[data-module-id="ops"]').dataset.focus), 'true');
      await page.reload();
      await shows('.focus-identity', '工程卫生');
      await setFocus('');
      await shows('.focus-identity', '操作系统');
      await page.evaluate(() => {
        window.__cspErrors = [];
        document.addEventListener('securitypolicyviolation', e => {
          if (!e.sourceFile || e.sourceFile.startsWith(location.origin) || /^(?:style|script|font|worker)-src/u.test(e.violatedDirective)) {
            window.__cspErrors.push(e.violatedDirective + ':' + e.blockedURI);
          }
        });
        window.addEventListener('error', e => window.__cspErrors.push('ERR:' + e.message));
      });
      assert.equal(await page.evaluate(() => document.querySelector('.lobby-wrap').innerText.includes('本地推理引擎')), false);
      await page.waitForSelector('.growth-cell', { state: 'visible' });
      assert.deepEqual(await page.evaluate(() => [
        document.querySelectorAll('.growth-cell').length,
        document.querySelector('.lobby-wrap').innerText.includes('待复验'),
      ]), [84, false]);
      await page.focus('#nav-resizer');
      await page.press('#nav-resizer', 'End');
      assert.equal(await page.evaluate(() => document.querySelector('#desk-nav').offsetWidth), 320);
      await page.click('#nav-toggle');
      assert.equal(await page.evaluate(() => document.querySelector('#nav-resizer').hidden), true);
      const marks = await page.evaluate(() => [...document.querySelectorAll('[data-nav-module] .nav-monogram')].map(b => b.textContent));
      assert.equal(marks.length, new Set(marks).size, '收起的模块标识须可辨认');
      assert.equal(await page.evaluate(() => document.querySelector('#nav-toggle').closest('.nav-header') !== null), true);
      await page.hover('[data-nav-module="os"]');
      await shows('#nav-tooltip', '操作系统');
      await shot('deskNavCollapsed', 1920, 1080);
      await page.click('#nav-toggle');
      assert.equal(await page.evaluate(() => document.querySelector('#desk-nav').offsetWidth), 320);
      await page.press('#nav-resizer', 'ArrowLeft');
      assert.equal(await page.evaluate(() => document.querySelector('#nav-resizer').getAttribute('aria-valuenow')), '304');
      for (let i = 0; i < 4; i++) await page.press('#nav-resizer', 'ArrowLeft');
      const grip = await page.evaluate(() => {
        const r = document.querySelector('#nav-resizer').getBoundingClientRect();
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
      });
      await page.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...grip, button: 'left', buttons: 1, clickCount: 1 });
      await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: grip.x + 16, y: grip.y, buttons: 1 });
      await page.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: grip.x + 16, y: grip.y, button: 'left', clickCount: 1 });
      assert.equal(await page.evaluate(() => document.querySelector('#desk-nav').offsetWidth), 256);
      await page.press('#nav-resizer', 'ArrowLeft');
      await page.click('[data-nav-global="settings"]');
      await shows('.settings-trail', '通用');
      assert.match(await page.evaluate(() => document.querySelector('.settings-version')?.textContent), /^\d+\.\d+\.\d+ · [0-9a-f]{8}$/u);
      await page.fill('.settings-search', 'Claude');
      await page.press('.settings-search', 'Enter');
      await shows('#studio-view', 'Claude Code');
      await shot('deskSettings', 1920, 1080);
      await page.click('.settings-back');
      await shows('.home-title', '总览');
      const homeCheck = await page.evaluate(() => {
        const nav = document.querySelector('#desk-nav');
        const wrap = document.querySelector('.lobby-wrap');
        const meta = document.querySelector('.resume-meta')?.innerText || '';
        return {
          navW: nav.offsetWidth,
          wrapW: wrap.offsetWidth,
          dupNext: /下一步\s+下一步/.test(meta),
          dupGoal: /目标\s+(?:方向|目标)[:：]/.test(meta),
        };
      });
      assert.ok(homeCheck.navW >= 220, '1920px 桌面必须显示左侧导航栏');
      assert.ok(homeCheck.wrapW >= 900, '1920px 书桌首页应舒展铺开：' + JSON.stringify(homeCheck));
      assert.equal(homeCheck.dupNext, false, '不能出现「下一步 下一步：」重复前缀');
      assert.equal(homeCheck.dupGoal, false, '不能出现「目标 方向：」重复前缀');
      await noOverflow('1920-home');
      await shot('desk1920Home', 1920, 1080);
      await page.click('#theme-btn');
      await shot('deskLightHome', 1920, 1080);
      await page.click('#theme-btn');

      // 2. Offline New Module Wizard (0 model calls)
      await page.click('[data-nav-action="new-module"]');
      await shows('#modal-title', '添加模块');
      await shows('#modal-body', '看一个可验证的目标');
      const placeholders = [];
      for (const id of ['study', 'reading', 'project']) {
        await page.click(`[data-recipe="${id}"]`);
        placeholders.push(await page.evaluate(() => [document.querySelector('#setup-name').placeholder, document.querySelector('#setup-goal').placeholder].join('|')));
      }
      assert.equal(new Set(placeholders).size, 3);
      await page.click('[data-recipe="private-life"]');
      assert.equal(await page.evaluate(() => document.querySelector('#setup-goal') === null), true);
      await page.click('#modal-body [data-recipe="reading"]');
      await page.click('.setup-goal-help summary');
      await shows('.setup-goal-help', '留下的证据');
      const shape = await page.evaluate(() => ({
        single: document.querySelector('#setup-name').getBoundingClientRect().height,
        multi: document.querySelector('#setup-goal').getBoundingClientRect().height,
      }));
      assert.ok(shape.single >= 32 && shape.single <= 42 && shape.multi >= 90, JSON.stringify(shape));
      await shot('deskSetup', 1920, 1080);
      await setView(960, 900, false); await noOverflow('960-setup');
      await setView(390, 844, true); await noOverflow('390-setup');
      await shot('deskSetupMobile', 390, 844);
      await setView(1920, 1080, false);
      await page.fill('#setup-name', '论文精读');
      await page.click('.setup-identity > summary');
      await page.fill('#setup-id', 'papers');
      await page.click('[data-modal-action="create-module"]');
      await shows('#desk-nav', '论文精读');
      assert.equal(modelCalls, 0, '离线创建模块不能调用任何模型');

      // 3. Offline Notes CRUD
      await page.click('#stage-tabs button[data-stage="notes"]');
      await shows('#studio-view', '我的笔记');
      await shows('.notes-list-status', '还没有笔记');
      await writeNote('离线速记：先画状态迁移再读源码');
      assert.ok(await page.evaluate(() => document.querySelector('.note-editor-host').getBoundingClientRect().height > 400), '整页笔记编辑器应占据工作区');
      await writeFile(join(workspace, 'modules/papers/notes.md'), '# 另一处保存的笔记\n');
      await page.keyboard.press('Control+s');
      await shows('.notes-feedback', '草稿仍在');
      assert.equal(await noteBody(), '离线速记：先画状态迁移再读源码');
      await page.keyboard.press('Control+s');
      await shows('#studio-view .note-index', '离线速记：先画状态迁移再读源码');
      await page.fill('.notes-search', '不存在的笔记');
      await shows('.notes-list-status', '没有匹配的笔记');
      await page.fill('.notes-search', '状态迁移');
      assert.equal(await page.evaluate(() => document.querySelectorAll('.note-index-item').length), 1);
      // Imported valid IDs must not alias the new-note buffer or JavaScript's prototype.
      await page.evaluate(async () => {
        for (const id of ['__proto__', 'new']) {
          const current = await fetch('/api/modules/papers/notes').then(r => r.json());
          const result = await fetch('/api/modules/papers/notes', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ expectedVersion: current.version, id, anchor: null, quote: '', judgment: '导入笔记 ' + id }) });
          if (!result.ok) throw Error('fixture note identifier rejected');
        }
      });
      await page.click('#stage-tabs [data-stage="discuss"]'); await page.click('#stage-tabs [data-stage="notes"]');
      await page.fill('.notes-search', '导入笔记');
      for (const id of ['__proto__', 'new']) {
        await page.click(`.note-index-item[data-note-id="${id}"]`);
        await writeNote('正常编辑导入笔记 ' + id);
        await page.click('[data-notes-action="add"]'); await shows('#toast', '笔记已保存');
        await page.waitForFunction(() => document.querySelector('.notes-feedback')?.textContent === '已保存');
        assert.equal(await page.evaluate(() => Object.hasOwn(Object.prototype, 'text')), false);
      }
      await page.evaluate(async () => {
        const current = await fetch('/api/modules/papers/notes').then(r => r.json());
        const patched = await fetch('/api/modules/papers/notes/new', { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expectedVersion: current.version, judgment: '短' }) });
        if (!patched.ok) throw Error('external note shortening failed: ' + await patched.text());
      });
      await page.click('#stage-tabs [data-stage="discuss"]'); await page.click('#stage-tabs [data-stage="notes"]');
      await page.waitForFunction(() => document.querySelector('[data-notes-editor] .ordo-codemirror')?.shadowRoot?.querySelector('.cm-content')?.textContent === '短');
      assert.equal(await page.evaluate(() => document.querySelector('.notes-feedback').textContent.includes('outside')), false, '外部缩短正文后，旧光标应限制在新正文范围内');

      // 4. Right Resizable Inspector: CodeMirror 6 Asset Editor + 409 STALE CM6 MergeView + Draft Preservation
      await page.click('#inspector-toggle');
      await page.click('#inspector-tabs button[data-itab="memory"]');
      await shows('#inspector-body', '留给下一次的判断');
      await page.click('#inspector-body [data-mem-layer="state"]');
      await shows('#inspector-body', 'L0 模块断点');
      await page.click('#inspector-body [data-mem-layer="memory"]');
      await shows('#inspector-body', 'L1 热核记忆');
      await page.waitForFunction(() => Boolean(document.querySelector('[data-mem-input="memory.md"] .ordo-codemirror')?.shadowRoot?.querySelector('.cm-content')), undefined, { timeout: 8000 });
      // Focus CM6 editor inside ShadowRoot & type real user draft
      await page.evaluate(() => {
        const cm = document.querySelector('[data-mem-input="memory.md"] .ordo-codemirror')?.shadowRoot?.querySelector('.cm-content');
        cm.focus();
      });
      await page.keyboard.type('我的未保存草稿内容（409不能丢）');
      await page.click('#inspector-body [data-mem-layer="global"]');
      await page.click('#inspector-body [data-mem-layer="memory"]');
      await page.waitForFunction(()=>document.querySelector('[data-mem-input="memory.md"] .ordo-codemirror')?.shadowRoot?.querySelector('.cm-content')?.textContent.includes('我的未保存草稿内容（409不能丢）'));
      // External disk edit to force 409 STALE
      await writeFile(join(workspace, 'modules/papers/memory.md'), '# 磁盘外部修改\n- 外部写入条目\n');
      await page.click('#inspector-body [data-mem-action="save-text"]');
      await shows('#inspector-body [data-stale-conflict="true"]', '409 STALE');
      await page.waitForFunction(() => Boolean(document.querySelector('[data-stale-conflict="true"] [data-cm-merge="memory.md"] .ordo-codemirror')?.shadowRoot?.querySelector('.cm-editor')), undefined, { timeout: 8000 });
      await page.waitForFunction(() => Boolean(document.querySelector('[data-mem-input="memory.md"] .ordo-codemirror')?.shadowRoot?.querySelector('.cm-content')), undefined, { timeout: 8000 });
      const cmStaleState = await page.evaluate(() => {
        const merge = document.querySelector('[data-stale-conflict="true"] [data-cm-merge="memory.md"] .ordo-codemirror')?.shadowRoot;
        const ed = document.querySelector('[data-mem-input="memory.md"] .ordo-codemirror')?.shadowRoot?.querySelector('.cm-content')?.textContent || '';
        return { hasMerge: Boolean(merge?.querySelector('.cm-editor')), draft: ed };
      });
      assert.equal(cmStaleState.hasMerge, true, '409 冲突必须挂载 CodeMirror 6 MergeViewer');
      assert.ok(cmStaleState.draft.includes('我的未保存草稿内容（409不能丢）'), '409 STALE 必须完整保留 CM6 未保存草稿：' + cmStaleState.draft);

      // Keyboard resize inspector resizer
      await page.focus('#inspector-resizer');
      await page.press('#inspector-resizer', 'End');
      const inspW = await page.evaluate(() => document.querySelector('#desk-inspector').offsetWidth);
      assert.ok(inspW >= 540, '键盘 End 应将右栏调至最大宽度 560px：' + inspW);

      // 5. Skill Studio CM6 Editor + CM6 MergeViewer Diff
      await page.click('#inspector-tabs button[data-itab="methods"]');
      await shows('#inspector-body', '新建方法');
      await page.fill('#inspector-body [data-method-input="new-skill"]', 'paper-check');
      await page.click('#inspector-body [data-method-action="create"]');
      await shows('#inspector-body [data-skill-editor="skills/paper-check.md"]', '编辑 skills/paper-check.md');
      await page.waitForFunction(() => Boolean(document.querySelector('[data-skill-input="skills/paper-check.md"] .ordo-codemirror')?.shadowRoot?.querySelector('.cm-content')), undefined, { timeout: 8000 });
      await page.evaluate(() => {
        document.querySelector('[data-skill-input="skills/paper-check.md"] .ordo-codemirror').shadowRoot.querySelector('.cm-content').focus();
      });
      await page.keyboard.type('补充第一性原理检查');
      await page.click('#inspector-body [data-method-action="toggle-diff"]');
      await page.waitForFunction(() => Boolean(document.querySelector('[data-cm-merge="skills/paper-check.md"] .ordo-codemirror')?.shadowRoot?.querySelector('.cm-editor')), undefined, { timeout: 8000 });
      const hasSkillMerge = await page.evaluate(() => Boolean(document.querySelector('[data-cm-merge="skills/paper-check.md"] .ordo-codemirror')?.shadowRoot?.querySelector('.cm-editor')));
      assert.equal(hasSkillMerge, true, '方法编辑差异对照应渲染 CodeMirror 6 MergeViewer');

      // 6. Module Settings: Cross-Engine Switch Preview
      await page.click('#module-settings-btn');
      await shows('#modal-title', '模块设置');
      await shows('#modal-body', '推理引擎');
      await page.click('[data-settings-action="preview-engine"]');
      await shows('#modal-body .caps-table', '流式回复');
      await page.click('#modal-close');

      // 7. Enter live os module -> Click in-answer citation -> Auto-open Right Inspector "对照" with CM6 target line highlight!
      await page.click('#desk-nav [data-nav-module="os"]');
      await shows('#inspector-body', 'active-gate');
      await shows('.module-overview', '对比 swtch() 与 trapret');
      await shows('.module-next-action', '对比 swtch() 与 trapret');
      assert.deepEqual(await page.evaluate(() => ({
        title: getComputedStyle(document.querySelector('.module-overview-head h1')).fontSize,
        action: getComputedStyle(document.querySelector('.module-next-action')).fontSize,
      })), { title: '24px', action: '15px' });
      assert.equal(await page.evaluate(() => document.querySelector('.module-context').open), false);
      await shows('.module-gap-list', '调度锁交接');
      await shows('.module-holdings', 'xv6');
      await shot('deskOverview', 1920, 1080);
      await page.click('#inspector-tabs button[data-itab="route"]');
      await shows('#inspector-body .route-branches', '进程状态迁移');
      assert.equal(modelCalls, 0, '未进入讨论，路线也必须即时画图，不调用模型');
      await page.click('[data-browse-action="enter-discuss"]');
      await shows('#content', '为什么 child->lock 不能由 fork 直接释放');
      await page.click('#inspector-close');
      assert.equal(await page.evaluate(() => document.querySelector('#desk-inspector').hidden), true);

      // Click source citation in assistant reply -> resolves via /resolve-ref -> opens CM6 Viewer in Right Inspector & highlights line 73
      await page.click('button.tok-gutter[data-source-ref="xv6:kernel/proc.c:73"]');
      await page.waitForFunction(() => {
        const sr = document.querySelector('#desk-inspector [data-pinned-viewer="cm6"] .ordo-codemirror')?.shadowRoot;
        const hl = sr?.querySelector('.ordo-targetLine');
        return Boolean(hl && hl.textContent.includes('ORDO_TARGET_LINE_73'));
      }, undefined, { timeout: 8000 });
      assert.equal(await page.evaluate(() => document.querySelector('#inspector-tabs button[data-itab="source"]')?.getAttribute('aria-pressed')), 'true');
      await noOverflow('1920-cm6-ref');
      await shot('desk1920Cm6Ref', 1920, 1080);

      // Jump from Inspector "对照" -> Main Reader CM6 Viewer with line 73 highlighted
      await page.click('#inspector-body [data-pin-action="jump-reader"]');
      await page.waitForFunction(() => {
        const sr = document.querySelector('#studio-view [data-reader-viewer="cm6"] .ordo-codemirror')?.shadowRoot;
        const hl = sr?.querySelector('.ordo-targetLine');
        return Boolean(hl && hl.textContent.includes('ORDO_TARGET_LINE_73'));
      }, undefined, { timeout: 8000 });
      const readerTab = '#stage-tabs button[data-stage="read"]';
      assert.match(await page.evaluate(() => document.querySelector('.reader-resource-select').selectedOptions[0].textContent), /xv6/u);
      await page.press('.reader-manage summary', 'Enter');
      await page.click('.reader-manage .is-danger');
      await shows('.local-confirm', '保留原文件与已有笔记');
      await page.press('.local-confirm button:first-child', 'Escape');
      assert.equal(await page.evaluate(() => document.querySelector('.reader-resource-select').selectedOptions[0].textContent), 'xv6');
      await page.waitForFunction(() => Boolean(document.querySelector('.cm-viewer-host .ordo-codemirror')?.shadowRoot?.querySelector('.ordo-targetLine')), undefined, { timeout: 8000 });
      const callsBeforeCompare = modelCalls;
      await page.click('#studio-view [data-reader-action="pin-source"]');
      await page.waitForFunction(() => document.querySelector('#stage-tabs [data-stage="discuss"]').getAttribute('aria-pressed') === 'true');
      assert.equal(modelCalls, callsBeforeCompare, '边读边聊只关联资料，不自动提问');
      await page.click('#inspector-body [data-pin-action="jump-reader"]');
      await page.waitForFunction(() => Boolean(document.querySelector('#studio-view .cm-viewer-host .ordo-codemirror')?.shadowRoot?.querySelector('.ordo-targetLine')));
      await noOverflow('1920-reader');
      await shot('deskReader', 1920, 1080);
      await page.click('#studio-view [data-reader-action="save-note"]');
      await shows('#toast', '已摘录');
      const noteDraft = '## 先持锁再发布 RUNNABLE\n\n状态表示“现在是什么”，锁负责限制“谁可以在何时改变它”。二者不能互相替代。\n\n### 我的判断\n\n先找到共享对象和不变量，再沿创建、交接和回收追踪。不能只在调用链上标出几把锁。\n\n- [ ] 对照 sleep / wakeup 的交接边界\n- [ ] 用反例检查是否存在丢失唤醒\n\n```c\nchild->state = RUNNABLE;\n```';
      await writeNote(noteDraft);
      await page.evaluate(() => document.querySelector('[data-notes-editor] .ordo-codemirror').dataset.keepUndo = 'yes');
      await page.click('#theme-btn');
      assert.equal(await page.evaluate(() => document.querySelector('[data-notes-editor] .ordo-codemirror').dataset.keepUndo), 'yes', '主题不重建笔记编辑器');
      await page.click('#theme-btn');
      await page.click('#stage-tabs [data-stage="discuss"]');
      await page.click('#stage-tabs [data-stage="notes"]');
      await page.waitForFunction(() => document.querySelector('[data-notes-editor] .ordo-codemirror')?.shadowRoot?.querySelector('.cm-content')?.textContent.includes('先持锁再发布 RUNNABLE'));
      await page.evaluate(() => document.querySelector('[data-notes-editor] .ordo-codemirror').dataset.saveKeepsEditor = 'yes');
      await page.click('[data-notes-action="add"]'); await shows('#toast', '笔记已保存');
      assert.equal(await page.evaluate(() => document.querySelector('[data-notes-editor] .ordo-codemirror').dataset.saveKeepsEditor), 'yes', '保存不重建编辑器或清空撤销栈');
      await page.click('.note-editor-tabs button:has-text("预览")');
      await shows('.note-document-preview h2', '先持锁');
      await page.click('.note-editor-tabs button:has-text("编辑")');
      await writeNote(noteDraft + '\n\n保留本机草稿。');
      await page.evaluate(async () => {
        const id = document.querySelector('.note-document').dataset.noteId;
        const before = await fetch('/api/modules/os/notes').then(r => r.json());
        const result = await fetch('/api/modules/os/notes/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expectedVersion: before.version, judgment: '另一处修改的判断。' }) });
        if (!result.ok) throw Error('fixture edit failed');
      });
      await page.click('[data-notes-action="add"]'); await shows('.note-conflict', '草稿仍在');
      assert.ok((await noteBody()).includes('保留本机草稿。'));
      await page.waitForSelector('.note-conflict .ordo-codemirror');
      await page.click('[data-notes-action="add"]'); await shows('#toast', '笔记已保存');
      await page.click('#stage-tabs button[data-stage="overview"]');
      await shows('.module-holdings', '先持锁再发布 RUNNABLE');
      await page.click('.module-holding-link:has-text("先持锁再发布 RUNNABLE")');
      await page.waitForFunction(() => Boolean(document.querySelector('[data-notes-editor] .ordo-codemirror')?.shadowRoot?.activeElement), undefined, { timeout: 8000 });
      await page.click('.note-source summary');
      await shows('.note-source', 'ORDO_TARGET_LINE_73');
      await shot('deskNotes', 1920, 1080);
      await page.click('#theme-btn');
      await page.waitForFunction(() => document.getAnimations().filter(a => a.effect?.target?.closest?.('.notes-workspace')).every(a => a.playState !== 'running'));
      await shot('deskLightNotes', 1920, 1080); await page.click('#theme-btn');
      await setView(960, 900, false);
      await noOverflow('960-notes');
      await setView(390, 844, true);
      await noOverflow('390-notes');
      await shot('deskMobileNotes', 390, 844);
      await setView(1920, 1080, false);
      await page.click('[data-note-action="jump"]');
      await page.waitForFunction(() => Boolean(document.querySelector('.cm-viewer-host .ordo-codemirror')?.shadowRoot?.querySelector('.ordo-targetLine')), undefined, { timeout: 8000 });
      assert.equal(await page.evaluate(sel => document.querySelector(sel).getAttribute('aria-pressed'), readerTab), 'true');
      // Both source panes paginate independently, and leaving reading retains the file/page.
      await page.fill('#studio-view [aria-label="跳到行"]','480');
      await page.press('#studio-view [aria-label="跳到行"]','Enter');
      await page.waitForFunction(()=>document.querySelector('#studio-view .cm-viewer-host .ordo-codemirror')?.shadowRoot?.querySelector('.ordo-targetLine')?.textContent.includes('line 480'));
      await page.click('#stage-tabs [data-stage="discuss"]');
      await page.click('#stage-tabs [data-stage="read"]');
      await page.waitForFunction(()=>document.querySelector('#studio-view .cm-viewer-host .ordo-codemirror')?.shadowRoot?.querySelector('.ordo-targetLine')?.textContent.includes('line 480'));
      await page.click('#inspector-toggle');
      await page.fill('#inspector-body [aria-label="跳到行"]','300');
      await page.press('#inspector-body [aria-label="跳到行"]','Enter');
      await page.waitForFunction(()=>document.querySelector('#inspector-body [data-pinned-viewer] .ordo-codemirror')?.shadowRoot?.querySelector('.ordo-targetLine')?.textContent.includes('line 300'));
      await page.click('[data-entry="kernel/guide.md"]');
      await shows('.reader-markdown','状态与所有权');
      assert.equal(await page.evaluate(()=>Boolean(document.querySelector('.reader-markdown h1'))),true);
      await noOverflow('1920-markdown'); await shot('deskMarkdown',1920,1080);
      await page.click('#studio-view [data-reader-mode="source"]');
      await page.waitForSelector('#studio-view [data-reader-viewer] .ordo-codemirror');
      await page.click('[data-entry="kernel/reference.pdf"]');
      await page.waitForSelector('.reader-pdf-frame [data-pdf-page-number="1"][data-rendered] .textLayer span');
      assert.equal(await page.evaluate(() => document.querySelector('.reader-pdf-tray').hidden), true, '未选区时不占阅读空间');
      const wheelPoint = await page.evaluate(() => { const r = document.querySelector('.reader-pdf-frame .pdf-page-viewport').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + Math.min(200, r.height / 2) }; });
      await page.mouse.move(wheelPoint.x, wheelPoint.y); await page.mouse.wheel(0, 2400);
      await page.waitForFunction(() => document.querySelector('.reader-pdf-page')?.value === '2');
      await page.mouse.wheel(0, -2400);
      await page.waitForFunction(() => document.querySelector('.reader-pdf-page')?.value === '1');
      await page.fill('.reader-pdf-page', '2');
      await page.press('.reader-pdf-page', 'Enter');
      const pdf = '.reader-pdf-frame';
      await page.waitForFunction(()=>document.querySelector('.reader-pdf-frame[data-pdf-page]')?.dataset.pdfPage==='2');
      await page.waitForSelector('.reader-pdf-frame [data-pdf-page-number="2"][data-rendered] .textLayer span');
      await page.evaluate(()=>{
        const span=document.querySelector('.reader-pdf-frame [data-pdf-page-number="2"] .textLayer span'),range=document.createRange();range.selectNodeContents(span);
        const selected=window.getSelection();selected.removeAllRanges();selected.addRange(range);span.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
      });
      assert.equal(await page.evaluate(()=>document.querySelector('.reader-pdf-tray [aria-label="摘录原文"]').value),'PDF page 2 original text');
      await page.evaluate(() => {
        const first = document.querySelector('#studio-view [data-pdf-page-number="1"] .textLayer span');
        const last = document.querySelector('#studio-view [data-pdf-page-number="2"] .textLayer span');
        const range = document.createRange(); range.setStart(first.firstChild, 0); range.setEnd(last.firstChild, last.textContent.length);
        const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); last.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      });
      await shows('#studio-view .reader-pdf-status', '跨页选区');
      assert.equal(await page.evaluate(() => document.querySelector('#studio-view [data-reader-action="ask-excerpt"]').disabled), true);
      await page.evaluate(() => {
        const span = document.querySelector('#studio-view [data-pdf-page-number="2"] .textLayer span'), range = document.createRange(); range.selectNodeContents(span);
        const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); span.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      });
      const callsBeforeExcerpt = modelCalls;
      await page.click('#studio-view [data-reader-action="ask-excerpt"]');
      await shows('#excerpt-bar', 'PDF page 2 original text');
      assert.equal(await page.evaluate(() => document.querySelector('#inspector-tabs [data-itab="source"]').getAttribute('aria-pressed')), 'true');
      assert.equal(modelCalls, callsBeforeExcerpt, '选择摘录只进入草稿，不能自动发送或计费');
      await page.click('#excerpt-source');
      await page.click('#stage-tabs [data-stage="read"]');
      await page.waitForFunction(() => document.querySelector('#studio-view .reader-pdf-page')?.value === '2');
      await page.click('#stage-tabs [data-stage="discuss"]');
      await writeFile(join(extRoot,'kernel/reference.pdf'),twoPagePdf()+'% revised outside ORDO\n');
      await page.click('#stage-tabs [data-stage="read"]');
      await shows('.reader-pdf-status','原文件已变化');
      assert.equal(await page.evaluate(()=>document.querySelector('.reader-pdf-tray .btn-ghost').disabled),true);
      await page.waitForSelector('.reader-pdf-frame [data-pdf-page-number="2"][data-rendered] .textLayer span');
      await page.evaluate(()=>{
        const span=document.querySelector('.reader-pdf-frame [data-pdf-page-number="2"] .textLayer span'),range=document.createRange();range.selectNodeContents(span);
        const selected=window.getSelection();selected.removeAllRanges();selected.addRange(range);span.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
      });
      await page.waitForFunction(()=>!document.querySelector('.reader-pdf-tray .btn-ghost').disabled);
      await shot('deskPdf',1920,1080);
      await page.click('.reader-pdf-tray .btn-ghost');
      await shows('#toast', '已摘录');
      await shows('.note-source', 'reference.pdf · 第 2 页');
      await page.click('.note-source summary');
      await shows('.note-source', 'PDF page 2 original text');
      const pdfNote = await page.evaluate(() => document.querySelector('.note-document').dataset.noteId);
      await page.click(`[data-note-id="${pdfNote}"] [data-note-action="jump"]`);
      await page.waitForFunction(()=>document.querySelector('.reader-pdf-frame[data-pdf-page]')?.dataset.pdfPage==='2',undefined,{timeout:8000});

      // Switch back to discuss + check Route tab & Goal CM6 inline editor
      await page.click('#stage-tabs button[data-stage="discuss"]');
      await page.click('#inspector-toggle');
      await page.click('#inspector-tabs button[data-itab="route"]');
      await shows('#inspector-body', '调度与锁');
      await noOverflow('1920-three-col');
      await shot('desk1920ThreeCol', 1920, 1080);
      await page.click('#inspector-body [data-route-action="toggle-goal-edit"]');
      await page.waitForFunction(() => Boolean(document.querySelector('[data-goal-editor="cm6"] .ordo-codemirror')?.shadowRoot?.querySelector('.cm-content')), undefined, { timeout: 8000 });

      // Explicit planning uses one normal Agent turn; preview is local and only Save changes goal.md.
      const beforeGoal = await readFile(join(osDir, 'goal.md'), 'utf8');
      await page.click('[data-route-action="plan-goal"]');
      await page.waitForSelector('[data-goal-planning="requirements"]');
      await page.fill('[data-goal-planning="requirements"]', '用我自己画的状态图解释调度，并核对一次上下文切换。');
      await page.click('[data-goal-planning="generate"]');
      await page.waitForSelector('.goal-planning', { state: 'hidden' });
      await page.waitForSelector('#content .code-goal-preview');
      assert.equal(await page.evaluate(() => document.querySelector('h2.is-long-question .question-text').getBoundingClientRect().height < 120), true);
      await page.click('.question-expand');
      assert.equal(await page.evaluate(() => document.querySelector('.question-expand').getAttribute('aria-expanded')), 'true');
      await page.click('.question-expand');
      assert.equal(await readFile(join(osDir, 'goal.md'), 'utf8'), beforeGoal, '模型不能自动保存目标');
      await page.click('#content .code-goal-preview');
      await shows('#inspector-body .goal-preview', '建立状态模型');
      assert.equal(await readFile(join(osDir, 'goal.md'), 'utf8'), beforeGoal, '图预览不能自动保存');
      await noOverflow('1920-goal-preview');
      await shot('deskGoalPreview', 1920, 1080);
      await writeFile(join(osDir, 'goal.md'), '# 外部更新\n## Phase 1：保留外部版本\n- 不可盲覆\n');
      await page.click('[data-route-action="save-goal"]');
      await shows('.goal-conflict', '目标已在别处修改');
      await page.waitForFunction(() => Boolean(document.querySelector('.goal-conflict .ordo-codemirror')?.shadowRoot?.querySelector('.cm-content')), undefined, { timeout: 8000 });
      assert.match(await readFile(join(osDir, 'goal.md'), 'utf8'), /保留外部版本/u);
      await page.click('[data-route-action="retry-goal"]');
      await shows('#toast', '目标与路线已更新');
      await shows('#inspector-body .route-branches', '自己画进程状态图');
      assert.equal(await readFile(join(osDir, 'goal.md'), 'utf8'), plannedGoal);

      // 8. My Persona Studio ("我的画像") & Weekly Review ("本周回顾")
      await page.click('#desk-nav [data-nav-global="persona"]');
      await shows('#studio-view', '我的画像');
      await page.click('[data-persona-action="add"]');
      const personaHints = [];
      for (const kind of ['cognition', 'focus', 'role']) {
        await page.evaluate(kind => {
          const sel = document.querySelector('[aria-label="画像类型"]'); sel.value = kind; sel.dispatchEvent(new Event('change'));
        }, kind);
        personaHints.push(await page.evaluate(() => document.querySelector('[aria-label="画像内容"]').placeholder));
      }
      assert.equal(new Set(personaHints).size, 3);
      await page.fill('#studio-view textarea', '先画所有权边界再讲细节');
      await page.evaluate(() => { const sel = document.querySelector('[aria-label="画像类型"]'); sel.value = 'cognition'; sel.dispatchEvent(new Event('change')); });
      assert.equal(await page.evaluate(() => document.querySelector('[aria-label="画像内容"]').value), '先画所有权边界再讲细节');
      await noOverflow('1920-persona');
      await shot('deskPersona', 1920, 1080);
      await setView(390, 844, true); await noOverflow('390-persona');
      await setView(1920, 1080, false);
      await page.click('[data-persona-action="save"]');
      await shows('#toast', '个人画像已保存');
      await page.waitForFunction(() => document.querySelector('#studio-view textarea')?.value === '先画所有权边界再讲细节', undefined, { timeout: 8000 });

      // Evidence-backed multi-module fixtures: only recorded sources may become review connections.
      const own=createJournal(osDir),ownText='陌生机制先核对对象、输入输出和状态，再沿当前路径找证据。局部事实不要重讲全景。';
      const ownId=await own.begin({text:ownText});await own.finish(ownId,{text:'先定位对象，再验证当前路径；局部追问直接回答。'});
      const ownTurn=(await readJournal(osDir)).turns.find(t=>t.id===ownId);
      const baseBook=await readEvolution(osDir),originalMemory=await readFile(join(osDir,'memory.md'),'utf8');
      const ref={turn:ownId,role:'user',quote:ownText};
      const local=consolidateMemory({reason:'明确反馈界定地图与局部分支的适用范围。',axioms:[{
        when:'进入陌生机制还未定位对象时',structure:'核对对象、输入输出和状态，再沿当前路径找证据。',whenNot:'局部事实不要重讲全景。',evidence:[ref],
      }],guardrails:[],counterfactual:{positive:{turn:ownId,quote:'陌生机制先核对对象、输入输出和状态',action:'先核对对象关系'},
        negative:{turn:ownId,quote:'局部事实不要重讲全景。',vetoed:'对局部追问重讲全景'}}},originalMemory,[ownTurn],baseBook);
      await writeFile(join(osDir,'memory.md'),local.after);
      const opsDir=join(workspace,'modules/ops'),peer='定位陌生链路时先核对对象、输入输出与状态，再沿一条路径找证据。';
      await writeFile(join(opsDir,'memory.md'),'- '+peer+'\n');
      const opsLog=createJournal(opsDir);await opsLog.finish(await opsLog.begin({text:'DNS 问题先确认请求走到了哪一跳，再看当前返回。'}),{text:'先核对客户端、递归解析器与上游之间的输入输出。'});
      const pending=await buildGlobalPromotion({workspace,directory:osDir,draft:{kind:'cognition',when:'面对陌生系统尚未定位问题时',
        structure:'先核对对象和输入输出，再沿一条路径验证因果。',whenNot:'局部事实追问不重新展开全景。',reason:'两模块都使用对象与边界定位。',peerModule:'ops',peerQuote:peer,evidence:[ref]},
        turns:[ownTurn],book:baseBook,globalBefore:null});
      await writeFile(join(osDir,'sessions/evolution.json'),JSON.stringify({...baseBook,history:[...baseBook.history,local],pending}));
      await decideEvolution({workspace,directory:osDir,id:pending.id,decision:'y'});
      await page.click('#desk-nav [data-nav-global="weekly"]');
      await shows('#studio-view', '本周回顾');
      await page.waitForSelector('.weekly-modules select', { state: 'visible' });
      await page.waitForSelector('.week-session');
      assert.equal(await page.evaluate(()=>document.querySelectorAll('.week-lane').length),2);
      await shows('.week-patterns','已发布全局');
      await page.click('.week-connection >> nth=1');
      await page.waitForFunction(()=>document.querySelectorAll('.week-lane.is-linked').length===2);
      await page.selectOption('.week-zoom','day');
      assert.ok(await page.evaluate(()=>document.querySelector('.week-canvas').scrollWidth>=4200));
      await page.click('.week-lane[data-week-module="os"] .week-session >> nth=0');
      await shows('.week-conversation','child->lock');
      await page.waitForFunction(()=>Boolean(document.querySelector('.week-answer .code-wrap')));
      await noOverflow('1920-week-timeline');await shot('deskTimeline',1920,1080);
      await setView(960,900,false);await noOverflow('960-week-timeline');
      await setView(390,844,true);await noOverflow('390-week-timeline');
      await page.evaluate(()=>document.querySelector('.week-atlas').scrollIntoView({block:'start'}));await shot('deskTimelineMobile',390,844);
      await setView(1920,1080,false);
      await page.evaluate(() => {
        const sel = document.querySelector('.weekly-modules select');
        sel.value = 'papers'; sel.dispatchEvent(new Event('change'));
      });
      await shows('#studio-view .weekly-grid', '离线速记');
      await page.click('#studio-view .weekly-item[data-weekly-kind="note"]:has-text("离线速记")');
      await shows('#studio-view [data-weekly-source="open"]', '离线速记：先画状态迁移再读源码');
      await page.press('[data-weekly-source="open"] button', 'Enter');
      await page.click('.weekly-editor > summary');
      await page.fill('.weekly-note-input', '判断：先辨明锁的所有权。下一步：画出一条脱锁反例。');
      await page.click('.weekly-note-form button[type="submit"]');
      await shows('.weekly-editor', '已保存到模块笔记');
      await noOverflow('1920-weekly');
      await shot('desk1920Weekly', 1920, 1080);
      await page.click('[data-nav-global="home"]');
      await page.click('#desk-nav [data-nav-global="weekly"]');
      await page.waitForSelector('.weekly-modules select', { state: 'visible' });
      await page.evaluate(() => {
        const sel = document.querySelector('.weekly-modules select');
        sel.value = 'papers'; sel.dispatchEvent(new Event('change'));
      });
      await shows('.weekly-editor > summary', '已保存');
      assert.match(await page.evaluate(() => document.querySelector('.weekly-note-input').value), /脱锁反例/u);

      // 9. Split-screen 960x900 & Mobile 390x844 zero-overflow check
      await page.click('#desk-nav [data-nav-module="os"]');
      await page.click('#stage-tabs button[data-stage="discuss"]');
      await shows('#content', '为什么 child->lock 不能由 fork 直接释放');
      await setView(960, 900, false);
      await noOverflow('960-split');
      await shot('desk960Split', 960, 900);

      await setView(390, 844, true);
      await noOverflow('390-mobile');
      await shot('desk390Mobile', 390, 844);

      // 10. EXAM Amber Fortress teardown on desktop 1920x1080 + Zero CSP/runtime errors check
      await setView(1920, 1080, false);
      await page.click('#inspector-toggle');
      assert.equal(await page.evaluate(() => document.querySelector('#desk-inspector').hidden), false);
      await p.submit('/exam 1m 调度锁交接');
      await shows('#exam-strip', '调度锁交接');
      const examHidden = await page.evaluate(() => ({
        nav: document.querySelector('#desk-nav').hidden,
        insp: document.querySelector('#desk-inspector').hidden,
        modBar: document.querySelector('#module-bar').hidden,
        studio: document.querySelector('#studio-view').hidden,
      }));
      assert.deepEqual(examHidden, { nav: true, insp: true, modBar: true, studio: true }, 'EXAM 闭卷态必须收起左右两栏和资料区');
      await p.submit('/exam abort');
      await page.waitForFunction(() => document.querySelector('#exam-strip').hidden, undefined, { timeout: 8000 });
      const cspErrors = await page.evaluate(() => window.__cspErrors || []);
      assert.deepEqual(cspErrors, [], 'CodeMirror 6 与全流程不得触发任何 CSP 或运行时错误');
      assert.equal(modelCalls, 2, '仅显式规划目标和闭卷开题各调用一次；绘图/预览/保存均为本地操作');
    } catch(error) {
      console.error('Desk acceptance state:',await page.evaluate(()=>({
        width:innerWidth,stage:document.querySelector('#stage-tabs [aria-pressed="true"]')?.textContent,
        pdf:document.querySelector('.pdf-stage')?.innerText,csp:window.__cspErrors,
        noteId:document.querySelector('.note-document')?.dataset.noteId,
        note:document.querySelector('[data-notes-editor] .ordo-codemirror')?.shadowRoot?.querySelector('.cm-content')?.textContent,
      })).catch(()=>null));throw error;
    } finally {
      await web.close();
      await p.shutdown();
      await rm(extRoot, { recursive: true, force: true, maxRetries: 5 });
    }
  }, 'ordo-desk-v1-');
}

if ((process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) || process.env.ORDO_RUN_V1_ACCEPT === '1') {
  if (!globalThis.taskSpace) {
    const code = `process.env.ORDO_RUN_V1_ACCEPT='1';process.env.ORDO_V1_SHOTS_DIR=${JSON.stringify(process.env.ORDO_V1_SHOTS_DIR || '')};await import('${import.meta.url}')`;
    const r = spawnSync('ego-browser', ['nodejs', '-e', code], { stdio: 'inherit', windowsHide: true });
    if (r.error) throw r.error;
    process.exitCode = r.status ?? 1;
  } else {
    const task = await taskSpace('ORDO V1 Desk acceptance'), page = task.page('p1'), dir = process.env.ORDO_V1_SHOTS_DIR || '';
    const shots = dir ? {
      desk1920Home: join(dir, 'v1-1920-home.png'),
      deskLightHome: join(dir, 'v1-1920-home-light.png'),
      deskSettings: join(dir, 'v1-1920-settings.png'),
      deskSetup: join(dir, 'v1-1920-setup.png'),
      deskSetupMobile: join(dir, 'v1-390-setup.png'),
      deskNavCollapsed: join(dir, 'v1-1920-nav-collapsed.png'),
      deskOverview: join(dir, 'v1-1920-overview.png'),
      deskPersona: join(dir, 'v1-1920-persona.png'),
      deskGoalPreview: join(dir, 'v1-1920-goal-preview.png'),
      desk1920Cm6Ref: join(dir, 'v1-1920-cm6-ref.png'),
      deskReader: join(dir, 'v1-1920-reader.png'),
      deskMarkdown: join(dir,'v1-1920-markdown.png'),
      deskPdf: join(dir,'v1-1920-pdf.png'),
      deskTimeline: join(dir,'v1-1920-timeline.png'),
      deskTimelineMobile: join(dir,'v1-390-timeline.png'),
      deskNotes: join(dir, 'v1-1920-notes.png'),
      deskLightNotes: join(dir, 'v1-1920-notes-light.png'),
      deskMobileNotes: join(dir, 'v1-390-notes.png'),
      desk1920ThreeCol: join(dir, 'v1-1920-three-col.png'),
      desk1920Weekly: join(dir, 'v1-1920-weekly.png'),
      desk960Split: join(dir, 'v1-960-split.png'),
      desk390Mobile: join(dir, 'v1-390-mobile.png'),
    } : {};
    if (dir) await mkdir(dir, { recursive: true });
    try { await verifyDeskV1Web(page, { shots }); } finally { await task.finish({ keep: [] }); }
    console.log('ORDO V1 桌面三栏研究书桌、CodeMirror 6 离线阅读/编辑/差异对照、点击引用原地跳行高亮、零 CSP 报错、多视口与 EXAM 琥珀堡垒均通过。');
  }
}
