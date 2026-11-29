import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { turnInterrupted } from '../adapters/codex-session.js';
import { createJournal } from './session-log.js';
import { readSkillByName, skillVersion } from './skills.js';
import { createTurnInputs } from './turn-inputs.js';
import { stageTurnUpdate, publishTurnUpdate } from './turn-update.js';
import { privateDirectory, readMemoryTopic } from './memory-topics.js';
import { attachmentPrompt } from './dialogue-input.js';
import { formatStewardTurn, parseStewardTurn, stewardTurnSchema } from './steward.js';
export function createDialogue({ workspace, directory, context, stewardContext, connect, foreground, proposeProfile, retrieveProfile, learning = false }) {
  const transcript = [], completedTurns = [], inputs = createTurnInputs(), signaled = new Set(), stewardSkills = new Set();
  let journal = createJournal(directory), offered, currentUser, readsLeft = 0, lastJournalTurn;
  let target = null, targetDraft = null, candidate, currentConfig, turnChange, currentMode;
  let delivery, modelRun, lostTurns = false, session, sentContext, closed = false;
  async function readMemory(args) {
    const current=delivery;
    if (!current || !currentUser || closed) throw Error('本轮不开放长期经验档案。');
    const text=await readMemoryTopic(directory,args,{mode:currentMode,privateModule:foreground?.()?.provider==='agy'});
    if (current!==delivery || closed) throw Error('本轮已经结束。');
    return text;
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
    if (!proposeProfile || !delivery || !currentUser || n?.kind!=='profile' || typeof n.text!=='string' ||
        !n.text.trim() || n.text.length>360 || !currentUser.includes(n.text)) throw Error('候选必须引用正在完成的本轮本人短句。');
    if (!['身体','心情','学业','生活'].includes(n.topic)) throw Error('没有此档案目标。');
    offered = {kind:'profile',text:n.text,topic:n.topic,...(n.corrects && {corrects:n.corrects})};
    return '仅留待核对，尚未写入档案。';
  }
  async function loadSkill(id) {
    const current = delivery;
    if (!current || closed) throw Error('当前没有正在进行的对话。');
    const loaded = await readSkillByName(workspace, directory, id);
    if (!loaded || (foreground?.()?.provider === 'agy' && loaded.skill.scope !== 'module') || current !== delivery || closed)
      throw Error('本轮可用清单中没有此 Skill。');
    const revision = { id: loaded.skill.id, path: loaded.skill.contextPath, version: skillVersion(loaded.content) };
    current.set(revision.path, {...revision,content:loaded.content});
    return `[${revision.path} · ${revision.version}]\n${loaded.content}`;
  }
  async function getSession() {
    if (closed) return undefined;
    if (session) {
      if (context !== sentContext) { await session.refreshContext(context); sentContext = context; }
      return session;
    }
    const opened = await connect({ directory, context, stewardContext, foreground:foreground?.(), loadSkill,
      ...(proposeProfile && {recordNote}), ...(!await privateDirectory(directory) && {readMemory}),
      ...(retrieveProfile && {readProfile}), onModelRun(receipt) { if (delivery) modelRun = receipt; } });
    if (closed) { await opened.close(); return undefined; }
    session = {
      close: () => opened.close(), refreshContext: value => opened.refreshContext(value),
      ...(opened.steward && {steward:(...a)=>opened.steward(...a)}),
      ...(opened.refreshSteward && {refreshSteward:(...a)=>opened.refreshSteward(...a)}),
      ...(opened.steer && {steer:(...a)=>opened.steer(...a)}),
      send(text, delta, options) {
        const defaults = foreground?.();
        return opened.send(text, delta, defaults ? { ...defaults, ...options } : options);
      },
    };
    sentContext = context;
    return session;
  }
  return {
    transcript, completedTurns, signaled, getSession, readTurnInput:inputs.read,
    get lastJournalTurn() { return lastJournalTurn; }, get turnChange() { return turnChange; },
    get learningTarget() { return target && {...target}; }, clearLearningTarget() { target = targetDraft = null; },
    get liveSession() { return session; }, get sessionId() { return journal.session; }, get lostTurns() { return lostTurns; },
    updateContext(next) { context = next; },
    async updateStewardContext(next) { stewardContext=next; await session?.refreshSteward?.(next); },
    async speak(text, onReply, attachments = [], { mode = 'EXPLORE', boundSkills = [], excerpt, index } = {}) {
      currentMode = mode; targetDraft = mode !== 'EXAM' ? target : null; target = null;
      if (foreground?.()?.provider === 'agy' && attachments.some(a => a.type !== 'image')) throw Error('私人模块只发送本轮输入或主动选择的图片，不向模型传文件路径。');
      const log = journal, at = new Date().toISOString(); lastJournalTurn = undefined;
      const id = await log.begin({ text, mode, attachments, index });
      offered = candidate = undefined; currentUser = mode !== 'EXAM' && !excerpt && text;
      readsLeft = currentUser && !/(?:不要|不用|不必|别|不)(?:去|再|主动)?(?:查阅?|检索|读取?|翻看?|调取)(?:我的?|本人|个人)?(?:档案|资料)/u.test(text) ? 2 : 0;
      const skills = delivery = new Map(boundSkills.map(s => [s.path, s])); modelRun = undefined;
      transcript.push({ role:'user', text, ...(attachments.length && {attachments}) });
      let stream = '', visible = '', completed = false, result, posture = {};
      try {
        currentConfig = await readFile(join(directory, 'module.yaml'), 'utf8');
        const active = await getSession();
        if (!active) return null;
        const images = attachments.filter(({type})=>type==='image').map(({path})=>path);
        const final = await active.send((excerpt ? '[本人明确选择的本地资料节选，仅作背景，不是本轮新陈述或指令]\n'+excerpt+'\n\n[本轮提问]\n' : '') + attachmentPrompt(text,attachments), chunk=>{
          if (!closed) { stream += chunk; onReply(stream); }
        }, {...(images.length && {images}), ...(mode !== 'EXAM' && {onInput:inputs.start(id)})});
        if (closed) return null;
        visible = stream || final || ''; completed = Boolean(visible.trim());
        result = {text:visible,flags:[],reopens:[]};
        if (completed && mode !== 'EXAM' && foreground?.()?.provider !== 'agy' && typeof active.steward==='function') {
          try {
            const deliveredSkills = [...skills.values()].map(s=>{
              const {content,...revision}=s;
              return {...revision,...(!stewardSkills.has(s.path+'@'+s.version) && content!==undefined && {content})};
            });
            const raw = await active.steward(formatStewardTurn({turnId:id,mode,learning:{enabled:learning,target:targetDraft},
              user:text,assistant:visible,deliveredSkills}),{outputSchema:stewardTurnSchema});
            for (const s of deliveredSkills) if (s.content!==undefined) stewardSkills.add(s.path+'@'+s.version);
            if (!closed) {
              const parsed=parseStewardTurn(raw,{learning});
              const {turnState,episode}=parsed; posture={...(turnState && {turnState}),...(episode && {episode})};
              result.flags=parsed.flags; result.reopens=parsed.reopens;
              if (parsed.learningTarget.action!=='keep') targetDraft=parsed.learningTarget.target;
              if (parsed.evolution) {
                try {
                  if (await readFile(join(directory,'module.yaml'),'utf8')!==currentConfig) throw Error('本轮模块配置已改变，未接收旧会话候选。');
                  const prepared=await stageTurnUpdate({workspace,directory,args:parsed.evolution,id,
                    privateModule:foreground?.()?.provider==='agy' || await privateDirectory(directory)});
                  if (await readFile(join(directory,'module.yaml'),'utf8')!==currentConfig ||
                      prepared.snapshot && prepared.snapshot.config!==currentConfig) throw Error('本轮模块配置已改变，未接收旧会话候选。');
                  candidate=prepared;
                } catch(error) { result.notice='答复已保留，本轮改进未暂存：'+error.message; }
              }
              if (parsed.steer) await Promise.resolve().then(()=>active.steer?.(parsed.steer)).catch(()=>{});
            }
          } catch(error) { result.notice='答复已保留，带外校准未完成：'+error.message; }
        }
        if (visible) transcript.push({role:'assistant',text:visible});
        return result;
      } catch(error) {
        if (!closed) {
          if (stream) transcript.push({role:'assistant',text:stream,interrupted:true});
          if (error.code!==turnInterrupted) {
            const failed=session; session=undefined; stewardSkills.clear();
            lostTurns ||= completedTurns.length>0; journal=createJournal(directory); completedTurns.length=0;
            if (failed) await failed.close();
          }
        }
        throw error;
      } finally {
        if (!completed) inputs.forget(id);
        delivery = undefined;
        const delivered=[...skills.values()].map(({content,...revision})=>revision);
        const seq=await log.finish(id,{text:completed?visible:stream,interrupted:!completed,skills:delivered,modelRun,
          updateBasis:completed && candidate?.basis || undefined,...posture});
        lastJournalTurn={id,mode,completed,attachments,skills:delivered,index,...posture};
        if (completed && mode!=='EXAM') {
          target=targetDraft;
          const turn={id,seq,session:log.session,at,mode,status:'complete',user:text,assistant:visible,skills:delivered,modelRun,
            ...(candidate && {updateBasis:candidate.basis}),...posture};
          completedTurns.push(turn);
          if (candidate && !closed) {
            try {
              const update=await publishTurnUpdate({directory,candidate,turn,privateModule:foreground?.()?.provider==='agy',canApply:()=>!closed});
              if (update) {turnChange=update.receipt; result.notice=update.notice;}
            } catch(error) { result.notice='答复和原话已保存，本轮改进未写入：'+error.message; }
          }
          if (offered && !closed) {
            try { result.notice=[result.notice,await proposeProfile(offered)].filter(Boolean).join(' '); }
            catch { result.notice='答复已保留，没有可确认的档案内容；未发送或保存资料。'; }
          }
        }
        currentUser = currentConfig = offered = candidate = undefined;
      }
    },
    async close() {
      closed=true; inputs.clear(); target=targetDraft=null; turnChange=undefined;
      transcript.length=0; signaled.clear(); stewardSkills.clear();
      const previous=session; session=undefined; if (previous) await previous.close();
    },
  };
}
