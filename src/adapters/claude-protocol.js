export function claudeProtocol(onDelta,{sessionId}={}) {
  let text='',complete=false,session=sessionId,final='',model;
  const blocks=new Map();
  return {
    get text(){return text;}, get complete(){return complete;}, get result(){return final||text;},
    get model(){return model;},
    accept(event) {
      if(!event||typeof event.type!=='string'||complete)throw Error('Claude 返回非法或已结束的事件。');
      if(event.session_id) {
        if(session&&event.session_id!==session)throw Error('Claude 会话身份不匹配。');session=event.session_id;
      }
      if(event.type==='stream_event') {
        const e=event.event;
        if(!e||typeof e.type!=='string')throw Error('Claude 流式事件格式无效。');
        if(e.type==='content_block_start')blocks.set(e.index,e.content_block?.type);
        if(e.type==='content_block_delta'&&e.delta?.type==='text_delta'&&blocks.get(e.index)==='text') {
          if(typeof e.delta.text!=='string')throw Error('Claude 文本增量无效。');text+=e.delta.text;onDelta(e.delta.text);
        }
      } else if(event.type==='assistant') {
        if(typeof event.message?.model==='string')model=event.message.model;
        const content=event.message?.content;
        if(Array.isArray(content))final=content.filter(c=>c.type==='text').map(c=>c.text).join('\n');
      } else if(event.type==='result') {
        if(event.is_error||event.subtype&&event.subtype!=='success')throw Error((event.errors??[]).join('\n')||event.result||'Claude 未完成本轮。');
        if(typeof event.result==='string')final=event.result;
        if(!text&&final){text=final;onDelta(final);}else if(final.startsWith(text)&&final.length>text.length){onDelta(final.slice(text.length));text=final;}
        complete=true;
      }
    }
  };
}
