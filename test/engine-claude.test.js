import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough,Writable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {claudeProtocol} from '../src/adapters/claude-protocol.js';
import {openClaudeSession} from '../src/adapters/claude-session.js';
import {openModuleSession,engineDirectory} from '../src/adapters/module-session.js';
test('Claude 仅文本 delta、assistant/result 合并一次，不发布思考与工具',()=>{
  let text='';const p=claudeProtocol(t=>{text+=t;},{sessionId:'demo'});
  p.accept({type:'stream_event',session_id:'demo',event:{type:'content_block_start',index:0,content_block:{type:'thinking'}}});
  p.accept({type:'stream_event',session_id:'demo',event:{type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'SECRET'}}});
  p.accept({type:'stream_event',session_id:'demo',event:{type:'content_block_start',index:1,content_block:{type:'text'}}});
  p.accept({type:'stream_event',session_id:'demo',event:{type:'content_block_delta',index:1,delta:{type:'text_delta',text:'答案'}}});
  p.accept({type:'assistant',session_id:'demo',message:{content:[{type:'text',text:'答案'}]}});p.accept({type:'result',session_id:'demo',subtype:'success',result:'答案'});
  assert.equal(text,'答案');assert.equal(p.complete,true);
  assert.throws(()=>claudeProtocol(()=>{}).accept({type:'result',is_error:true,result:'原样错误'}),/原样错误/u);
});
test('Claude 固定 argv、隔离 cwd、无 shell，终值与中止夹具',async()=>{
  let process,argv,cwd;const launch=(_exe,args,options)=>{
    argv=args;cwd=options.cwd;assert.equal(options.shell,false);
    const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdin=new Writable({write(_chunk,_enc,done){done();}});
    child.kill=()=>{queueMicrotask(()=>child.emit('close',1));return true;};process=child;return child;
  };
  const s=await openClaudeSession({context:'仅明确装配的材料'},launch);
  try {
    let output='';const pending=s.send('本人问题',t=>{output+=t;});
    const id=argv[argv.indexOf('--session-id')+1];assert.ok(cwd.includes('ordo-claude-'));assert.ok(argv.includes('--strict-mcp-config'));assert.equal(argv[argv.indexOf('--tools')+1],'');
    process.stdout.write(JSON.stringify({type:'result',session_id:id,subtype:'success',result:'一次终值'})+'\n');process.stdout.end();process.emit('close',0);
    assert.equal(await pending,'一次终值');assert.equal(output,'一次终值');
    const cancelled=s.send('保留问题');s.interrupt();await assert.rejects(cancelled,e=>e.code==='ORDO_TURN_INTERRUPTED');
  }finally{await s.close();}
});
test('engine:null 绝不回退连接；私域不能走 Claude',()=>{
  assert.throws(()=>openModuleSession({engine:null}),e=>e.code==='UNAVAILABLE');
  assert.throws(()=>openModuleSession({engine:'claude',policy:{privateModule:true}}),e=>e.code==='FORBIDDEN');
  const claude=engineDirectory().find(engine=>engine.id==='claude');
  assert.equal(typeof claude.installed,'boolean');assert.equal(claude.lastGeneration,'untested');
});
