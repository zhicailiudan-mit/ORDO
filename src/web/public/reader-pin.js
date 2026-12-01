import { isLocalDesktopOrigin } from './auth-ui.js';
import { el } from './detail-ui.js';
import { renderTextDocument } from './reader-text.js';
import { renderPdfDoc } from './reader-pdf.js';

export function renderPinnedSource(container, pin, { onClear, onJumpReader, onInsertDraft, onExternalOpen, getCloseRevision, onSendExcerpt, onNoteCreated, showToast } = {}) {
  container.textContent = '';
  if (!pin) {
    container.append(el('p', 'basis-empty', '还没有固定的对照资料'));
    return () => {};
  }
  const ctl = new AbortController();
  pin.position ??= {};

  const head = el('div', 'studio-head');
  const titleWrap = el('div');
  titleWrap.append(el('h2', '', pin.label || '对照资料'));
  const rangeText = pin.kind === 'pdf'
    ? `PDF · 第 ${pin.page || 1} 页`
    : (Array.isArray(pin.highlightLines)
      ? `定位第 ${pin.highlightLines[0]}${pin.highlightLines[1] !== pin.highlightLines[0] ? '–' + pin.highlightLines[1] : ''} 行`
      : (pin.startLine ? `第 ${pin.startLine} 行起` : '文本节选'));
  const positionLabel=el('p','studio-sub',rangeText);titleWrap.append(positionLabel);
  head.append(titleWrap);

  const bar = el('div', 'studio-bar');
  if (onJumpReader) {
    const jb = el('button', 'ghost-btn', '专注阅读'); jb.type = 'button'; jb.dataset.pinAction = 'jump-reader';
    jb.onclick = () => onJumpReader({...pin,...pin.position});
    bar.append(jb);
  }
  if (pin.rawRef && onInsertDraft) {
    const ib = el('button', 'ghost-btn', '插入草稿'); ib.type = 'button'; ib.dataset.pinAction = 'insert-draft';
    ib.onclick = () => onInsertDraft(pin.rawRef);
    bar.append(ib);
  }
  if (pin.rawRef && isLocalDesktopOrigin() && onExternalOpen) {
    const eb = el('button', 'ghost-btn', '外部打开'); eb.type = 'button'; eb.dataset.pinAction = 'external-open';
    eb.onclick = () => onExternalOpen(pin.rawRef);
    bar.append(eb);
  }
  const cb = el('button', 'ghost-btn', '取消固定'); cb.type = 'button';
  cb.onclick = () => onClear?.();
  bar.append(cb);
  container.append(head, bar);

  const host = el('div', 'pinned-document');
  container.append(host);
  const common={moduleId:pin.moduleId,entry:pin.entry || '',state:pin.position,getCloseRevision,onSendExcerpt,onNoteCreated,showToast};
  if(pin.kind==='pdf') {
    const cleanup=renderPdfDoc(host,{...common,res:{id:pin.resourceId},targetName:pin.label,page:pin.position.page || pin.page || 1,
      signal:ctl.signal,isCurrent:()=>!ctl.signal.aborted,onState:position=>{
        Object.assign(pin.position,position);positionLabel.textContent=`PDF · 第 ${position.page} 页`;
      }});
    return ()=>{cleanup();ctl.abort();};
  }
  const cleanup=renderTextDocument(host,{...common,resourceId:pin.resourceId,filename:pin.filename || pin.entry || pin.label,
    startLine:pin.position.startLine || pin.startLine || 1,highlightLines:pin.position.highlightLines || pin.highlightLines,compact:true,
    onState:position=>{positionLabel.textContent=position.highlightLines?`定位第 ${position.highlightLines[0]} 行`:`第 ${position.startLine} 行起`;}});
  return ()=>{ctl.abort();cleanup();};
}
