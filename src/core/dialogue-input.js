export function attachmentPrompt(text, attachments) {
  const files = attachments.filter(({ type }) => type !== 'image');
  if (!files.length) return text;
  return '[本轮本地文件附件]\n' + JSON.stringify(files) +
    (files.some(({ type }) => type === 'doc') ? '\nPDF/PPT 只读取用户所问的页码或章节，先定位相关部分，不全量展开。' : '') +
    '\n\n' + text;
}
