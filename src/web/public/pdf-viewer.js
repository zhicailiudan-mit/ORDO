import { el } from './detail-ui.js';

let library;
const loadPdf=()=>library ??= import('./vendor/pdf/pdf.js').catch(error=>{library=null;throw error;});

export function mountPdfViewer(root,{url,page=1,signal,state={},onPage,onSelection,onError}) {
  let doc,loading,renderTask,textLayer,run=0,zoom=state.zoom || 'fit',current=page,dead=false;
  let renderTimer;
  const toolbar=el('div','pdf-viewer-toolbar');
  const outline=el('select','field-select pdf-outline');outline.setAttribute('aria-label','PDF 目录');outline.hidden=true;
  const scale=el('select','field-select');scale.setAttribute('aria-label','PDF 缩放');
  for(const [value,label] of [['fit','适合宽度'],['1','100%'],['1.25','125%'],['1.5','150%'],['2','200%']]) {
    const option=el('option','',label);option.value=value;scale.append(option);
  }
  scale.value=zoom;
  const status=el('span','studio-sub','加载 PDF…');status.setAttribute('role','status');
  toolbar.append(outline,scale,status);
  const viewport=el('div','pdf-page-viewport');viewport.tabIndex=0;viewport.setAttribute('aria-label','PDF 当前页，可选取文字');
  root.replaceChildren(toolbar,viewport);

  async function render(number=current) {
    if(!doc || dead)return;
    const seq=++run;
    current=Math.max(1,Math.min(doc.numPages,number));
    renderTask?.cancel();textLayer?.cancel();
    onSelection?.('');onPage?.(current,doc.numPages);state.page=current;
    status.textContent=`第 ${current} / ${doc.numPages} 页`;
    try {
      const pdfPage=await doc.getPage(current);
      if(dead || seq!==run)return;
      const base=pdfPage.getViewport({scale:1});
      const factor=zoom==='fit'?Math.max(.15,(viewport.clientWidth-28)/base.width):Number(zoom);
      const view=pdfPage.getViewport({scale:Math.min(3,factor)});
      const sheet=el('div','pdf-sheet'),canvas=el('canvas'),text=el('div','textLayer');
      sheet.style.width=view.width+'px';sheet.style.height=view.height+'px';
      sheet.style.setProperty('--total-scale-factor',String(view.scale));
      const pixels=Math.min(devicePixelRatio || 1,2,Math.sqrt(16000000/(view.width*view.height)));
      canvas.width=Math.floor(view.width*pixels);canvas.height=Math.floor(view.height*pixels);
      canvas.style.width=view.width+'px';canvas.style.height=view.height+'px';
      sheet.append(canvas,text);viewport.replaceChildren(sheet);
      const task=renderTask=pdfPage.render({canvasContext:canvas.getContext('2d'),viewport:view,transform:[pixels,0,0,pixels,0,0],background:'#ffffff'});
      await task.promise;
      if(dead || seq!==run)return;
      const content=await pdfPage.getTextContent();
      if(dead || seq!==run)return;
      const {TextLayer}=await loadPdf();
      textLayer=new TextLayer({textContentSource:content,container:text,viewport:view});
      await textLayer.render();
      if(!content.items.some(item=>item.str?.trim()))status.textContent+= ' · 此页无可选文字';
      viewport.scrollTop=state.scrollTop || 0;
      root.dataset.pdfPage=String(current);
    } catch(error) {
      if(dead || seq!==run || error.name==='RenderingCancelledException' || error.name==='AbortException')return;
      status.textContent=error.message || '此页未能渲染';onError?.(error);
    }
  }
  function selectText() {
    const selected=window.getSelection();
    if(!selected || !viewport.contains(selected.anchorNode) || !viewport.contains(selected.focusNode))return;
    onSelection?.(selected.toString().trim(),current);
  }
  viewport.addEventListener('mouseup',selectText);viewport.addEventListener('keyup',selectText);
  viewport.addEventListener('touchend',selectText);
  viewport.onscroll=()=>{state.scrollTop=viewport.scrollTop;};
  scale.onchange=()=>{zoom=scale.value;state.zoom=zoom;void render();};
  const observer=new ResizeObserver(()=>{
    clearTimeout(renderTimer);
    if(doc && zoom==='fit')renderTimer=setTimeout(()=>void render(),100);
  });observer.observe(viewport);

  async function init() {
    try {
      const pdf=await loadPdf();if(dead)return;
      pdf.GlobalWorkerOptions.workerSrc='/vendor/pdf/worker.js';
      loading=pdf.getDocument({url,isEvalSupported:false,useWasm:false,disableFontFace:true,
        cMapUrl:'/vendor/pdf/cmaps/',cMapPacked:true,standardFontDataUrl:'/vendor/pdf/standard_fonts/'});
      loading.onPassword=(update,reason)=>{
        const form=el('form','pdf-password'),input=el('input','text-field');input.type='password';input.autocomplete='off';input.setAttribute('aria-label','PDF 密码');
        const submit=el('button','btn btn-ghost',reason===2?'密码不正确，重试':'解锁 PDF');submit.type='submit';form.append(input,submit);
        viewport.replaceChildren(form);form.onsubmit=e=>{e.preventDefault();const value=input.value;input.value='';update(value);};
      };
      doc=await loading.promise;if(dead)return;
      const items=await doc.getOutline();
      const flattened=[];
      function walk(nodes,depth=0) { for(const node of nodes || []) {
        if(flattened.length>=100)break;
        if(node.dest)flattened.push({...node,label:'　'.repeat(Math.min(3,depth))+node.title});walk(node.items,depth+1);
      } }
      walk(items);
      if(flattened.length) {
        const title=el('option','','目录');title.value='';outline.append(title);
        flattened.forEach((item,index)=>{const option=el('option','',item.label);option.value=String(index);outline.append(option);});
        outline.hidden=false;outline.onchange=async()=>{
          const item=flattened[Number(outline.value)];if(!item || outline.value==='')return;
          try {const destination=typeof item.dest==='string'?await doc.getDestination(item.dest):item.dest;
            const target=typeof destination?.[0]==='number'?destination[0]:await doc.getPageIndex(destination[0]);
            state.scrollTop=0;await render(target+1);
          }catch(error){status.textContent='目录定位失败：'+error.message;}
        };
      }
      await render(current);
    } catch(error) {if(!dead){status.textContent=error.message || 'PDF 未能打开';onError?.(error);}}
  }
  function cleanup() {
    dead=true;run++;clearTimeout(renderTimer);observer.disconnect();renderTask?.cancel();textLayer?.cancel();void loading?.destroy().catch(()=>{});
  }
  signal.addEventListener('abort',cleanup,{once:true});void init();
  return {goToPage:page=>{current=page;state.scrollTop=0;void render();},destroy:cleanup};
}
