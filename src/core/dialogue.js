import { filterHygieneReply } from './hygiene.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { turnInterrupted } from '../adapters/codex-session.js';
import { createJournal } from './session-log.js';
import { readSkillByName, skillVersion } from './skills.js';
import { createTurnInputs } from './turn-inputs.js';
import { learningTarget as validateTarget } from './learning-target.js';
import { stageTurnUpdate, publishTurnUpdate } from './turn-update.js';
import { privateDirectory, readMemoryTopic } from './memory-topics.js';
import { attachmentPrompt } from './dialogue-input.js';
export function createDialogue({ workspace, directory, context, connect, foreground, proposeProfile, retrieveProfile, learning = false }) {
  const transcript = [];
  const inputs = createTurnInputs();
  const signaled = new Set();
  let journal = createJournal(directory);
  const completedTurns = [];
  let offered, currentUser, readsLeft = 0, lastJournalTurn;
  let target = null, targetDraft = null, candidate, currentId, currentConfig, turnChange, currentMode;
  async function readMemory(args) {
    const current=delivery;
    if (!current || !currentUser || closed) throw Error('本轮不开放长期经验档案。');
    const text=await readMemoryTopic(directory,args,{mode:currentMode,privateModule:foreground?.()?.provider==='agy'});
    if (current!==delivery || closed) throw Error('本轮已经结束。');
    return text;
  }
  async function proposeUpdate(args, active = () => true) {
    const current = delivery;
    if (!current || !currentUser || closed || !active()) throw Error('本轮不开放持久改进工具。');
    if (candidate) throw Error('本轮已有改进候选，回复完成后统一核验。');
    const prepared = await stageTurnUpdate({workspace,directory,args,id:currentId,privateModule:foreground?.()?.provider==='agy'});
    if (closed || current !== delivery || !active()) throw Error('本轮已经结束，未接收迟到候选。');
    if (prepared.snapshot && prepared.snapshot.config !== currentConfig) throw Error('本轮模块配置已改变，未接收旧会话候选。');
    candidate = prepared;
    return prepared.snapshot ? '候选已暂存，尚未写入。回复成功且原话落盘后才核验；新建或冲突仍需本人决定。'
      : '仅在本轮纠偏，不固化为记忆或方法规则。';
  }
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
    return `[${revision.path} · ${revision.version}]\n[作用域：仅服务本轮相关具体任务；后续回合若切换为简短问答、高维概念思辨或其它任务，自动忽略本规程的步骤与排版要求]\n${loaded.content}`;
  }
  let session, sentContext;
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
    const opened = await connect({ directory, context, foreground:foreground?.(), loadSkill, recordNote, proposeUpdate,
      ...(!await privateDirectory(directory) && {readMemory}),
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
    get turnChange() { return turnChange; },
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
      currentMode = mode;
      targetDraft = mode !== 'EXAM' ? target : null;
      target = null;
      if (foreground?.()?.provider === 'agy' && attachments.some(a => a.type !== 'image')) throw Error('私人模块只发送本轮输入或主动选择的图片，不向模型传文件路径。');
      const log = journal, at = new Date().toISOString();
      lastJournalTurn = undefined;
      const id = await log.begin({ text, mode, attachments, index });
      offered = candidate = undefined; currentId = id; currentUser = mode !== 'EXAM' && !excerpt && text;
      // Honour a literal opt-out even if the model mistakenly calls the tool.
      readsLeft = currentUser && !/(?:不要|不用|不必|别|不)(?:去|再|主动)?(?:查阅?|检索|读取?|翻看?|调取)(?:我的?|本人|个人)?(?:档案|资料)/u.test(text) ? 2 : 0;
      const skills = delivery = new Map(boundSkills.map((s) => [s.path, s]));
      modelRun = undefined;
      transcript.push({ role: 'user', text, ...(attachments.length && { attachments }) });
      let stream = '';
      let visible = '', completed = false, result, posture = {};
      try {
        currentConfig = await readFile(join(directory, 'module.yaml'), 'utf8');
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
        if (completed && mode !== 'EXAM' && foreground?.()?.provider !== 'agy') {
          const {turnState, episode} = filterHygieneReply(typeof final === 'string' ? final : stream);
          posture = {...(turnState && {turnState}), ...(episode && {episode})};
        }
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
          interrupted: !completed, skills:delivered, modelRun, note, updateBasis:completed && candidate?.basis || undefined, ...posture });
        lastJournalTurn = { id, mode, completed, attachments, skills:delivered, index, ...posture };
        if (completed && mode !== 'EXAM') {
          target = targetDraft;
          const turn={id,seq,session:log.session,at,mode,status:'complete',user:text,assistant:visible,skills:delivered,modelRun,note,
            ...(candidate && {updateBasis:candidate.basis}), ...posture};
          completedTurns.push(turn);
          if (candidate && !closed) {
            try {
              const update=await publishTurnUpdate({directory,candidate,turn,privateModule:foreground?.()?.provider==='agy',canApply:()=>!closed});
              if(update) {turnChange=update.receipt; result.notice=update.notice;}
            } catch(error) { result.notice='答复和原话已保存，本轮改进未写入：'+error.message; }
          }
          if (offered && offered.kind !== 'method') {
            try { result.notice=[result.notice,await proposeProfile(offered)].filter(Boolean).join(' '); }
            catch { result.notice='答复已保留，没有可确认的档案内容；未发送或保存资料。'; }
          }
        }
        currentUser = currentId = currentConfig = offered = candidate = undefined;
      }
    },
    async close() {
      closed = true;
      inputs.clear();
      target = targetDraft = null;
      turnChange = undefined;
      transcript.length = 0;
      signaled.clear();
      const previous = session;
      session = undefined;
      if (previous) await previous.close();
    },
  };
}
