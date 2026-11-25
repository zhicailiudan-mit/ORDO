import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJournal } from '../src/core/session-log.js';
import { createPresenter } from '../src/tui/presenter.js';
import { openWeb } from '../src/web/http.js';
import { withWorkspace } from './workspace-fixture.js';

export function verifyWorkbench(page, {preview}={}) {
  return withWorkspace(async workspace=>{
    const dir=join(workspace,'modules/os'), journal=createJournal(dir);
    await writeFile(join(dir,'state.md'),'STATUS: 阅读进程创建\n接下来联系实际调度解释父、子进程。\n');
    await writeFile(join(dir,'skills/active-gate.md'),'闭卷不展示源码。');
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
        decision:'accepted',acceptedAt:'2026-01-08',evidence:[{turn:id}],expected:'先说明状态交接。'}
    ]}));
    const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,connect:async()=>{throw Error('此验收不调用模型');}});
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
      await page.cdp('Emulation.setDeviceMetricsOverride',{width:680,height:860,mobile:false,deviceScaleFactor:1});
      await page.cdp('Emulation.setTouchEmulationEnabled',{enabled:false});
      await page.goto(web.desktopURL());await text('#content',question);
      assert.equal(await page.evaluate(()=>location.pathname+location.hash),'/');
      assert.equal(await page.evaluate(()=>document.querySelectorAll('.turn-tick').length),2);
      await click('.turn-tick:first-child');
      const citation='button.tok-gutter[data-source-ref="kernel/proc.c:73"]';
      await click(citation); assert.equal(await page.evaluate(()=>document.querySelector('#message-input').value.trim()),'kernel/proc.c:73');
      assert.equal(await page.evaluate(()=>document.querySelectorAll('.code-wrap')[1].querySelectorAll('.source-ref').length),0);
      const disclosure='.entry-assistant:first-of-type .basis-toggle';
      await page.evaluate(s=>document.querySelector(s).scrollIntoView({block:'center'}),disclosure);
      const top=()=>page.evaluate(s=>Math.round(document.querySelector(s).getBoundingClientRect().top),disclosure);
      const before=await top();
      await page.press(disclosure,'Enter');await text('.basis-panel','example-revision');await text('.basis-panel','active-gate');
      await page.press(disclosure,'Escape');assert.ok(Math.abs(await top()-before)<3);
      assert.equal(await page.evaluate(()=>document.activeElement.classList.contains('basis-toggle')),true);
      if(preview){
        await click('.turn-tick:first-child');
        const clip={x:0,y:0,width:680,height:860,scale:1};
        const shot=await page.cdp('Page.captureScreenshot',{format:'png',clip,fromSurface:true});
        await writeFile(preview,Buffer.from(shot.data,'base64'));
      }
      await click('#show-ledger');await text('#ledger-view','方法变化');await text('#ledger-view','本人的验证');
      await click('.ledger-record > summary');await text('.ledger-record','从状态归属开始');
      await click('.ledger-record .source-ref');await page.waitForFunction(()=>document.querySelector('#ledger-view').hidden);
      assert.equal(await page.evaluate(()=>document.querySelector('#message-input').value.trim()),'kernel/proc.c:73');
      await page.cdp('Emulation.setDeviceMetricsOverride',{width:320,height:660,mobile:true,deviceScaleFactor:1});
      await page.cdp('Emulation.setTouchEmulationEnabled',{enabled:true});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      const initialTheme=await page.evaluate(()=>document.documentElement.dataset.theme);await page.press('#theme-btn','Enter');await page.waitForFunction(t=>document.documentElement.dataset.theme!==t,initialTheme);
      await page.setInputFiles('#image-input',[fileURLToPath(new URL('../src/web/public/icon-180.png',import.meta.url))]);
      const toolState=await page.evaluate(()=>{const b=document.querySelector('#tools-btn'),r=b.getBoundingClientRect();return [b.disabled,window.innerWidth,r.x,r.y,r.width,r.height,document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.id];});
      assert.equal(toolState.at(-1),'tools-btn',JSON.stringify(toolState));
      await page.press('#tools-btn','Enter');await page.fill('#tools-body input','进程交接');
      await page.press('#tools-body > button:last-child','Enter');
      await text('#exam-strip','范围');
      assert.deepEqual(await page.evaluate(()=>[document.querySelector('#message-input').value,document.querySelector('#attachment-bar').hidden,document.querySelector('#pick-image-btn').hidden]),['',true,true]);
      await page.fill('#message-input','本场单独的草稿');
      assert.equal(await page.evaluate(()=>!document.querySelector('.basis-toggle') && document.querySelector('#view-tabs').hidden),true);
      await page.press('#tools-btn','Enter');await page.press('#tools-body > button','Enter');await page.waitForFunction(()=>document.querySelector('#exam-strip').hidden);
      assert.deepEqual(await page.evaluate(()=>[document.querySelector('#message-input').value.trim(),document.querySelector('#attachment-bar').hidden]),['kernel/proc.c:73',false]);
    } catch(error) {
      const view=await page.evaluate(()=>document.body.innerText.slice(0,1000)).catch(()=>'');
      throw Error(error.message+'，当前页面：'+view,{cause:error});
    } finally {await web.close();await p.shutdown();}
  },'ordo-glyph-accept-');
}
