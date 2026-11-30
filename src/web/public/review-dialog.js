import { el, button } from './detail-ui.js';
import { fetchReviewSource } from './api-v1.js';
import { renderMarkdown } from './markdown.js';

export function showReviewSource(root, item, signal) {
  const dialog = el('dialog', 'review-dialog');
  dialog.dataset.weeklySource = 'open';
  dialog.setAttribute('aria-label', '记录出处');
  const head = el('div', 'studio-head');
  const close = button('关闭', () => dialog.close(), 'btn btn-ghost is-sm');
  head.append(el('h2', '', item.label), close);
  const key = el('p', 'studio-sub', item.source.key);
  const body = el('div', 'review-source-body', '读取出处中…');
  dialog.append(head, key, body);
  root.append(dialog);
  const request = new AbortController();
  const cleanup = () => { request.abort(); signal?.removeEventListener('abort', cleanup); dialog.remove(); };
  signal?.addEventListener('abort', cleanup, { once: true });
  dialog.addEventListener('close', cleanup, { once: true });
  dialog.showModal();
  fetchReviewSource(item.moduleId, item.source.key, item.source.id ?? null, request.signal).then(data => {
    if(data.question!==undefined) {
      const answer=el('div','md');answer.append(renderMarkdown(data.answer));
      for(const ref of answer.querySelectorAll('button[data-source-ref]')){ref.disabled=true;ref.title='可在模块讨论中打开此引用';}
      body.replaceChildren(el('p','week-question',data.question),answer);
      if(data.truncated)body.append(el('p','studio-sub','长对话已节选'));
    } else body.replaceChildren(el('pre','diff-box',data.text + (data.truncated ? '\n\n〔已节选〕' : '')));
  }).catch(error => {
    if (!request.signal.aborted) body.textContent = error.message || '出处暂不可用';
  });
}
