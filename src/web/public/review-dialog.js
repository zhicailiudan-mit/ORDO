import { el, button } from './detail-ui.js';
import { fetchReviewSource } from './api-v1.js';

export function showReviewSource(root, item, signal) {
  const dialog = el('dialog', 'review-dialog');
  dialog.dataset.weeklySource = 'open';
  dialog.setAttribute('aria-label', '记录出处');
  const head = el('div', 'studio-head');
  const close = button('关闭', () => dialog.close(), 'btn btn-ghost is-sm');
  head.append(el('h2', '', item.label), close);
  const key = el('p', 'studio-sub', item.source.key);
  const body = el('pre', 'diff-box', '读取出处中…');
  dialog.append(head, key, body);
  root.append(dialog);
  const request = new AbortController();
  const cleanup = () => { request.abort(); signal?.removeEventListener('abort', cleanup); dialog.remove(); };
  signal?.addEventListener('abort', cleanup, { once: true });
  dialog.addEventListener('close', cleanup, { once: true });
  dialog.showModal();
  fetchReviewSource(item.moduleId, item.source.key, item.source.id ?? null, request.signal).then(data => {
    body.textContent = data.text + (data.truncated ? '\n\n〔已节选〕' : '');
  }).catch(error => {
    if (!request.signal.aborted) body.textContent = error.message || '出处暂不可用';
  });
}
