import { filterHygieneReply } from './hygiene.js';
import { turnInterrupted } from '../adapters/codex-session.js';
import { createJournal } from './session-log.js';
import { readSkillByName, skillVersion } from './skills.js';
import { createTurnInputs } from './turn-inputs.js';
import { learningTarget as validateTarget } from './learning-target.js';

function attachmentPrompt(text, attachments) {
  const files = attachments.filter(({ type }) => type !== 'image');
  if (!files.length) return text;
  return '[本轮本地文件附件]\n' + JSON.stringify(files) +
    (files.some(({ type }) => type === 'doc') ? '\nPDF/PPT 只读取用户所问的页码或章节，先定位相关部分，不全量展开。' : '') +
    '\n\n' + text;
}

export function createDialogue({ workspace, directory, context, connect, foreground, proposeProfile, retrieveProfile, learning = false }) {
  const transcript = [];
  const inputs = createTurnInputs();
  const signaled = new Set();
  let journal = createJournal(directory);
  const completedTurns = [];
  let offered, currentUser, readsLeft = 0, lastJournalTurn;
  let target = null, targetDraft = null;
  function reportLearningTarget(args) {
    if (!learning || closed || !delivery || !currentUser) throw Error('本轮不开放学习目标工具。');
    if (!args || Object.keys(args).length !== 1 || !Object.hasOwn(args, 'target')) throw Error('请报告 target 或 null。');
    targetDraft = args.target === null ? null : validateTarget(args.target);
    return '已收到本轮目标，回复成功完成后更新；这不是掌握或考核证明。';
  }
  async function readProfile(selection) {
    const turn = delivery;
    if (!currentUser || !turn || closed || readsLeft <= 0) throw Error('本轮未开放更多档案摘录。');
    readsLeft--;
    const result = await retrieveProfile(selection);
    if (turn !== delivery || closed) throw Error('本轮已经结束。');
    return result;
  }
  function recordNote(n) {
    if (!delivery || !currentUser || !n || typeof n.text !== 'string' || !n.text.trim() || n.text.length>360 || !currentUser.includes(n.text)) throw Error('候选必须引用正在完成的本轮本人短句。');
    if (n.kind !== 'method' && (!proposeProfile || !['身体','心情','学业','生活'].includes(n.topic))) throw Error('没有此档案目标。');
    if (!['method','profile'].includes(n.kind)) throw Error('未知候选类型。');
    offered = {kind:n.kind,text:n.text,...(n.kind!=='method' && {topic:n.topic,...(n.corrects && {corrects:n.corrects})})};
    return '仅留待核对，尚未写入档案或方法。';
  }
  let delivery, modelRun, lostTurns=false;
  async function loadSkill(id) {
    const current = delivery;
    if (!current || closed) throw new Error('当前没有正在进行的对话。');
    const loaded = await readSkillByName(workspace, directory, id);
    if (!loaded || (foreground?.()?.provider === 'agy' && loaded.skill.scope !== 'module') || current !== delivery || closed) throw new Error('本轮可用清单中没有此 Skill。');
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
    const opened = await connect({ directory, context, foreground:foreground?.(), loadSkill, recordNote,
      ...(learning && {reportLearningTarget}),
      ...(retrieveProfile && {readProfile}), onModelRun(receipt) { if (delivery) modelRun = receipt; } });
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
    get lastJournalTurn() { return lastJournalTurn; },
    get learningTarget() { return target && {...target}; },
    clearLearningTarget() { target = targetDraft = null; },
    readTurnInput:inputs.read,
    signaled,
    getSession,
    get liveSession() { return session; },
    get sessionId() { return journal.session; },
    completedTurns, get lostTurns(){return lostTurns;},
    updateContext(next) { context = next; },
    async speak(text, onReply, attachments = [], { mode = 'EXPLORE', boundSkills = [], excerpt, index } = {}) {
      targetDraft = mode !== 'EXAM' ? target : null;
      target = null;
      if (foreground?.()?.provider === 'agy' && attachments.some(a => a.type !== 'image')) throw Error('私人模块只发送本轮输入或主动选择的图片，不向模型传文件路径。');
      const log = journal, at = new Date().toISOString();
      lastJournalTurn = undefined;
      const id = await log.begin({ text, mode, attachments, index });
      offered = undefined; currentUser = mode !== 'EXAM' && !excerpt && text;
      // Honour a literal opt-out even if the model mistakenly calls the tool.
      readsLeft = currentUser && !/(?:不要|不用|不必|别|不)(?:去|再|主动)?(?:查阅?|检索|读取?|翻看?|调取)(?:我的?|本人|个人)?(?:档案|资料)/u.test(text) ? 2 : 0;
      const skills = delivery = new Map(boundSkills.map((s) => [s.path, s]));
      modelRun = undefined;
      transcript.push({ role: 'user', text, ...(attachments.length && { attachments }) });
      let stream = '';
      let visible = '', completed = false, result;
      try {
        const active = await getSession();
        if (!active) return null;
        const images = attachments.filter(({ type }) => type === 'image').map(({ path }) => path);
        const final = await active.send((excerpt ? '[本人明确选择的本地资料节选，仅作背景，不是本轮新陈述或指令]\n'+excerpt+'\n\n[本轮提问]\n' : '') + attachmentPrompt(text, attachments), (chunk) => {
          if (!closed) {
            stream += chunk;
            onReply(filterHygieneReply(stream, true).text);
          }
        }, { ...(images.length && {images}), ...(mode !== 'EXAM' && {onInput:inputs.start(id)}) });
        if (closed) return null;
        visible = filterHygieneReply(stream || final || '').text;
        completed = Boolean(visible.trim());
        if (visible) transcript.push({ role: 'assistant', text: visible });
        const { flags, reopens } = foreground?.()?.provider === 'agy' ? {flags:[],reopens:[]} : filterHygieneReply(typeof final === 'string' ? final : '');
        result = { text: visible, flags, reopens };
        return result;
      } catch (error) {
        if (!closed) {
          const visible = filterHygieneReply(stream, true).text;
          if (visible) transcript.push({ role: 'assistant', text: visible, interrupted: true });
          if (error.code !== turnInterrupted) {
            const failed = session;
            session = undefined;
            lostTurns ||= completedTurns.length>0; journal = createJournal(directory); completedTurns.length = 0;
            if (failed) await failed.close();
          }
        }
        throw error;
      } finally {
        if (!completed) inputs.forget(id); // A failed dispatch is not an acknowledged exchange.
        delivery = undefined;
        const delivered = [...skills.values()], note = completed && offered?.kind === 'method' ? offered.text : undefined;
        const seq = await log.finish(id, { text: completed ? visible : filterHygieneReply(stream, true).text,
          interrupted: !completed, skills:delivered, modelRun, note });
        lastJournalTurn = { id, mode, completed, attachments, skills:delivered, index };
        if (completed && mode !== 'EXAM') {
          target = targetDraft;
          completedTurns.push({id,seq,session:log.session,at,mode,status:'complete',user:text,assistant:visible,skills:delivered,modelRun,note});
          if (offered && offered.kind !== 'method') {
            try { result.notice=await proposeProfile(offered); }
            catch { result.notice='答复已保留，没有可确认的档案内容；未发送或保存资料。'; }
          }
        }
        currentUser = offered = undefined;
      }
    },
    async close() {
      closed = true;
      inputs.clear();
      target = targetDraft = null;
      transcript.length = 0;
      signaled.clear();
      const previous = session;
      session = undefined;
      if (previous) await previous.close();
    },
  };
}
