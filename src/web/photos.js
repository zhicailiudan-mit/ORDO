import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cacheDirectory, cleanupScreenshots } from '../adapters/windows-clipboard.js';
import { invalid } from './bridge.js';

export const photoLimit = 12 * 1024 * 1024;
function extension(buf, type) {
  if (type === 'image/jpeg' && buf.subarray(0, 3).equals(Buffer.from([255,216,255]))) return 'jpg';
  if (type === 'image/png' && buf.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'png';
  if (type === 'image/gif' && /^GIF8[79]a$/.test(buf.toString('ascii',0,6))) return 'gif';
  if (type === 'image/webp' && buf.toString('ascii',0,4) === 'RIFF' && buf.toString('ascii',8,12) === 'WEBP') return 'webp';
  throw invalid(415,'请使用 JPEG、PNG、GIF 或 WebP 图片。');
}
export async function openPhotos(workspace) {
  await cleanupScreenshots(workspace);
  const images = new Map();
  async function drop(id) {
    const entry = images.get(id);
    if (!entry) return;
    images.delete(id); clearTimeout(entry.timer);
    await rm(entry.path,{force:true});
  }
  return {
    get pending() { return images.size > 0; },
    async add(buf,type,owner) {
      if (images.size >= 8) throw invalid(429,'待发送图片太多，请先发送或稍后重试。');
      const ext = extension(buf,type);
      const root = await cacheDirectory(workspace,true);
      const id = randomUUID(), path = join(root,'phone-' + id + '.' + ext);
      const timer = setTimeout(() => void drop(id).catch(()=>{}), 15 * 60000).unref();
      images.set(id,{path,owner,timer});
      try { await writeFile(path,buf,{flag:'wx',mode:0o600}); }
      catch (err) { await drop(id); throw err; }
      return id;
    },
    get(id,owner) {
      const entry = images.get(id);
      if (!entry || entry.owner !== owner || entry.sent) throw invalid(400,'照片已过期，请重新选择。');
      return entry.path;
    },
    consume(id,done) {
      const e = images.get(id);
      clearTimeout(e.timer); e.sent = true;
      void Promise.resolve(done).finally(()=>drop(id)).catch(()=>{});
    },
    async close() {
      await Promise.all([...images.keys()].map(drop));
    },
  };
}
