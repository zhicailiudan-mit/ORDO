import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createPresenter } from '../src/tui/presenter.js';
import { openWeb } from '../src/web/http.js';
import { withWorkspace } from './workspace-fixture.js';
import { profileMarker } from '../src/core/profile.js';

// Exercise the actual phone page. The model sees only synthetic material; it cannot make a network request.
export function verifyEvolutionWeb(page, {activate,shows}) {
  return withWorkspace(async workspace=>{
    const dir=join(workspace,'modules/evolution'), vault=join(workspace,'person.md');
    const model='gemini-4-hydrogen-high', privateState='PRIVATE_STATUS_FROM_FILE', old='PRIVATE_ARCHIVED_ONLY';
    const original='# 个人档案\n'+profileMarker+'\n\n- 2024-01-01 · 学业 · #p-10000001\n  内容：'+old+'\n  来源：合成样本\n';
    await mkdir(join(dir,'skills'),{recursive:true});
    await writeFile(vault,original);
    await writeFile(join(dir,'module.yaml'),`name: 进化\nforeground: {provider: agy, model: ${model}, effort: high}\nprofile: ${JSON.stringify(vault)}\n`);
    await writeFile(join(dir,'state.md'),'STATUS: '+privateState+'\n');
    const note='我周三喜欢散步。', answer='今天聊到这里也可以。', user='请帮我把这点记进档案：'+note;
    const calls=[];
    const closing=Promise.withResolvers(); let threads=0;
    const p=await createPresenter(workspace,{refreshEvery:0,
      discover:()=>{throw Error('不应为私人模块启动 Codex 目录');},
      connect:async({context,foreground,recordNote})=>{
        assert.equal(foreground.provider,'agy');assert.equal(foreground.model,model);
        for(const secret of [old,vault,'SKILL_BODY_NOT_IN_CONTEXT','测试焦点：']) assert.ok(!context.includes(secret));
        threads++;
        return {async close(){}, async refreshContext(){},async send(text,delta,opts){
          calls.push(opts.settling?'close':'talk');
          if(!opts.settling){
            assert.ok(text.includes(user));assert.equal(opts.model,model);
            await recordNote({kind:'profile',topic:'生活',text:note});delta(answer);return answer;
          }
          await closing.promise;
          const {turns}=JSON.parse(text.slice(text.lastIndexOf('\n')+1));
          assert.equal(turns.length,1);assert.ok(!text.includes(old));
          return JSON.stringify({state:null,memories:[],observations:[],proposal:{file:'skills/next-step.md',remove:'',
            insert:'需要建议时，先了解当下能做的一步。',reason:'新增一种梳理方法',expected:'先确认眼下最小的一步',
            evidence:[{turn:turns[0].id,role:'user',quote:note}]}});
        }};
      }});
    const web=await openWeb(p,{workspace,port:0,deviceTrust:async()=>'fixture-phone'});
    try {
      await page.goto(web.url);await shows('.module-list','进化');
      assert.ok(!(await page.evaluate(()=>document.body.innerText)).includes(privateState));
      await activate('[data-module-id="evolution"]');await shows('#model-label','hydrogen');await shows('#model-label','高');
      assert.ok(!(await page.evaluate(()=>document.body.innerText)).includes('Codex'));
      assert.equal(threads,0,'进入模块本身不启动推理');
      await page.fill('#message-input',user);await activate('#send-btn');await shows('.approval-text',note);
      assert.equal(await readFile(vault,'utf8'),original,'收到候选不等于写入');
      await activate('#approve-btn');await page.waitForSelector('#approval-bar',{state:'hidden'});
      const updated=await readFile(vault,'utf8');assert.ok(updated.startsWith(original));assert.ok(updated.includes(note));
      assert.ok(!updated.includes(answer),'模型的回答不能充当本人事实');
      await activate('#back-btn');
      await page.waitForFunction(()=>document.querySelector('#back-btn').disabled);
      closing.resolve();
      await page.waitForSelector('details.receipt-card',{state:'visible'});
      assert.equal(threads,1);assert.deepEqual(calls,['talk','close']);
      const lobby=await page.evaluate(()=>document.querySelector('#content').textContent);
      for(const privateText of [note,old,privateState]) assert.ok(!lobby.includes(privateText),'大厅回执不能复述私人材料');
      const newFile=join(dir,'skills/next-step.md');
      await assert.rejects(readFile(newFile),{code:'ENOENT'});
      await activate('[data-module-id="evolution"]');await shows('#scope-label','evolution');
      await page.fill('#message-input','/evolve');await activate('#send-btn');await shows('.approval-text','next-step.md');
      await activate('#back-btn');await shows('.module-list','进化');
      assert.deepEqual(calls,['talk','close'],'搁置新方法、空收尾都不得再次推理');
      await assert.rejects(readFile(newFile),{code:'ENOENT'});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    } finally {closing.resolve();await web.close();await p.shutdown();}
  },'ordo-private-mobile-');
}
