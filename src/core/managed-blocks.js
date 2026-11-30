import {failure} from './cas-store.js';
export const quoted=text=>text.split(/\r?\n/u).map(l=>'> '+l).join('\n');
export const unquoted=text=>text.split(/\r?\n/u).map(l=>{
  if(!l.startsWith('> '))throw failure(400,'INVALID','受管正文须使用引用行。');return l.slice(2);
}).join('\n');
export function blocks(source,kind,parse) {
  const start=`<!-- ORDO:${kind}:1 -->`, end=`<!-- /ORDO:${kind} -->`, found=[];
  const lines=source.split(/(?<=\n)/u);let offset=0, active=null;
  for(const line of lines) {
    const bom=offset===0&&line.startsWith('\uFEFF')?1:0;
    const plain=line.slice(bom).replace(/\r?\n$/u,'');
    if(plain===start) {
      if(active)throw failure(400,'INVALID','管理块嵌套。');active={start:offset+bom,body:[]};
    } else if(plain===end) {
      if(!active)throw failure(400,'INVALID','管理块缺少起点。');
      const item=parse(active.body.join('\n'));if(found.some(b=>b.item.id===item.id))throw failure(400,'INVALID','管理块 ID 重复。');
      found.push({...active,end:offset+line.length,item});active=null;
    } else if(active) active.body.push(plain);
    offset+=line.length;
  }
  if(active)throw failure(400,'INVALID','管理块未结束。');return found;
}
export function metadata(body) {
  const lines=body.split('\n'), line=lines.shift();
  if(!line?.startsWith('meta: '))throw failure(400,'INVALID','管理块缺少元数据。');
  try{return {meta:JSON.parse(line.slice(6)),lines};}catch{throw failure(400,'INVALID','元数据 JSON 无效。');}
}
