import { app, BrowserWindow } from 'electron';
import assert from 'node:assert/strict';
import { openPdfFixture } from './pdf-fixture.js';

app.setPath('userData',process.argv[2]);app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{
  let fixture,window;
  try {
    fixture=await openPdfFixture();
    window=new BrowserWindow({width:960,height:900,show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
    const external=[];
    window.webContents.session.webRequest.onBeforeRequest((request,respond)=>{
      if(!request.url.startsWith(fixture.url+'/'))external.push(request.url);
      respond({cancel:!request.url.startsWith(fixture.url+'/')});
    });
    await window.loadURL(fixture.url);
    const wait=async number=>window.webContents.executeJavaScript(`new Promise((resolve,reject)=>{
      const deadline=Date.now()+12000,timer=setInterval(()=>{
        if(document.querySelector('#viewer')?.dataset.pdfPage===${JSON.stringify(String(number))} && document.querySelector('[data-pdf-page-number="${number}"][data-rendered] .textLayer span')){clearInterval(timer);resolve();}
        else if(Date.now()>deadline){clearInterval(timer);reject(Error(JSON.stringify({text:document.body.innerText,errors:window.errors,violations:window.violations})));}
      },30);
    })`);
    await wait(1);
    await window.webContents.executeJavaScript('reader.goToPage(2)');await wait(2);
    await window.webContents.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    assert.equal(await window.webContents.executeJavaScript('document.querySelector("#viewer").dataset.pdfPage'), '2', '横版末页无法顶齐视口时，页码仍应正确');
    const result=await window.webContents.executeJavaScript(`(()=>{
      const node=document.querySelector('[data-pdf-page-number="2"] .textLayer span'),range=document.createRange();range.selectNodeContents(node);
      const selection=getSelection();selection.removeAllRanges();selection.addRange(range);node.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
      return {text:window.selected,errors:window.errors,violations:window.violations,canvas:document.querySelector('canvas').toDataURL().length};
    })()`);
    assert.deepEqual(result.errors,[]);assert.deepEqual(result.violations,[]);assert.deepEqual(external,[]);
    assert.equal(result.text,'PDF page 2 original text');assert.ok(result.canvas>1000);
    console.log('PDF_NATIVE_OK');
  }catch(error){console.error(error);process.exitCode=1;}
  finally{window?.destroy();await fixture?.close();app.exit(process.exitCode ?? 0);}
});
