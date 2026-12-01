import { createServer } from 'node:http';
import { readShell } from '../src/web/shell.js';

export function twoPagePdf() {
  const objects=[
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    ...[6,7].map(id=>`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 180] /Resources << /Font << /F1 5 0 R >> >> /Contents ${id} 0 R >>`),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...[1,2].map(page=>{const text=`BT /F1 10 Tf 14 140 Td (PDF page ${page} original text) Tj ET`;return `<< /Length ${text.length} >>\nstream\n${text}\nendstream`;}),
  ];
  let file='%PDF-1.4\n';
  const offsets=objects.map((object,i)=>{const offset=file.length;file+=`${i+1} 0 obj\n${object}\nendobj\n`;return `${String(offset).padStart(10,'0')} 00000 n \n`;});
  return file+`xref\n0 ${objects.length+1}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${file.length}\n%%EOF\n`;
}

export async function openPdfFixture() {
  const shell=await readShell();
  const script=`import {mountPdfViewer} from '/pdf-viewer.js';
    window.errors=[];window.violations=[];window.selected='';
    addEventListener('error',e=>errors.push(e.message));addEventListener('securitypolicyviolation',e=>violations.push(e.violatedDirective+':'+e.blockedURI));
    window.ctl=new AbortController();window.reader=mountPdfViewer(document.querySelector('#viewer'),{url:'/fixture.pdf',signal:ctl.signal,
    onSelection:text=>window.selected=text,onError:e=>errors.push(e.message)});`;
  const html='<!doctype html><html data-theme="light"><head><meta charset="utf-8"><link rel="stylesheet" href="/styles/tokens.css"><link rel="stylesheet" href="/styles/pdf.css"><link rel="stylesheet" href="/fixture.css"><script type="module" src="/fixture.js"></script></head><body><main id="viewer"></main></body></html>';
  const server=createServer((req,res)=>{
    const found={'/':['text/html',html],'/fixture.js':['text/javascript',script],'/fixture.pdf':['application/pdf',twoPagePdf()],
      '/fixture.css':['text/css','body{margin:0}#viewer{height:100vh;display:flex;flex-direction:column}']}[req.url];
    const bytes=found?.[1] ?? shell(req.url.slice(1));
    const type=found?.[0] ?? ({js:'text/javascript',css:'text/css',ttf:'font/ttf'}[req.url.split('.').at(-1)] || 'application/octet-stream');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'");
    res.writeHead(bytes?200:404,{'Content-Type':type});res.end(bytes || 'Not found');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {url:'http://127.0.0.1:'+server.address().port,close:()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();})};
}
