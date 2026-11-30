import {randomBytes} from 'node:crypto';
import {failure} from './cas-store.js';
export function ephemeralTokens() {
  const entries=new Map();
  function issue(binding,data) {
    const token=randomBytes(24).toString('base64url'), expires=Date.now()+300000;
    for(const [k,v] of entries)if(v.expires<Date.now())entries.delete(k);
    if(entries.size>=2048)throw failure(429,'RATE_LIMIT','短期操作过多。');
    entries.set(token,{binding:JSON.stringify(binding),data,expires});
    return {token,expiresAt:new Date(expires).toISOString()};
  }
  function consume(token,binding) {
    const entry=entries.get(token);entries.delete(token);
    if(!entry||entry.expires<Date.now()||entry.binding!==JSON.stringify(binding))throw failure(409,'STALE','操作预览已失效，请重新选择。');
    return entry.data;
  }
  return {issue,consume};
}
