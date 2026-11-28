import { randomUUID } from 'node:crypto';
import { recentJournal } from '../core/session-log.js';
import { moduleLedger, turnBasis } from '../core/workbench.js';
import { readGoalMap } from '../core/goal-map.js';
import { readModule } from '../core/modules.js';
import { parseExamArgs } from '../core/exam.js';
import { sameLearningTarget } from '../core/learning-target.js';

export const invalid = (status, message) => Object.assign(new Error(message), { status });
const selection = settings => settings?.model ? {model:settings.model,effort:settings.effort ?? null} : null;

// One presenter for all clients. Reconnecting never mounts another module or starts a new turn.
export function bridge(presenter) {
  const listeners = new Set();
  let selected, history = [], recentQuestions = [], historyError = '', loading = Promise.resolve(), generation = randomUUID();
  let examState, revision = randomUUID();
  let approvalText, approvalKey;
  const notify = () => { for (const fn of listeners) fn(); };
  function changed() {
    const view = presenter.snapshot();
    const id = view.home ? null : view.module;
    const phase = view.routingChanged ? 'remount' : view.exam ? view.exam.startedAt : view.examRequest ? 'scope' : null;
    if (selected !== id || examState !== phase) {revision=randomUUID();examState=phase;}
    if (selected !== id) {
      selected = id;
      const current = generation = randomUUID();
      history = [];
      recentQuestions = [];
      historyError = '';
      const dir = view.modules.find((m) => m.id === id)?.directory;
      loading = dir ? recentJournal(dir).then((turns) => {
        if (generation !== current) return;
        recentQuestions=turns.filter(t=>t.status==='complete' && t.mode!=='EXAM').map(t=>({turnId:t.id,text:t.user}));
        history = turns.flatMap((turn) => [
          { role: 'user', text: turn.user, turnId:turn.id },
          ...(turn.assistant ? [{ role: 'assistant', text: turn.assistant, turnId:turn.id,
            ...(view.mounted?.foreground?.provider!=='agy' && turn.mode!=='EXAM' && {basis:turnBasis(turn)}) }] : []),
          ...(turn.status !== 'complete' ? [{ role: 'notice', text: '这轮没有完整结束，未自动重发。' }] : []),
        ]);
      }).catch(() => { if (generation === current) historyError = '未能读取近期对话。'; }).finally(notify) : Promise.resolve();
    }
    if ((view.approval ? view.body : undefined) !== approvalText) {
      approvalText = view.approval ? view.body : undefined;
      approvalKey = approvalText ? randomUUID() : undefined;
    }
    notify();
  }
  const unsubscribe = presenter.listen(changed);
  changed();
  const listen = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
  function snapshot() {
    const v = presenter.snapshot();
    const locked=Boolean(v.exam||v.examRequest), privateModule=v.mounted?.foreground?.provider==='agy';
    const mod=v.modules.find(m=>m.id===selected);
    const entries = v.entries.filter(item=>['user','agent','notice','alert'].includes(item.type) &&
      (!locked || (v.exam && item.examAt===v.exam.startedAt)))
      .map(item=>({role:item.type === 'agent' ? 'assistant' : item.type === 'user' ? 'user' : 'notice', text:item.text ?? item.description ?? '',
        ...(item.turnId && {turnId:item.turnId}),...(!privateModule && !locked && item.receipt && item.receipt.mode!=='EXAM' && {basis:turnBasis(item.receipt)})}));
    let draftReply = '', pendingUser = '';
    if (v.activeInput !== undefined && v.busy) {
      if (entries.at(-1)?.role === 'assistant') draftReply = entries.pop().text;
      if (entries.at(-1)?.role === 'user') pendingUser = entries.pop().text;
    }
    // A close applies to this mount, not a later session of the same module.
    const receipt = v.home && v.archiveReceipt ? v.notice || null : null;
    const note = locked ? '' : receipt && v.note?.startsWith(receipt) ? v.note.slice(receipt.length).trim() : v.note;
    const statusNotice = locked ? v.examRequest ? '请确认本场闭卷考核的侧重与禁考项，回复后开始计时。'
      : v.exam?.timedOut ? '考核时间已到，可继续作答或结束考核。' : '' : v.notice;
    const seen=new Set(entries.map(e=>e.turnId).filter(Boolean));
    const cancelKey=v.waiting && v.waiting.phase!=='checking' && !v.waiting.cancelled ? v.waiting.requestId ?? null : null;
    const visibleEntries=[...(locked?[]:history.filter(e=>!seen.has(e.turnId))),...entries].map(e=>
      !locked && !privateModule && !v.routingChanged && e.role==='assistant' && e.turnId
        ? {...e,change:presenter.turnChange?.(e.turnId) ?? null} : e);
    return { module: selected, closeRevision:revision, receipt, mode: v.mode, hygiene: v.count ? 'DIRTY (' + v.count + ')' : 'CLEAN',
      exam:v.exam ?? null, examRequest:Boolean(v.examRequest),capabilities:{exam:Boolean(mod && !v.routingChanged && !privateModule && mod.id!=='ops'),profile:Boolean(mod?.profile && !locked && !v.routingChanged),ledger:Boolean(mod && !locked && !privateModule && !v.routingChanged),
        input:Boolean(mod && !locked && !v.routingChanged),goalMap:Boolean(mod && v.mounted?.hasGoal && !locked && !privateModule && !v.routingChanged)},
      learningTarget:mod && mod.id!=='ops' && !locked && !privateModule && !v.routingChanged ? v.learningTarget ?? null : null,
      latestChange:!locked && !privateModule && mod ? v.latestChange ?? null : null,
      turnChange:!locked && !privateModule && !v.routingChanged && mod ? v.turnChange ?? null : null,
      receiptChange:receipt ? v.changeReceipt?.method ?? null : null,
      receiptUpdates:receipt ? v.changeReceipt?.assets ?? [] : [],
      brief:mod && !locked && !privateModule ? {status:v.cockpit?.statusLine ?? '',checkpoint:v.cockpit?.checkpoint ?? '',goal:v.mounted?.goalDigest?.split('\n').find(Boolean) ?? ''} : null,
      busy: Boolean(v.busy || v.modelMenu), modules: v.modules.map(({ id,name,status }) => ({ id,name,status:locked?'':status.replace(/^STATUS:\s*/u,'') })),
      entries: visibleEntries, draftReply, pendingUser, approval: approvalText ? {text:approvalText,key:approvalKey,dismissible:['evolution','profile'].includes(v.approvalKind)} : null,
      modelSettings:selection(v.modelSettings),provider:v.mounted?.foreground?.provider ?? 'codex',
      waitingQuote:!locked && v.waitingQuote ? {text:v.waitingQuote.text,attribution:v.waitingQuote.attribution || ''} : null,
      notice: [historyError, !receipt && statusNotice, note, !locked && !privateModule && !entries.length && !v.home && !note && !v.notice && v.cockpit?.checkpoint].filter(Boolean)
        .filter((x,i,a)=>a.indexOf(x)===i).join('\n'), canCancel:Boolean(cancelKey), cancelKey };
  }
  // Route by mounted module, never by a browser-supplied file path. Recheck across I/O.
  function scope(id,rev,allowPrivate=false) {
    const v=presenter.snapshot(), mod=v.modules.find(m=>m.id===id);
    if (!mod || selected!==id || revision!==rev || v.routingChanged || v.exam || v.examRequest || (!allowPrivate && mod.foreground?.provider==='agy'))
      throw invalid(409,'模块或考核状态已变化，请返回当前对话。');
    return mod;
  }
  async function diskScope(id,rev) {
    const mod=scope(id,rev);
    const live=await readModule(mod.directory).catch(()=>null);
    if (!live || live.profile!==mod.profile || JSON.stringify(live.foreground)!==JSON.stringify(mod.foreground))
      throw invalid(409,'模块配置已改变，请重新进入。');
    return scope(id,rev);
  }
  async function ledger(id,rev) {
    const data=await moduleLedger(await diskScope(id,rev));
    await diskScope(id,rev);return data;
  }
  async function goalMap(id,rev) {
    const mod=await diskScope(id,rev), {cockpit,entries}=presenter.snapshot();
    if (!presenter.snapshot().mounted?.hasGoal) throw invalid(404,'本模块还没有目标纲领。');
    const {evidence}=await moduleLedger(mod);
    const completed=new Set(entries.filter(e=>e.receipt?.completed && e.receipt.mode!=='EXAM').map(e=>e.turnId));
    const current=entries.filter(e=>e.type==='user' && completed.has(e.turnId)).map(e=>({turnId:e.turnId,text:e.text}));
    const discussions=[...new Map([...recentQuestions,...current].map(q=>[q.turnId,q])).values()].slice(-30);
    scope(id,rev);
    const data=await readGoalMap(mod.directory,{checkpoint:cockpit?.checkpoint,status:cockpit?.statusLine,evidence,discussions});
    await diskScope(id,rev);
    if(!data)throw invalid(404,'本模块还没有目标纲领。');
    return data;
  }
  function turnInput(id,rev,turn) {
    scope(id,rev,true);
    const data=typeof turn==='string' && turn.length<=100 && presenter.turnInput?.(turn);
    if(!data)throw invalid(404,'本轮的原始输入没有留存，无法逐字还原。');
    return data;
  }
  async function models() {
    const available = () => {
      const v = presenter.snapshot();
      if (v.busy || v.modelMenu || v.approval) throw invalid(409,'当前操作结束后才能选择模型。');
    };
    available();
    let catalog;
    try { catalog = await presenter.modelCatalog(); }
    catch (error) {
      throw error.code === 'MODEL_CHANGED' ? invalid(409,error.message) :
        invalid(503,'未能读取当前模块模型目录：' + error.message);
    }
    available();
    return { ...catalog,current:selection(catalog.current) };
  }
  function act(request, image) {
    const s = snapshot();
    const {action, text = '', module: id} = request;
    const hasTarget = Object.hasOwn(request, 'learningTarget');
    if (hasTarget && (action !== 'send' || image || !/^\/exam(?:\s|$)/u.test(text) ||
        request.closeRevision !== s.closeRevision || !sameLearningTarget(request.learningTarget, s.learningTarget)))
      throw invalid(409,'学习范围已变化，请重新预览当前目标。');
    if (action === 'cancel') {
      if (!s.canCancel || id!==s.module || request.closeRevision!==s.closeRevision || request.cancelKey!==s.cancelKey)
        throw invalid(409,'要中止的回复已变化，请刷新后重新确认。');
      presenter.interrupt(); return;
    }
    if (s.busy) throw invalid(409,'另一端正在操作，请稍后。');
    if (typeof text !== 'string' || text.length > 64000) throw invalid(400,'消息过长或格式错误。');
    const decide = ['approve','reject','revise'].includes(action);
    const locked=Boolean(s.exam||s.examRequest);
    if(locked && !decide && (action!=='send' || request.closeRevision!==s.closeRevision || id!==s.module ||
       /^\s*\//u.test(text) && !/^\/exam (?:end|abort)$/u.test(text.trim())))throw invalid(409,'请先完成或取消本场考核。');
    if(s.exam && decide && action==='revise')throw invalid(400,'考核裁决请确认或放弃。');
    const dismiss=s.approval?.dismissible && (action==='close'||action==='send'&&text.trim()==='/close');
    if ((!dismiss && Boolean(s.approval) !== decide) || (decide && s.approval?.key !== request.approvalKey))
      throw invalid(409,'审批内容已变化，请刷新后重新核对。');
    if (action === 'setModel') {
      try { return presenter.setModel(request.model,request.effort,request.revision); }
      catch (error) {
        if (error.code === 'INVALID_MODEL' || error.code === 'MODEL_CHANGED')
          throw invalid(error.code === 'INVALID_MODEL' ? 400 : 409,error.message);
        throw error;
      }
    }
    if (action === 'use' && s.modules.some((m) => m.id === id)) return presenter.submit('/use ' + id);
    // Older pages use this unscoped action from their original “大厅” button.
    if (action === 'list' && request.closeRevision === undefined) return presenter.submit('/list');
    const navigation = action === 'send' ? text.trim() : action === 'close' || action === 'list' ? '/' + action : '';
    if (navigation === '/close' || navigation === '/list') {
      if (image) throw invalid(400,'导航命令不用发送照片。');
      if (!s.module || id !== s.module || request.closeRevision !== s.closeRevision)
        throw invalid(409,'会话已变化，请重新确认当前模块。');
      return presenter.submit(navigation);
    }
    if (decide && (action !== 'revise' || text.trim()))
      return presenter.submit(action === 'approve' ? 'y' : action === 'reject' ? 'n' : 'other ' + text.trim());
    if (action === 'send') {
      if (!s.module || id !== s.module || (request.closeRevision !== undefined && request.closeRevision !== s.closeRevision))
        throw invalid(409,'模块已改变，草稿未发送。');
      if (!text.trim() && !image) throw invalid(400,'请写点内容或选择照片。');
      const cmd = text.trim();
      if(!image && /^\/exam(?:\s|$)/u.test(cmd)){
        if(request.closeRevision!==s.closeRevision || !s.capabilities.exam)throw invalid(409,'此模块或当前视图不支持此项考核操作。');
        const args=parseExamArgs(cmd.slice(5));
        if(args.error)throw invalid(400,args.error);
        if(hasTarget && (args.action!=='start' || args.topic))throw invalid(400,'当前目标自测只需 /exam [时长]；更换范围请使用原主题入口。');
        if(args.action==='start' && locked || args.action==='end' && !s.exam || args.action==='abort' && !locked)throw invalid(409,'考核状态已变化。');
        return presenter.submit(cmd, hasTarget ? {learningTarget:request.learningTarget} : undefined);
      }
      if(locked && image)throw invalid(400,'闭卷时请用文字作答。');
      if (!image && (/^\/evolve(?: (?:on|off|retry|undo))?$/u.test(cmd) || /^\/profile(?:\s|$)/u.test(cmd) || cmd === '/brief')) return presenter.submit(cmd);
      if (image && /^\/(?:quit|close|list)(?:\s|$)/u.test(cmd)) throw invalid(400,'导航命令不用发送照片。');
      if (!image && /^\/[a-z][a-z-]*(?:\s|$)/iu.test(cmd)) throw invalid(400,'工作台不支持此命令。可用当前模块的考核、回看或结束本次等操作。');
      const content = [text.trim(), image && '[image #1]'].filter(Boolean).join('\n');
      return presenter.submit(content, { folded:true, attachments:image ? [{ref:'image #1',type:'image',path:image}] : [] });
    }
    throw invalid(400,'未知操作或缺少所需内容。');
  }
  function desktop(pairing) {
    let show = false;
    return { ...presenter,listen,
      snapshot() { const v = presenter.snapshot(); return show ? {...v,note:pairing,archiveReceipt:true} : v; },
      submit(input,opts) {
        if (input.trim() === '/phone' && !opts?.folded && !presenter.snapshot().approval) {
          show = true; notify(); return Promise.resolve();
        }
        show = false; return presenter.submit(input,opts);
      },
      shutdown() {}, // the host closes both views and the shared presenter together
    };
  }
  return { listen, snapshot, act, models, ledger, goalMap, turnInput, desktop, ready: () => loading, dispose:unsubscribe };
}
