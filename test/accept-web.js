// Real mobile viewport and production browser bundle; only the model and personal workspace are replaced.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJournal } from '../src/core/session-log.js';
import { turnInterrupted } from '../src/adapters/codex-session.js';
import { createPresenter } from '../src/tui/presenter.js';
import { openWeb } from '../src/web/http.js';
import { withWorkspace } from './workspace-fixture.js';
import { verifyWorkbench, verifyDirectoryLayout } from './accept-workbench.js';
import { verifyEvolutionWeb } from './accept-evolution-web.js';
import { verifySessionAuth } from './accept-session-auth.js';
import { verifyTurnChangeWeb } from './accept-turn-change.js';
import { verifyConflictMemoryWeb } from './accept-conflict-memory.js';
import { verifyV2EvolutionWeb } from './accept-v2-evolution.js';
import { verifyDeskV1Web } from './accept-desk-v1.js';

if (!globalThis.taskSpace) {
  const result=spawnSync('ego-browser',['nodejs','-e',`await import('${import.meta.url}')`],{stdio:'inherit',windowsHide:true});
  if (result.error) throw result.error;
  process.exitCode=result.status ?? 1;
} else {
  const task=await taskSpace('ORDO mobile acceptance'), page=task.page('p1');
  const shows=async(selector,needle)=>{
    try { await page.waitForFunction(([s,n])=>document.querySelector(s)?.innerText.includes(n),[selector,needle],{timeout:8000}); }
    catch (e) { throw new Error(`未显示 ${selector} → ${needle}: ${await page.evaluate(()=>document.body.innerText.slice(0,400))}`,{cause:e}); }
  };
  // Use actual focus/key activation rather than a DOM click. Also require an unobscured mobile tap target.
  const activate=async selector=>{
    await page.waitForSelector(selector,{state:'visible'});
    await page.evaluate(s=>{
      const e=document.querySelector(s);e.scrollIntoView({block:'nearest'});
      const r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
      if(!e.contains(document.elementFromPoint(x,y))) throw Error('控件被遮挡：'+s);
    },selector);
    await page.press(selector,'Enter');
  };
  await withWorkspace(async workspace=>{
    const journal=createJournal(join(workspace,'modules/os'));
    await journal.finish(await journal.begin({text:'上次的断点'}),{text:'继续进程生命周期。'});
    const selection={model:'tutor',effort:'high'}, calls=[];
    const models=[{model:'default',defaultReasoningEffort:'low',supportedReasoningEfforts:[{reasoningEffort:'low'}]},
      {model:'tutor',defaultReasoningEffort:'low',
      supportedReasoningEfforts:['low','high'].map(reasoningEffort=>({reasoningEffort}))}];
    const gate=Promise.withResolvers(), pending=Promise.withResolvers();
    const p=await createPresenter(workspace,{initialModule:'os',refreshEvery:0,discover:async()=>({models}),
      connect:async()=>({async close(){},refreshContext(){},interrupt(){gate.resolve();},
        async send(text,delta,settings) {
          calls.push({text,model:settings.model,effort:settings.effort});
          delta('正在讲解调用链。');pending.resolve();await gate.promise;
          throw Object.assign(Error('已中止'),{code:turnInterrupted});
        }})});
    // Exercise the already-trusted phone journey. Device identity itself is covered by trusted-iphone.test.js.
    const web=await openWeb(p,{workspace,port:0,deviceTrust:async()=>'fixture-phone'});
    try {
      await page.cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,mobile:true,deviceScaleFactor:1});
      await page.cdp('Emulation.setTouchEmulationEnabled',{enabled:true});
      await page.goto(web.url);
      await shows('#content','继续进程生命周期。');
      await activate('#model-btn');await activate('[data-model-id="tutor"]');
      await activate('[data-effort="high"]');await page.waitForSelector('[data-effort="high"][aria-checked="true"]',{timeout:3000});
      await activate('#model-apply');await shows('#model-label','高');
      assert.deepEqual(web.desktop.snapshot().modelSettings,selection);
      await page.fill('#message-input','接着讲调用链');await activate('#send-btn');
      await shows('#content','正在讲解调用链。');await pending.promise;
      // Reopen the phone page mid-stream: old history and the active answer stay distinct, without a second send.
      await page.reload();await shows('#content','正在讲解调用链。');await activate('#cancel-btn');
      await page.waitForFunction(()=>document.querySelector('#cancel-btn').hidden);
      assert.deepEqual(calls,[{text:'接着讲调用链',...selection}]);
      await page.fill('#message-input','仅属于 os 的草稿');
      await page.setInputFiles('#image-input',[fileURLToPath(new URL('../src/web/public/icon-180.png',import.meta.url))]);
      await web.desktop.submit('/use ops');await page.waitForFunction(() => document.querySelector('#scope-label')?.dataset.moduleId === 'ops');
      assert.deepEqual(await page.evaluate(()=>[document.querySelector('#message-input').value,
        document.querySelector('#attachment-bar').hidden]),['',true],'桌面换模块，手机草稿和照片不能串到其他模块');
      await page.fill('#message-input','ops 的另一份草稿');
      await web.desktop.submit('/use os');await page.waitForFunction(() => document.querySelector('#scope-label')?.dataset.moduleId === 'os');
      assert.deepEqual(await page.evaluate(()=>[document.querySelector('#message-input').value,
        document.querySelector('#attachment-bar').hidden]),['仅属于 os 的草稿',false],'回到原模块可继续草稿');
      await activate('#attachment-remove');await page.fill('#message-input','/close');
      await activate('#send-btn');await shows('details.receipt-card','ORDO_M1_CONTEXT_OK');
      assert.equal(web.desktop.snapshot().home,true);
      await verifyDirectoryLayout(page);
      await web.desktop.submit('/use os');await page.waitForFunction(() => document.querySelector('#scope-label')?.dataset.moduleId === 'os');
      assert.equal(await page.evaluate(()=>document.querySelector('#message-input').value),'');
      await activate('#back-btn');await shows('.resume-card','保活中');await shows('.module-list','操作系统');
      await web.desktop.submit('/use ops');await page.waitForFunction(() => document.querySelector('#scope-label')?.dataset.moduleId === 'ops');
      assert.equal(await page.evaluate(()=>document.querySelector('#message-input').value),'ops 的另一份草稿');
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    } finally {
      gate.resolve();await web.close();await p.shutdown();
    }
  },'ordo-mobile-ui-');
  await verifyEvolutionWeb(page,{activate,shows});
  await verifyWorkbench(page);
  await verifySessionAuth(page,{task});
  await verifyTurnChangeWeb(page);
  await verifyConflictMemoryWeb(page);
  await verifyV2EvolutionWeb(page);
  await verifyDeskV1Web(page);
  await task.finish({keep:[]});
  console.log('手机续读、换模型、重连中止、桌面授权/重连、回合进化回执、个人近况、按话题查档、确认写入及同会话收尾均通过。');
}
