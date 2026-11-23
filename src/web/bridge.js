import { randomUUID } from 'node:crypto';
import { recentJournal } from '../core/session-log.js';

export const invalid = (status, message) => Object.assign(new Error(message), { status });
const selection = settings => settings?.model ? {model:settings.model,effort:settings.effort ?? null} : null;

// The terminal owns the same presenter. A phone reconnect never mounts another module or starts a new turn.
export function bridge(presenter) {
  const listeners = new Set();
  let selected, history = [], historyError = '', loading = Promise.resolve(), generation = randomUUID();
  let approvalText, approvalKey;
  const notify = () => { for (const fn of listeners) fn(); };
  function changed() {
    const view = presenter.snapshot();
    const id = view.home ? null : view.module;
    if (selected !== id) {
      selected = id;
      const current = generation = randomUUID();
      history = [];
      historyError = '';
      const dir = view.modules.find((m) => m.id === id)?.directory;
      loading = dir ? recentJournal(dir).then((turns) => {
        if (generation !== current) return;
        history = turns.flatMap((turn) => [
          { role: 'user', text: turn.user },
          ...(turn.assistant ? [{ role: 'assistant', text: turn.assistant }] : []),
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
    const entries = v.entries.filter((item) => ['user','agent','notice','alert'].includes(item.type))
      .map((item) => ({ role: item.type === 'agent' ? 'assistant' : item.type === 'user' ? 'user' : 'notice', text: item.text ?? item.description ?? '' }));
    let draftReply = '', pendingUser = '';
    if (v.activeInput !== undefined && v.busy) {
      if (entries.at(-1)?.role === 'assistant') draftReply = entries.pop().text;
      if (entries.at(-1)?.role === 'user') pendingUser = entries.pop().text;
    }
    // A close applies to this mount, not a later session of the same module.
    const receipt = v.home && v.archiveReceipt ? v.notice || null : null;
    const note = receipt && v.note?.startsWith(receipt) ? v.note.slice(receipt.length).trim() : v.note;
    return { module: selected, closeRevision:generation, receipt, mode: v.mode, hygiene: v.count ? 'DIRTY (' + v.count + ')' : 'CLEAN',
      busy: Boolean(v.busy || v.modelMenu), modules: v.modules.map(({ id,name,status }) => ({ id,name,status: status.replace(/^STATUS:\s*/u,'') })),
      entries: [...history,...entries], draftReply, pendingUser, approval: approvalText ? {text:approvalText,key:approvalKey,dismissible:['evolution','profile'].includes(v.approvalKind)} : null,
      modelSettings:selection(v.modelSettings),provider:v.mounted?.foreground?.provider ?? 'codex',
      waitingQuote:v.waitingQuote ? {text:v.waitingQuote.text,attribution:v.waitingQuote.attribution || ''} : null,
      notice: [historyError, !receipt && v.notice, note, !entries.length && !v.home && !note && !v.notice && v.cockpit?.checkpoint].filter(Boolean)
        .filter((x,i,a)=>a.indexOf(x)===i).join('\n'), canCancel: Boolean(v.waiting && v.waiting.phase !== 'checking' && !v.waiting.cancelled) };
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
    if (action === 'cancel') {
      if (!s.canCancel || id !== s.module) throw invalid(409,'当前回复已变化，请刷新。');
      presenter.interrupt(); return;
    }
    if (s.busy) throw invalid(409,'另一端正在操作，请稍后。');
    if (typeof text !== 'string' || text.length > 64000) throw invalid(400,'消息过长或格式错误。');
    const decide = ['approve','reject','revise'].includes(action);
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
      if (!image && (/^\/evolve(?: (?:on|off|retry|undo))?$/u.test(cmd) || /^\/profile(?:\s|$)/u.test(cmd) || cmd === '/brief')) return presenter.submit(cmd);
      if (image && /^\/(?:quit|close|list)(?:\s|$)/u.test(cmd)) throw invalid(400,'导航命令不用发送照片。');
      if (!image && /^\/[a-z][a-z-]*(?:\s|$)/iu.test(cmd)) throw invalid(400,'此命令请在电脑上使用。手机支持 /brief、/profile、/evolve、/list 和 /close。');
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
  return { listen, snapshot, act, models, desktop, ready: () => loading, dispose:unsubscribe };
}
