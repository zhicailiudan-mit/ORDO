import { createServer } from 'node:http';
import { readShell } from '../src/web/shell.js';

const html = `<!doctype html><html data-theme="dark"><head><meta charset="utf-8"><title>ORDO local editor acceptance</title>
<link rel="stylesheet" href="/fixture.css"><script type="module" src="/fixture.js"></script></head><body>
<header><h1>ORDO · Local editor</h1><p>Offline code reader · asset editor · revision comparison</p></header>
<main><section><h2>Source · kernel/bio.c</h2><div id="reader"></div><output id="selection">Select source text</output></section>
<section><h2>My Markdown asset</h2><div id="editor"></div><output id="changed">No user edit</output></section></main>
<section class="comparison"><h2>Before / after <button id="layout">Unified / split</button></h2><div id="merge"></div></section></body></html>`;
const css = `body{margin:0;padding:28px;background:#0f0f0e;color:#eeece6;font:14px system-ui}h1{font-size:26px;margin:0}header p,output{color:#85837b}main{display:grid;grid-template-columns:1fr 1fr;gap:22px}h2{font-size:14px;font-weight:500;color:#cfae78}#reader,#editor{height:280px;border:1px solid #272724}output{display:block;margin-top:8px;font-size:12px}.comparison{margin-top:24px}#merge{height:160px;border:1px solid #272724}button{float:right;background:#201f1c;color:#cfae78;border:1px solid #3a3934;padding:5px 10px}`;
const script = String.raw`
import {createCodeViewer,createCodeEditor,createMergeViewer} from '/vendor/codemirror.js';
window.cmFactories={createCodeViewer,createCodeEditor,createMergeViewer};
window.violations=[];window.errors=[];
addEventListener('securitypolicyviolation',e=>violations.push({directive:e.violatedDirective,uri:e.blockedURI,source:e.sourceFile,line:e.lineNumber}));
addEventListener('error',e=>errors.push(e.message));
const doc=['int main(void) {','  return 0;','}',...Array.from({length:120},(_,i)=>'int line_'+i+' = '+i+';')].join('\n');
window.editChanges=[];
window.reader=createCodeViewer(document.querySelector('#reader'),{doc,filename:'kernel/bio.c',startLine:90,highlightLines:[125,127],dark:true,
  onSelection:value=>{window.selected=value;document.querySelector('#selection').textContent=value.fromLine+':'+value.fromColumn+' → '+value.toLine+':'+value.toColumn;}});
window.editor=createCodeEditor(document.querySelector('#editor'),{doc:'# A note\n\n',filename:'memory.md',dark:false,placeholder:'Write your judgment',
  onChange:value=>{editChanges.push(value);document.querySelector('#changed').textContent='Local change · '+value.length+' characters';}});
window.merge=createMergeViewer(document.querySelector('#merge'),{before:'const value = 1;\n',after:'const value = 2;\n',filename:'method.js',dark:true});
document.querySelector('#layout').onclick=()=>merge.setLayout(merge.layout==='split'?'unified':'split');
window.ready=true;
`;

export async function openCodeMirrorFixture() {
  const shell = await readShell();
  const server = createServer((req, res) => {
    const found = { '/': ['text/html', html], '/fixture.css': ['text/css', css], '/fixture.js': ['text/javascript', script],
      '/vendor/codemirror.js': ['text/javascript', shell('vendor/codemirror.js')] }[req.url];
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'none'; worker-src 'none'; img-src 'none'");
    res.setHeader('Cache-Control', 'no-store');
    res.writeHead(found ? 200 : 404, { 'Content-Type': found?.[0] ?? 'text/plain' }); res.end(found?.[1] ?? 'Not found');
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return { url: 'http://127.0.0.1:' + server.address().port,
    close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }) };
}
