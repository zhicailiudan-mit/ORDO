import { filterHygieneReply } from './hygiene.js';
import { turnInterrupted } from '../adapters/codex-session.js';

function attachmentPrompt(text, attachments) {
  const files = attachments.filter(({ type }) => type !== 'image');
  if (!files.length) return text;
  return '[本轮本地文件附件]\n' + JSON.stringify(files) +
    (files.some(({ type }) => type === 'doc') ? '\nPDF/PPT 只读取用户所问的页码或章节，先定位相关部分，不全量展开。' : '') +
    '\n\n' + text;
}

export function createDialogue({ directory, context, connect }) {
  const transcript = [];
  const signaled = new Set();
  let session;
  let sentContext;
  let closed = false;

  async function getSession() {
    if (closed) return undefined;
    if (session) {
      if (context !== sentContext) {
        await session.refreshContext(context);
        sentContext = context;
      }
      return session;
    }
    const opened = await connect({ directory, context });
    if (closed) {
      await opened.close();
      return undefined;
    }
    session = opened;
    sentContext = context;
    return session;
  }

  return {
    transcript,
    signaled,
    getSession,
    updateContext(next) { context = next; },
    async speak(text, onReply, attachments = []) {
      transcript.push({ role: 'user', text, ...(attachments.length && { attachments }) });
      let stream = '';
      try {
        const active = await getSession();
        if (!active) return null;
        const images = attachments.filter(({ type }) => type === 'image').map(({ path }) => path);
        const final = await active.send(attachmentPrompt(text, attachments), (chunk) => {
          if (!closed) {
            stream += chunk;
            onReply(filterHygieneReply(stream, true).text);
          }
        }, images.length ? { images } : undefined);
        if (closed) return null;
        const visible = filterHygieneReply(stream || final || '').text;
        if (visible) transcript.push({ role: 'assistant', text: visible });
        const { flags, reopens, progress } = filterHygieneReply(typeof final === 'string' ? final : '');
        return { text: visible, flags, reopens, progress };
      } catch (error) {
        if (!closed) {
          const visible = filterHygieneReply(stream, true).text;
          if (visible) transcript.push({ role: 'assistant', text: visible, interrupted: true });
          if (error.code !== turnInterrupted) {
            const failed = session;
            session = undefined;
            if (failed) await failed.close();
          }
        }
        throw error;
      }
    },
    async close() {
      closed = true;
      transcript.length = 0;
      signaled.clear();
      const previous = session;
      session = undefined;
      if (previous) await previous.close();
    },
  };
}
