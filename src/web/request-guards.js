import {readFileSync} from 'node:fs';
import {failure} from '../core/cas-store.js';
const defs=JSON.parse(readFileSync(new URL('./contracts.json',import.meta.url))).$defs;
export function conforms(value,schema) {
  if(schema.$ref)return conforms(value,defs[schema.$ref.split('/').at(-1)]);
  if(schema.anyOf&&!schema.anyOf.some(s=>conforms(value,s)))return false;
  if(schema.oneOf&&schema.oneOf.filter(s=>conforms(value,s)).length!==1)return false;
  if(schema.allOf&&!schema.allOf.every(s=>conforms(value,s)))return false;
  if(schema.not&&conforms(value,schema.not))return false;
  if(schema.if&&!conforms(value,conforms(value,schema.if)?schema.then??{}:schema.else??{}))return false;
  if(Object.hasOwn(schema,'const')&&value!==schema.const)return false;
  if(schema.enum&&!schema.enum.includes(value))return false;
  if(schema.type==='null'&&value!==null)return false;
  if(schema.type==='string') {
    if(typeof value!=='string'||value.length<(schema.minLength??0)||value.length>(schema.maxLength??Infinity)||schema.pattern&&!new RegExp(schema.pattern,'u').test(value))return false;
    if(schema.format==='date'&&(!/^\d{4}-\d{2}-\d{2}$/u.test(value)||new Date(value).toISOString().slice(0,10)!==value))return false;
    if(schema.format==='date-time'&&(!/^\d{4}-\d\d-\d\dT/u.test(value)||Number.isNaN(Date.parse(value))))return false;
  }
  if(schema.type==='integer'&&(!Number.isSafeInteger(value)||value<(schema.minimum??-Infinity)||value>(schema.maximum??Infinity)))return false;
  if(schema.type==='boolean'&&typeof value!=='boolean')return false;
  if(schema.type==='object'&&(value===null||typeof value!=='object'||Array.isArray(value)))return false;
  if(value&&typeof value==='object'&&!Array.isArray(value)) {
    if((schema.required??[]).some(k=>!Object.hasOwn(value,k)))return false;
    for(const [k,v] of Object.entries(value)) {
      if(schema.propertyNames&&!conforms(k,schema.propertyNames))return false;
      const prop=schema.properties?.[k];
      if(prop?!conforms(v,prop):schema.additionalProperties===false)return false;
      if(!prop&&schema.additionalProperties&&typeof schema.additionalProperties==='object'&&!conforms(v,schema.additionalProperties))return false;
    }
  }
  if(schema.type==='array') {
    if(!Array.isArray(value)||value.length<(schema.minItems??0)||value.length>(schema.maxItems??Infinity)||!value.every(v=>conforms(v,schema.items??{})))return false;
    if(schema.uniqueItems&&new Set(value.map(v=>JSON.stringify(v))).size!==value.length)return false;
  }
  return true;
}
export function validate(name,value) {
  let valid=false;try{valid=conforms(value,defs[name]);}catch{}
  if(!valid)throw failure(400,'INVALID','请求字段不符合 '+name+'。');return value;
}
export function queryParams(req,name) {
  const params=new URL(req.url,'http://localhost').searchParams,result={};
  for(const [k,v] of params) {
    if(Object.hasOwn(result,k))throw failure(400,'INVALID','不允许重复参数。');
    if(['includeArchived'].includes(k)) {if(!['true','false'].includes(v))throw failure(400,'INVALID','布尔参数须为 true/false。');result[k]=v==='true';}
    else if(['startLine','limit','compact'].includes(k)){if(!/^\d+$/u.test(v))throw failure(400,'INVALID','数字参数无效。');result[k]=Number(v);}
    else result[k]=v;
  }
  return validate(name,result);
}
export async function readBody(req,limit=256*1024) {
  if(Number(req.headers['content-length'])>limit)throw failure(413,'TOO_LARGE','内容太大。');
  const chunks=[];let size=0;
  for await(const chunk of req){if((size+=chunk.length)>limit)throw failure(413,'TOO_LARGE','内容太大。');chunks.push(chunk);}
  return Buffer.concat(chunks);
}
export async function jsonBody(req,limit) {
  if(req.headers['content-type']?.split(';')[0]!=='application/json')throw failure(415,'UNSUPPORTED','请使用 JSON。');
  try {return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await readBody(req,limit)));}
  catch(e){if(e.status)throw e;throw failure(400,'INVALID','请求 JSON 无效。');}
}
export const json=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));};
