import { uid } from './api.js';
import { createNote, listNotes, pdfResourceUrl, previewExcerpt } from './api-v1.js';
import { button, el } from './detail-ui.js';
import { mountPdfViewer } from './pdf-viewer.js';

const pageNumber = value => Math.max(1, Math.trunc(Number(value)) || 1);

export function renderPdfDoc(root, {
  moduleId, res, entry, targetName, page, signal, isCurrent,
  getCloseRevision, onSendExcerpt, onPinSource, onNoteCreated, showToast, state = {}, onState,
}) {
  const local=new AbortController();
  const cleanup=()=>local.abort();signal.addEventListener('abort',cleanup,{once:true});
  const currentDocument=()=>!local.signal.aborted && isCurrent();
  let currentPage = pageNumber(page);
  let version = null;
  let loadedVersion = null;
  let pending = false;
  const bar = el('div', 'reader-doc-bar');
  const path = el('span', 'reader-doc-path', targetName); path.title = targetName;
  const index = el('input', 'text-field reader-pdf-page');
  index.type = 'number'; index.min = '1'; index.value = String(currentPage);
  index.setAttribute('aria-label', 'PDF 页码');
  const jump = el('form', 'reader-pdf-jump');
  const go = el('button', 'ghost-btn', '跳页'); go.type = 'submit';
  jump.append(index, go);
  const pin = button('钉到右栏对照', () => {
    onPinSource?.({ moduleId, resourceId: res.id, label: targetName, kind: 'pdf', entry, page: currentPage });
  }, 'ghost-btn');
  const prev=button('上一页',()=>changePage(currentPage-1),'ghost-btn reader-pdf-prev');
  const next=button('下一页',()=>changePage(currentPage+1),'ghost-btn');
  bar.append(path, prev, jump, next);
  if(onPinSource)bar.append(pin);

  const frame = el('div', 'pdf-stage reader-pdf-frame');
  const tray = el('div', 'excerpt-tray reader-pdf-tray');
  const quote = el('textarea', 'text-field reader-pdf-quote'); quote.rows=2;quote.setAttribute('aria-label', '摘录原文');
  const judgment = el('textarea', 'text-field reader-judgment');judgment.rows=2;
  judgment.setAttribute('aria-label', '我的判断'); judgment.placeholder = '我的判断';
  const row = el('div', 'excerpt-tray-row');
  const ask = button('用这段问', () => submit(true), 'btn btn-brass is-sm');
  const save = button('摘到笔记', () => submit(false), 'btn btn-ghost is-sm');
  const status = el('div', 'reader-pdf-status'); status.setAttribute('role', 'status');
  row.append(quote, judgment, ask, save);
  tray.append(row, status);
  const help=el('details','reader-pdf-help');
  help.append(el('summary','','摘录与原文'),el('p','','选中文字自动带入当前页码。扫描件无文字层时可手填；原句和本人的判断分别保存，不做自动 OCR。'));
  tray.append(help);
  root.replaceChildren(bar, frame, tray);

  function showPage() {
    index.value = String(currentPage);
    quote.placeholder = `第 ${currentPage} 页原句`;
    const draft=state.pages?.[currentPage];
    quote.value=draft?.quote || '';judgment.value=draft?.judgment || '';
    version=draft?.quote?draft.sourceVersion || loadedVersion:loadedVersion;
    prev.disabled=currentPage===1;
    onState?.({page:currentPage});
  }
  function remember() {
    state.pages ??= {};
    state.pages[currentPage]={quote:quote.value,judgment:judgment.value,sourceVersion:version};
    state.page=currentPage;onState?.({page:currentPage});
  }
  function changePage(value) {
    const target=pageNumber(value);if(target===currentPage)return;
    remember();currentPage=target;showPage();sync();viewer.goToPage(target);
  }
  jump.onsubmit = e => {
    e.preventDefault();
    const target = pageNumber(index.value);
    if (target === currentPage) return;
    changePage(target);
  };
  function sync() {
    const changed=version && loadedVersion && version!==loadedVersion;
    ask.disabled = save.disabled = !version || !loadedVersion || changed || pending || !quote.value.trim();
    if(changed){status.dataset.stale='true';status.textContent='原文件已变化，摘录草稿保留；请重新选择或核对原句。';}
    else if(status.dataset.stale){delete status.dataset.stale;status.textContent='';}
  }
  quote.oninput = () => {version=loadedVersion;remember();sync();};judgment.oninput=remember;
  showPage(); sync();
  const viewer=mountPdfViewer(frame,{url:pdfResourceUrl(moduleId,res.id,entry,0),page:currentPage,signal:local.signal,state,
    onPage:(number,total)=>{
      if(number!==currentPage){remember();currentPage=number;showPage();sync();}
      index.max=String(total);next.disabled=currentPage>=total;prev.disabled=currentPage<=1;
      frame.dataset.page=String(currentPage);
    },
    onSelection:(text,number)=>{
      if(text && number===currentPage){quote.value=text;version=loadedVersion;remember();sync();}
    },
    onError:()=>{
      if(frame.querySelector('[data-pdf-native]'))return;
      const native=button('改用系统阅读器',()=>{
        viewer.destroy();
        const fallback=el('iframe','pdf-frame');fallback.title=targetName;fallback.src=pdfResourceUrl(moduleId,res.id,entry,currentPage);
        frame.replaceChildren(fallback);
        status.textContent='系统阅读器内的翻页不回传，请按上方页码手动摘录。';
      },'ghost-btn');native.dataset.pdfNative='true';frame.prepend(native);
    },
  });

  async function readVersion() {
    status.replaceChildren();
    try {
      const resp = await fetch(pdfResourceUrl(moduleId, res.id, entry, 0), { headers: { Range: 'bytes=0-0' }, signal:local.signal });
      const etag = resp.headers.get('etag');
      void resp.body?.cancel().catch(() => {});
      if (!currentDocument()) return;
      if (!resp.ok || !etag) throw Error('无法读取 PDF 版本');
      loadedVersion=etag.replaceAll('"','');version=state.pages?.[currentPage]?.sourceVersion || loadedVersion;
      sync();
    } catch {
      if (!currentDocument()) return;
      status.append(el('span', 'studio-sub', '暂不能保存摘录'), button('重试', readVersion, 'ghost-btn'));
    }
  }

  async function submit(asking) {
    if (!version || pending || !quote.value.trim()) return;
    const selected = quote.value.trim(), own = judgment.value.trim();
    const anchor = { kind: 'pdf', resourceId: res.id, entry, sourceVersion: version, page: currentPage };
    pending = true; sync();
    try {
      if (asking) {
        const closeRevision = await getCloseRevision?.(moduleId);
        const p = await previewExcerpt(moduleId, { closeRevision, anchor, quote: selected });
        if (currentDocument()) onSendExcerpt?.({ token: p.excerptToken, label: p.sourceLabel || `${targetName} p.${anchor.page}`, quote: p.quote || selected, moduleId });
      } else {
        const cur = await listNotes(moduleId, local.signal);
        await createNote(moduleId, { expectedVersion: cur.version, id: uid(), anchor, quote: selected, judgment: own });
        if (!currentDocument()) return;
        if (anchor.page === currentPage && selected === quote.value.trim() && own === judgment.value.trim()) {
          quote.value = ''; judgment.value = '';
          remember();
        }
        showToast?.('已摘录到「我的笔记」'); onNoteCreated?.();
      }
    } catch (e) {
      if (currentDocument()) showToast?.(e.message || '未能保存摘录');
    } finally { pending = false; sync(); }
  }
  void readVersion();
  return ()=>{remember();signal.removeEventListener('abort',cleanup);cleanup();};
}
