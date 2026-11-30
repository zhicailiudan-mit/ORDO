import { readdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { resolve, sep } from 'node:path';
import { ORDO_VERSION } from '../core/version.js';

// Keep one version of the public shell with the host that speaks its protocol.
// Reading and writing modules, conversations and API responses never go through here.
export async function readShell(root = new URL('./public/',import.meta.url)) {
  if (!(root instanceof URL)) root = pathToFileURL(resolve(root) + sep);
  const files = new Map();
  async function collect(dir,prefix) {
    for (const file of await readdir(dir,{withFileTypes:true})) {
      const {name} = file, path = prefix + name;
      if (file.isDirectory()) {
        await collect(new URL(name+'/',dir),path+'/');
      } else if (file.isFile() && (/^[\w.-]+\.(?:html|css|js|svg|png|webmanifest|ico|jpg|jpeg|webp|gif|woff2?|ttf|otf|pfb|bcmap|txt)$/u.test(name) || /^LICENSE(?:_[A-Z]+)?$/u.test(name))) {
        files.set(path,await readFile(new URL(name,dir)));
      }
    }
  }
  await collect(root,'');
  if (!files.has('index.html')) throw Error('工作台入口缺失，无法启动。');
  const paths = [...files.keys()].sort(), hash = createHash('sha256').update(ORDO_VERSION);
  for (const path of paths) hash.update('\0' + path + '\0').update(files.get(path));
  const cache = `ordo-shell-${ORDO_VERSION}-${hash.digest('hex').slice(0,8)}`;
  files.set('index.html', Buffer.from(files.get('index.html').toString('utf8')
    .replace('content="__ORDO_SHELL_CACHE__"', `content="${cache}"`)));
  const assets = ['/', ...paths.filter(path => !['sw.js','desktop-login.js'].includes(path)).map(path => '/' + path)];
  if (files.has('sw.js')) files.set('sw.js', Buffer.from(files.get('sw.js').toString('utf8')
    .replace("'__ORDO_SHELL_CACHE__'", JSON.stringify(cache))
    .replace("['__ORDO_SHELL_ASSETS__']", JSON.stringify(assets))));
  return Object.assign(path=>files.get(path), { build: cache });
}
