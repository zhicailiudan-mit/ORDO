import { readdir, readFile } from 'node:fs/promises';

// Keep one version of the public shell with the host that speaks its protocol.
// Reading and writing modules, conversations and API responses never go through here.
export async function readShell(root = new URL('./public/',import.meta.url)) {
  const files = new Map();
  async function collect(dir,prefix) {
    for (const file of await readdir(dir,{withFileTypes:true})) {
      const {name} = file, path = prefix + name;
      if (file.isDirectory() && /^[\w-]+$/u.test(name)) {
        await collect(new URL(name+'/',dir),path+'/');
      } else if (file.isFile() && /^[\w-]+\.(html|css|js|svg|png|webmanifest)$/u.test(name)) {
        files.set(path,await readFile(new URL(name,dir)));
      }
    }
  }
  await collect(root,'');
  if (!files.has('index.html')) throw Error('工作台入口缺失，无法启动。');
  return path=>files.get(path);
}
