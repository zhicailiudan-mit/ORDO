import { filterHygieneReply } from './hygiene.js';
import { turnInterrupted } from '../adapters/codex-session.js';
import { createJournal } from './session-log.js';
import { readSkillByName, skillVersion } from './skills.js';

function attachmentPrompt(text, attachments) {
  const files = attachments.filter(({ type }) => type !== 'image');
  if (!files.length) return text;
  return '[本轮本地文件附件]\n' + JSON.stringify(files) +
    (files.some(({ type }) => type === 'doc') ? '\nPDF/PPT 只读取用户所问的页码或章节，先定位相关部分，不全量展开。' : '') +
    '\n\n' + text;
}

export function createDialogue({ workspace, directory, context, connect, foreground }) {
  const transcript = [];
  const signaled = new Set();
  const journal = createJournal(directory);
  let delivery, modelRun;
  async function loadSkill(id) {
    const current = delivery;
    if (!current || closed) throw new Error('当前没有正在进行的对话。');
    const loaded = await readSkillByName(workspace, directory, id);
    if (!loaded || current !== delivery || closed) throw new Error('本轮可用清单中没有此 Skill。');
    const revision = { id: loaded.skill.id, path: loaded.skill.contextPath, version: skillVersion(loaded.content) };
    current.set(revision.path, revision);
    return `[${revision.path} · ${revision.version}]\n${loaded.content}`;
  }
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
    const opened = await connect({ directory, context, loadSkill, onModelRun(receipt) { if (delivery) modelRun = receipt; } });
    if (closed) {
      await opened.close();
      return undefined;
    }
    session = {
      close: () => opened.close(),
      refreshContext: value => opened.refreshContext(value),
      send(text, delta, options) {
        const defaults = foreground?.();
        return opened.send(text, delta, defaults ? { ...defaults, ...options } : options);
      },
    };
    sentContext = context;
    return session;
  }

  return {
    transcript,
    signaled,
    getSession,
    updateContext(next) { context = next; },
    async speak(text, onReply, attachments = [], { mode = 'EXPLORE', boundSkills = [] } = {}) {
      const id = await journal.begin({ text, mode, attachments });
      const skills = delivery = new Map(boundSkills.map((s) => [s.path, s]));
      modelRun = undefined;
      transcript.push({ role: 'user', text, ...(attachments.length && { attachments }) });
      let stream = '';
      let visible = '', completed = false;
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
        visible = filterHygieneReply(stream || final || '').text;
        completed = true;
        if (visible) transcript.push({ role: 'assistant', text: visible });
        const { flags, reopens } = filterHygieneReply(typeof final === 'string' ? final : '');
        return { text: visible, flags, reopens };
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
      } finally {
        delivery = undefined;
        await journal.finish(id, { text: completed ? visible : filterHygieneReply(stream, true).text,
          interrupted: !completed, skills: [...skills.values()], modelRun });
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
