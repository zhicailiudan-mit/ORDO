import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createPresenter } from '../src/tui/presenter.js';
import { openWeb } from '../src/web/http.js';
import { withWorkspace } from './workspace-fixture.js';
import { profileMarker } from '../src/core/profile.js';

// A phone never sees a private module. Its local desktop owner can use the same narrow viewport.
export function verifyEvolutionWeb(page, {activate,shows}) {
  return withWorkspace(async workspace=>{
    const dir=join(workspace,'modules/evolution'), vault=join(workspace,'person.md');
    const model='gemini-4-hydrogen-high', privateState='PRIVATE_STATUS_FROM_FILE', old='上次模拟面试已经结束。';
    const health='上周散步时容易累。', question='想聊聊健康。', start='想和你说说话，今天先别查档案。';
    const original='# 个人档案\n'+profileMarker+'\n\n- 2024-01-01 · 学业 · #p-10000001\n  内容：'+old+'\n  来源：本人自述\n'+
      '\n- 2025-03-04 · 身体 · #p-10000002\n  内容：'+health+'\n  来源：本人自述\n';
    await mkdir(join(dir,'skills'),{recursive:true});
    await writeFile(vault,original);
    await writeFile(join(dir,'module.yaml'),`name: 进化\nforeground: {provider: agy, model: ${model}, effort: high}\nprofile: ${JSON.stringify(vault)}\n`);
    await writeFile(join(dir,'state.md'),'STATUS: '+privateState+'\n');
    const note='我周三喜欢散步。', answer='今天聊到这里也可以。', user='请帮我把这点记进档案：'+note;
    const calls=[], reply='上次你提到散步容易累。最近有什么变化？';
    const closing=Promise.withResolvers(); let threads=0;
    const p=await createPresenter(workspace,{refreshEvery:0,
      discover:()=>{throw Error('不应为私人模块启动 Codex 目录');},
      connect:async({context,foreground,recordNote,readProfile})=>{
        assert.equal(foreground.provider,'agy');assert.equal(foreground.model,model);
        for(const secret of [health,old,vault,'SKILL_BODY_NOT_IN_CONTEXT','测试焦点：']) assert.ok(!context.includes(secret));
        threads++;
        return {async close(){}, async refreshContext(){},async send(text,delta,opts){
          if(!opts.settling){
            assert.equal(opts.model,model);
            for(const secret of [health,old,vault]) assert.ok(!text.includes(secret),'普通提问不得整档预装');
            calls.push(text);
            if(text===start){const out='我在，你说。';delta(out);return out;}
            if(text===question){
              const picked=await readProfile({topic:'身体'});
              assert.ok(picked.includes(health) && picked.includes('2025-03-04'));
              assert.ok(!picked.includes(old) && !picked.includes(vault),'只返所问类别，不暴露路径');
              delta(reply);return reply;
            }
            assert.equal(text,user);
            await recordNote({kind:'profile',topic:'生活',text:note});delta(answer);return answer;
          }
          calls.push('close');
          await closing.promise;
          const {turns}=JSON.parse(text.slice(text.lastIndexOf('\n')+1));
          assert.equal(turns.length,3);assert.ok(!text.includes(old));
          return JSON.stringify({state:null,memories:[],observations:[],proposal:{file:'skills/next-step.md',remove:'',
            insert:'需要建议时，先了解当下能做的一步。',reason:'新增一种梳理方法',expected:'先确认眼下最小的一步',
            evidence:[{turn:turns.at(-1).id,role:'user',quote:note}]}});
        }};
      }});
    const web=await openWeb(p,{workspace,port:0,deviceTrust:async()=>'fixture-phone'});
    try {
      await page.goto(web.url);await shows('.module-list','操作系统');
      assert.ok(!(await page.evaluate(()=>document.body.innerText)).includes('进化'),'手机不枚举私域');
      await page.goto(web.desktopURL());await shows('.module-list','进化');
      assert.ok(!(await page.evaluate(()=>document.body.innerText)).includes(privateState));
      assert.equal(await page.evaluate(() => Boolean(document.querySelector('.focus-select option[value="evolution"]'))), false);
      await activate('.module-group[data-group="private-life"] summary');
      await activate('[data-module-id="evolution"]');await activate('[data-browse-action="enter-discuss"]');
      await shows('#model-label','hydrogen');await shows('#model-label','高');
      assert.ok(!(await page.evaluate(()=>document.body.innerText)).includes('Codex'));
      assert.equal(threads,0,'进入模块本身不启动推理');
      const send=async text=>{
        await page.fill('#message-input',text);
        await page.waitForFunction(()=>!document.querySelector('#send-btn').disabled);
        await activate('#send-btn');
      };
      await send('/profile');await shows('#banner','个人近况');await shows('#banner',health);await shows('#banner',old);
      const shown=await page.evaluate(()=>document.querySelector('#banner').innerText);
      assert.ok(!shown.includes('/profile 聊') && !shown.includes('p-10000001'),'只有概览，不回命令册或记录 ID');
      assert.equal(await page.evaluate(()=>Boolean(document.querySelector('.empty-state'))),false,'已经查看近况，不应提示还没开始');
      assert.equal(threads,0,'查看近况不调用模型');
      await send(start);await shows('#content','我在，你说。');
      await send(question);await shows('#content',reply);
      assert.equal(await page.evaluate(()=>document.querySelector('#approval-bar').hidden),true,'只读不再让用户确认');
      assert.equal(await readFile(vault,'utf8'),original,'普通交流与查看不得写档');
      await send(user);await shows('.approval-text',note);
      assert.equal(await readFile(vault,'utf8'),original,'收到候选不等于写入');
      await activate('#approve-btn');await page.waitForSelector('#approval-bar',{state:'hidden'});
      const updated=await readFile(vault,'utf8');assert.ok(updated.startsWith(original));assert.ok(updated.includes(note));
      assert.ok(!updated.includes(answer),'模型的回答不能充当本人事实');
      await send('/profile');await shows('#banner',note);
      await activate('#more-btn');await page.waitForSelector('#mobile-sheet',{state:'visible'});
      await page.evaluate(()=>[...document.querySelectorAll('#mobile-sheet button')].find(b=>b.textContent.includes('收尾本次'))?.click());
      await activate('#close-confirm');
      await page.waitForFunction(()=>document.querySelector('#back-btn').disabled);
      closing.resolve();
      await page.waitForSelector('details.receipt-card',{state:'visible'});
      assert.equal(threads,1);assert.deepEqual(calls,[start,question,user,'close']);
      const lobby=await page.evaluate(()=>document.querySelector('#content').textContent);
      for(const privateText of [note,old,health,privateState]) assert.ok(!lobby.includes(privateText),'大厅回执不能复述私人材料');
      const newFile=join(dir,'skills/next-step.md');
      await assert.rejects(readFile(newFile),{code:'ENOENT'});
      if (await page.evaluate(() => !document.querySelector('.module-group[data-group="private-life"]').open)) {
        await activate('.module-group[data-group="private-life"] summary');
      }
      await activate('[data-module-id="evolution"]');await page.waitForFunction(() => document.querySelector('#scope-label')?.dataset.moduleId === 'evolution');
      await activate('[data-browse-action="enter-discuss"]');
      await page.fill('#message-input','/evolve');await activate('#send-btn');await shows('.approval-text','next-step.md');
      await activate('#more-btn');await page.waitForSelector('#mobile-sheet',{state:'visible'});
      await page.evaluate(()=>[...document.querySelectorAll('#mobile-sheet button')].find(b=>b.textContent.includes('收尾本次'))?.click());
      await activate('#close-confirm');await shows('.module-list','进化');
      assert.deepEqual(calls,[start,question,user,'close'],'搁置新方法、空收尾都不得再次推理');
      await assert.rejects(readFile(newFile),{code:'ENOENT'});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    } finally {closing.resolve();await web.close();await p.shutdown();}
  },'ordo-private-mobile-');
}
