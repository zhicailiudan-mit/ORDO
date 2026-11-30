import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile,readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture} from './v1-fixture.js';
import {validate} from '../src/web/request-guards.js';
test('脱敏预览等于导出全部字节；只导入新模块，离线/暂停/方法默认停用',()=>fixture(async({root,workspace,web,desktop,request})=>{
  const m=(await request('/api/modules','POST',{id:'reading',name:'阅读',recipe:'reading'})).data;
  await writeFile(join(workspace,'modules/reading/memory.md'),'普通知识\n来源 C:/Users/example/private.md\n');
  await mkdir(join(workspace,'modules/reading/skills'));await writeFile(join(workspace,'modules/reading/skills/method.md'),'# 本地方法\n');
  const out=join(root,'exports');await mkdir(out);const owner=desktop.split('=')[1];
  const picked=await web.issuePick(owner,'export','reading',out);
  const preview=await request('/api/modules/reading/export-preview','POST',{expectedVersion:m.version,pickToken:picked.pickToken});assert.equal(preview.status,200);validate('ExportPreview',preview.data);
  assert.doesNotMatch(JSON.stringify(preview.data),/C:\/Users/u);
  const result=await request('/api/modules/reading/export','POST',{previewToken:preview.data.previewToken});assert.equal(result.status,201);
  for(const f of preview.data.files)assert.equal(await readFile(join(out,result.data.folderName,f.path),'utf8'),f.content);
  assert.equal((await request('/api/modules/reading/export','POST',{previewToken:preview.data.previewToken})).status,409);
  const selected=await web.issuePick(owner,'import',null,join(out,result.data.folderName));
  const incoming=await request('/api/import-preview','POST',{pickToken:selected.pickToken,newId:'imported',name:'导入阅读'});assert.equal(incoming.status,200);
  const imported=await request('/api/import','POST',{previewToken:incoming.data.previewToken});assert.equal(imported.status,201);validate('ModuleDetail',imported.data);
  assert.equal(imported.data.engine,null);assert.equal(imported.data.evolvePaused,true);
  const inventory=await request('/api/assets?scope=module&moduleId=imported');assert.equal(inventory.data.items.find(a=>a.key==='skills/method.md').enabled,false);
}));

test('包预览绑定正本及目录快照，漂移不发布；导入拒绝未声明文件和改后确认', () => fixture(async ({ root, workspace, web, desktop, request }) => {
  const module = (await request('/api/modules', 'POST', { id: 'reading', name: '阅读', recipe: 'reading' })).data;
  const destination = join(root, 'exports'); await mkdir(destination);
  const owner = desktop.split('=')[1];
  const previewExport = async () => {
    const selected = await web.issuePick(owner, 'export', module.id, destination);
    return request('/api/modules/reading/export-preview', 'POST', { expectedVersion: module.version, pickToken: selected.pickToken });
  };
  const old = await previewExport(); assert.equal(old.status, 200);
  await writeFile(join(workspace, 'modules/reading/memory.md'), '预览后新增的正本\n');
  assert.equal((await request('/api/modules/reading/export', 'POST', { previewToken: old.data.previewToken })).status, 409);
  assert.deepEqual(await readdir(destination), []);
  const fresh = await previewExport();
  const output = await request('/api/modules/reading/export', 'POST', { previewToken: fresh.data.previewToken });
  assert.equal(output.status, 201);
  const directory = join(destination, output.data.folderName);
  const previewImport = async () => {
    const selected = await web.issuePick(owner, 'import', null, directory);
    return request('/api/import-preview', 'POST', { pickToken: selected.pickToken, newId: 'copied', name: '导入' });
  };
  const incoming = await previewImport(); assert.equal(incoming.status, 200);
  await writeFile(join(directory, 'unexpected.txt'), '清单外内容');
  assert.equal((await request('/api/import', 'POST', { previewToken: incoming.data.previewToken })).status, 409);
  assert.equal((await previewImport()).status, 400);
  assert.ok(!(await readdir(join(workspace, 'modules'))).includes('copied'));
}));
