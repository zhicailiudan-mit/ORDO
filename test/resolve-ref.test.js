import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, link, symlink, readFile } from 'node:fs/promises';
import { join, dirname, relative } from 'node:path';
import { stringify } from 'yaml';
import { fixture } from './v1-fixture.js';
import { resourceId } from '../src/core/resources.js';
import { validate } from '../src/web/request-guards.js';

async function sources({ root, workspace, request }) {
  await request('/api/modules', 'POST', { id: 'reading', name: '阅读', recipe: 'reading' });
  const repo = join(root, 'repo'), pdf = join(root, 'paper.pdf');
  await mkdir(join(repo, 'kernel'), { recursive: true });
  await writeFile(join(repo, 'kernel/bio.c'), 'int main() {\n  return 0;\n}\n');
  await writeFile(join(repo, 'proc.c'), 'void proc(void);\n');
  await writeFile(pdf, '%PDF-1.7\n% local fixture\n');
  const manifest = join(workspace, 'modules/reading/module.yaml');
  await writeFile(manifest, stringify({ name: '阅读', recipe: 'reading', engine: null,
    resources: { xv6: repo, article: pdf }, resourceMeta: { article: { label: '论文', kind: 'file' } } }));
  return { repo, pdf, manifest, resolve: (ref, cookie) => request('/api/modules/reading/resolve-ref?ref=' + encodeURIComponent(ref), 'GET', undefined, cookie) };
}

test('本机引用定位目录 C 行列/范围与单文件 PDF 页，不调进程、不改磁盘', () => fixture(async context => {
  const { manifest, resolve } = await sources(context), before = await readFile(manifest, 'utf8');
  let result = await resolve('xv6:kernel/bio.c:95:7');
  assert.equal(result.status, 200); validate('ResolvedRef', result.data);
  assert.deepEqual(result.data, { kind: 'text', resourceId: resourceId('xv6'), entry: 'kernel/bio.c',
    label: 'xv6 · kernel/bio.c', line: 95, endLine: null, page: null });
  result = await resolve('proc.c#L42-L55'); assert.equal(result.status, 200);
  assert.equal(result.data.line, 42); assert.equal(result.data.endLine, 55);
  assert.equal((await resolve('xv6:kernel\\bio.c:8')).data.entry, 'kernel/bio.c');
  for (const ref of ['paper.pdf#page=12', 'article#page=12', 'article:paper.pdf#page=12']) {
    result = await resolve(ref); assert.equal(result.status, 200);
    assert.deepEqual(result.data, { kind: 'pdf', resourceId: resourceId('article'), entry: '', label: '论文', line: null, endLine: null, page: 12 });
  }
  assert.equal(await readFile(manifest, 'utf8'), before);
}));

test('存量模块相对资料指针沿 module.yaml 所在目录解释，定位与后续阅读同源', () => fixture(async context => {
  const { repo, manifest, resolve } = await sources(context);
  await writeFile(manifest, stringify({ name: '阅读', engine: null, resources: { xv6: relative(dirname(manifest), repo) } }));
  const target = await resolve('xv6:kernel/bio.c:2'); assert.equal(target.status, 200);
  const read = await context.request('/api/modules/reading/resources/' + target.data.resourceId + '/text?entry=' + encodeURIComponent(target.data.entry));
  assert.equal(read.status, 200); assert.equal(read.data.lines[1], '  return 0;');
}));

test('越界、链接、私域及未知/歧义引用均不泄路径，手机和速记不能借定位扩权', () => fixture(async context => {
  const { root, workspace, phone, web, request } = context;
  const { repo, manifest, resolve } = await sources(context);
  for (const ref of ['xv6:../paper.pdf#page=1', 'xv6:kernel/../../paper.pdf', 'xv6:kernel/../proc.c:1',
    'xv6:kernel/%2e%2e/proc.c', 'C:/private/file.c:2', 'file:///C:/private/file.c', 'https://example.com/a.c:2',
    'missing.c:1', 'proc.c#L55-L42', 'paper.pdf#page=0', 'kernel/bio.c#page=2', 'proc.c:0']) {
    const result = await resolve(ref); assert.equal(result.status, 404, ref);
    assert.equal(result.data.code, 'NOT_FOUND'); assert.doesNotMatch(JSON.stringify(result.data), /C:\/private|file\.c/u);
  }
  assert.equal((await resolve('proc.c:1', phone)).status, 403);
  const ticket = new URL(web.captureURL()).hash.slice(1);
  const login = await fetch(web.url + '/api/desktop-login', { method: 'POST', headers: { Origin: web.url, 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket }) });
  assert.equal((await resolve('proc.c:1', login.headers.get('set-cookie').split(';')[0])).status, 403);
  const privateRoot = join(workspace, 'modules/private'); await mkdir(privateRoot);
  await writeFile(join(privateRoot, 'module.yaml'), 'name: SECRET_PRIVATE\nprivate: true\nengine: null\n');
  await writeFile(join(privateRoot, 'state.md'), 'STATUS: SECRET_STATE\n');
  await writeFile(join(privateRoot, 'secret.c'), 'SECRET_BODY');
  await link(join(privateRoot, 'secret.c'), join(repo, 'stolen.c'));
  assert.equal((await resolve('stolen.c:1')).status, 404);
  if (process.platform === 'win32') {
    await symlink(privateRoot, join(repo, 'escape'), 'junction');
    assert.equal((await resolve('escape/secret.c:1')).status, 404);
  }
  const privateReply = await request('/api/modules/private/resolve-ref?ref=secret.c');
  assert.equal(privateReply.status, 404); assert.doesNotMatch(JSON.stringify(privateReply.data), /SECRET/u);
  await writeFile(manifest, stringify({ name: '阅读', engine: null, resources: { stolen: privateRoot } }));
  assert.equal((await resolve('stolen:secret.c:1')).status, 404);
  const second = join(root, 'second'); await mkdir(second); await writeFile(join(second, 'proc.c'), 'another file');
  await writeFile(manifest, stringify({ name: '阅读', engine: null, resources: { xv6: repo, other: second } }));
  assert.equal((await resolve('proc.c:1')).status, 404);
  assert.equal((await resolve('other:proc.c:1')).status, 200);
}));

test('引用解析复用 query 与考核门禁，不能在闭卷中取参考定位', () => fixture(async context => {
  const { workspace, p, request } = context; await sources(context);
  assert.equal((await request('/api/modules/reading/resolve-ref?ref=proc.c&ref=proc.c')).status, 400);
  await mkdir(join(workspace, 'global/skills'), { recursive: true });
  await writeFile(join(workspace, 'global/skills/active-gate.md'), '闭卷门禁');
  await p.refreshWorkspace(); await p.submit('/use reading'); await p.submit('/exam');
  assert.equal((await request('/api/modules/reading/resolve-ref?ref=proc.c')).status, 409);
}));
