import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJournal } from '../src/core/session-log.js';
import { createPresenter } from '../src/tui/presenter.js';
import { openWeb } from '../src/web/http.js';
import { withWorkspace } from './workspace-fixture.js';
import { verifyLearningTargetExam } from './accept-exam-target.js';

export { verifyLearningTargetExam };

export async function verifyDirectoryLayout(page) {
  // V1.0.0 Desktop-First Three-Column Research Desk: wide fluid desk + Left Rail on desktop, split-screen on medium, single-column on mobile.
  for (const [width,height] of [[2560,1440],[1440,900],[960,900],[680,860],[390,844]]) {
    const metrics={width,height,mobile:width===390,deviceScaleFactor:1};
    await page.cdp('Emulation.setDeviceMetricsOverride',metrics);
    const scale=width/await page.evaluate(()=>innerWidth);
    if (Math.abs(scale-1)>.01) await page.cdp('Emulation.setDeviceMetricsOverride',
      {...metrics,width:Math.round(width*scale),height:Math.round(height*scale)});
    const layout=await page.evaluate(()=>{
      const wrap=document.querySelector('.lobby-wrap'), card=document.querySelector('.module-group[open] .module-card');
      const nav=document.querySelector('#desk-nav');
      const status=card.querySelector('.module-status');
      return {
        navWidth: nav && getComputedStyle(nav).display !== 'none' ? nav.offsetWidth : 0,
        wrapWidth: wrap?.offsetWidth || 0,
        cardWidth: card.offsetWidth,
        screen: innerWidth,
        size: parseFloat(getComputedStyle(status).fontSize),
        overflow: document.documentElement.scrollWidth > innerWidth,
        label: document.querySelector('.lobby-section-label')?.textContent || '',
      };
    });
    assert.ok(layout.label.includes('模块速查'));
    assert.ok(Math.abs(layout.screen-width)<=2);
    assert.equal(layout.overflow, false, '书桌首页不能出现横向溢出：'+JSON.stringify(layout));
    if (width >= 1280) {
      assert.ok(layout.navWidth >= 200, '宽屏桌面应展示左侧导航栏：'+JSON.stringify(layout));
      assert.ok(layout.wrapWidth >= 760 && layout.wrapWidth <= 1512, '宽屏总览应展开而不过分拉长：'+JSON.stringify(layout));
    } else if (width >= 840) {
      assert.ok(layout.navWidth >= 48, '分屏桌面保留紧凑左侧栏：'+JSON.stringify(layout));
    } else {
      assert.equal(layout.navWidth, 0, '窄屏/手机隐藏桌面左侧栏：'+JSON.stringify(layout));
      if (width < 600) assert.ok(layout.cardWidth >= width * 0.78, '手机单列铺满容器：'+JSON.stringify(layout));
      else assert.ok(layout.wrapWidth >= width * 0.85, '窄窗铺满容器：'+JSON.stringify(layout));
    }
    assert.ok(layout.size>=13, '状态摘要字号可读：'+JSON.stringify(layout));
  }
}

export function verifyWorkbench(page, {preview,inputPreview,splitFocusShot,mobileFocusShot,splitRouteShot}={}) {
  return withWorkspace(async workspace=>{
    const dir=join(workspace,'modules/os'), journal=createJournal(dir);
    await writeFile(join(dir,'state.md'),'STATUS: 阅读进程创建\n下一步：接下来联系实际调度解释父、子进程。\n');
    await writeFile(join(dir,'skills/active-gate.md'),'闭卷不展示源码。');
    await writeFile(join(dir,'goal.md'),['# 内核学习路线','**最终目标：** 独立说明一个进程的运行与退出。','## Phase 1：Objects','### 进程对象','**阶段目标：**','分清不同执行实体。','**主要学习任务：**','1. 进程身份','2. 文件表','3. 内存归属','4. 状态迁移','**高层验收标准：**','- 闭卷解释调度交接。','## Phase 2：Flow','### 生命周期','**阶段目标：**','读通生命周期。','**主要学习任务：**','1. 创建路径','2. 唤醒与退出'].join('\n'));
    const question='fork 返回前，谁负责让子进程变得可运行？';
    const id=await journal.begin({text:question,index:{context:['state.md · 模块断点'],skills:['skills/trace.md','skills/active-gate.md'],resources:['xv6']}});
    await journal.finish(id,{skills:[{id:'trace',version:'example-revision',path:'skills/trace.md'}],text:[
      '先分开两件事：复制执行现场，以及把独立的执行实体交给调度器。',
      '',
      '**先读交接处**。在这份教学内核片段里，分配完成不等于已经可运行。对照 `kernel/proc.c:73`，看锁保护的是谁的状态。',
      '', '```c kernel/proc.c','72  acquire(&child->lock);','73  child->state = RUNNABLE;','74  release(&child->lock);','```',
      '', '下面只是示意，没有对应的文件行号。','```c','12  return value;','```',
    ].join('\n')});
    await journal.finish(await journal.begin({text:'那父进程如何继续？'}),{text:'它沿自己的返回路径继续，不等待子进程先运行。'});
    await writeFile(join(dir,'sessions/evolution.json'),JSON.stringify({cursor:0,pending:null,recent:[],history:[
      {file:'skills/trace.md',remove:'从函数列表开始',insert:'从状态归属开始',reason:'先分清哪个执行实体改变了状态。',auto:true,
        decision:'accepted',acceptedAt:'2026-01-08',evidence:[{turn:id,role:'user',quote:'请先讲交接，不要列函数表。'}],expected:'先说明状态交接。'}
    ]}));
    let sends=0;
    const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async({context})=>({
      refreshContext(){},close(){},async send(q,delta,settings){
        sends++;settings?.onInput?.({kind:'context',provider:'codex',state:'initial',text:context,tools:['ordo_load_skill']});
        settings?.onInput?.({kind:'message',label:'用户输入',text:q});
        settings?.onInput?.({kind:'tool',label:'ordo_load_skill',text:'合成方法原文：先对照状态'});
        delta?.('这轮答复已结束。');return '这轮答复已结束。';
      },
    })});
    const web=await openWeb(p,{workspace,port:0,deviceTrust:async()=>null});
    const click=async s=>{
      await page.waitForSelector(s,{state:'visible'});
      const available=await page.evaluate(selector=>{
        const b=document.querySelector(selector);b.scrollIntoView({block:'nearest'});const r=b.getBoundingClientRect();
        return !b.disabled && b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
      },s);
      assert.equal(available,true,'控件无法点按：'+s);await page.press(s,'Enter');
    };
    const text=async(sel,needle)=>{
      try {await page.waitForFunction(([s,n])=>document.querySelector(s)?.innerText.includes(n),[sel,needle]);}
      catch(error){throw Error('没有显示 '+sel+' → '+needle,{cause:error});}
    };
    try {
      const m680 = { width: 680, height: 860, mobile: false, deviceScaleFactor: 1 };
      await page.cdp('Emulation.setDeviceMetricsOverride', m680);
      const sc = 680 / await page.evaluate(() => innerWidth);
      if (Math.abs(sc - 1) > .01) await page.cdp('Emulation.setDeviceMetricsOverride', { ...m680, width: Math.round(680 * sc), height: Math.round(860 * sc) });
      await page.cdp('Emulation.setTouchEmulationEnabled',{enabled:false});
      await page.goto(web.desktopURL());await text('#content',question);
      assert.equal(await page.evaluate(()=>location.pathname+location.hash),'/');
      assert.equal(await page.evaluate(()=>document.querySelectorAll('.turn-tick').length),2);
      await click('.turn-tick:first-child');
      const citation='button.tok-gutter[data-source-ref="kernel/proc.c:73"]';
      await click(citation); assert.equal(await page.evaluate(()=>document.querySelector('#message-input').value.trim()),'kernel/proc.c:73');
      assert.equal(await page.evaluate(()=>document.querySelectorAll('.code-wrap')[1].querySelectorAll('.source-ref').length),0);
      // No snapshot was recorded for these historical rows.
      const inputHost = await page.evaluate(() => innerWidth >= 840 ? '#desk-inspector' : '#input-drawer');
      const inputClose = inputHost === '#desk-inspector' ? '#inspector-close' : '#input-drawer-close';
      const old='.entry-assistant:first-of-type .basis-toggle';await click(old);
      await text(inputHost + ' .input-record','没有可查看的输入原文');
      await click(inputHost + ' .input-record summary');await text(inputHost + ' .input-record','example-revision');await page.press(inputClose,'Escape');
      assert.equal(await page.evaluate(h=>document.querySelector(h).hidden && document.activeElement.classList.contains('basis-toggle'),inputHost),true);
      await text('#latest-change','先说明状态交接');await click('#latest-change');
      await text('#method-view','请先讲交接');await text('#method-view','从状态归属开始');
      await click('#method-view .source-ref');await page.waitForFunction(()=>document.querySelector('#method-view').hidden);

      await click('#show-route');await text('#route-view','进程对象');await text('#route-view','接下来联系实际调度');
      await page.waitForSelector('.route-links path');assert.equal(await page.evaluate(()=>document.querySelectorAll('.route-node').length),4);
      await click('.route-node:nth-of-type(2)');await text('.route-reader','进程身份');
      const action=t=>page.evaluate(t=>[...document.querySelectorAll('.route-reader button')].find(b=>b.textContent===t)?.click(),t);
      await action('本场先放一放');await text('.route-reader','本场暂放');
      await click('.route-phase:last-child');await text('.route-reader','生命周期');
      await action('我现在看这里');await text('.route-reader','我在这里');
      await action('先看全貌 ↗');await page.waitForFunction(()=>document.querySelector('#route-view').hidden);
      assert.match(await page.evaluate(()=>document.querySelector('#message-input').value),/kernel\/proc.c:73[\s\S]*「生命周期」（goal\.md:\d+）[\s\S]*进程身份/u);
      assert.equal(sends,0,'选路线、标记暂放只准备草稿');
      await click('#send-btn');await text('#content','这轮答复已结束。');
      const newest='.entry-assistant:last-of-type .basis-toggle';await click(newest);
      await text(inputHost + ' .input-record','用户输入');await text(inputHost + ' .input-record','全貌');
      await text(inputHost + ' .input-record','先对照状态');
      await text(inputHost + ' .input-context','测试规则');
      if(inputPreview){
        const shot=await page.cdp('Page.captureScreenshot',{format:'png',clip:{x:0,y:0,width:680,height:860,scale:1},fromSurface:true});await writeFile(inputPreview,Buffer.from(shot.data,'base64'));
      }
      await page.press(inputClose,'Escape');assert.equal(sends,1);
      await click('#show-route');await text('.route-phase:last-child','提问引用过');
      assert.equal(await page.evaluate(()=>document.querySelector('.route-phase:first-child').textContent.includes('提问引用过')),false);
      await click('.route-phase:first-child');
      if(preview){
        const shot=await page.cdp('Page.captureScreenshot',{format:'png',clip:{x:0,y:0,width:680,height:860,scale:1},fromSurface:true});
        await writeFile(preview,Buffer.from(shot.data,'base64'));
      }
      await page.cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,mobile:true,deviceScaleFactor:1});
      await page.cdp('Emulation.setTouchEmulationEnabled',{enabled:true});
      await click('.route-node:nth-of-type(3)');await text('.route-reader','文件表');
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      await click('#more-btn');await page.evaluate(()=>[...document.querySelectorAll('#mobile-sheet button')].find(b=>b.textContent.trim()==='对话')?.click());
      await page.waitForFunction(()=>document.querySelector('#route-view').hidden);
      await page.fill('#message-input','这份草稿留在学习会话');
      await page.setInputFiles('#image-input',[fileURLToPath(new URL('../src/web/public/icon-180.png',import.meta.url))]);
      await click('#more-btn');await page.evaluate(()=>[...document.querySelectorAll('#mobile-sheet button')].find(b=>b.textContent.includes('闭卷自测'))?.click());
      await click('#exam-body [data-exam-action="custom"]');await page.fill('#exam-body input','状态迁移');await click('#exam-body [data-exam-action="start"]');
      await text('#exam-strip','状态迁移');
      assert.deepEqual(await page.evaluate(()=>[document.querySelector('#message-input').value,document.querySelector('#attachment-bar').hidden,document.querySelector('#pick-image-btn').hidden]),['',true,true]);
      assert.equal(await page.evaluate(()=>!document.querySelector('.basis-toggle') && document.querySelector('#view-tabs').hidden && document.querySelector('#latest-change').hidden),true);
      // Abort through the same deterministic host (no model/confirmation). The dialog action is tested for discoverability.
      await click('#exam-btn');await text('#exam-body','放弃本场自测');await click('#exam-close');
      await p.submit('/exam abort');await page.waitForFunction(()=>document.querySelector('#exam-strip').hidden);
      assert.deepEqual(await page.evaluate(()=>[document.querySelector('#message-input').value.trim(),document.querySelector('#attachment-bar').hidden]),['这份草稿留在学习会话',false]);
    } catch(error) {
      const view=await page.evaluate(()=>document.body.innerText.slice(0,1000)).catch(()=>'');
      throw Error(error.message+'，当前页面：'+view,{cause:error});
    } finally {await web.close();await p.shutdown();}
  },'ordo-glyph-accept-').then(()=>verifyLearningTargetExam(page,{splitFocusShot,mobileFocusShot,splitRouteShot}));
}
