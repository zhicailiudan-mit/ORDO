import { isPrivateModule,engineOf } from './modules.js';
import { openModuleSession } from '../adapters/module-session.js';
import { resolveOpenTarget } from './open-target.js';
import { workspaceStamp } from './workspace-refresh.js';
import { addQuote, readQuotePools } from './quotes.js';
import { changeIncidents } from './incidents.js';
import { incidentOverview, overview } from './overview.js';
import { findModule, routeInput } from './router.js';
import { sameLearningTarget } from './learning-target.js';
import { lobbyView } from './lobby-view.js';
import { lobbySession } from './lobby-session.js';
import { lobbyExam } from './lobby-exam.js';
import { lobbyArchive } from './lobby-archive.js';
import { lobbyDialogue } from './lobby-dialogue.js';

export async function openLobby(workspace, { connect = openModuleSession, openFile, describeModule, initialModule } = {}) {
  const s = { workspace, connect, openFile, describeModule, desks: new Map(), baseContext: '', recovered: '', reviewHint: '', body: '', notice: '', reply: '', busy: false, stopped: false, onChange: () => { }, briefVersion: 0 };
  s.agentName = () => s.module ? ({codex:'Codex',claude:'Claude',agy:'agy'}[engineOf(s.module)]??'本地') : 'ORDO';
  Object.assign(s, lobbyView(s));
  Object.assign(s, lobbySession(s));
  Object.assign(s, lobbyExam(s));
  Object.assign(s, lobbyArchive(s));
  Object.assign(s, lobbyDialogue(s));
  async function act(input, attachments, asMessage, learningTarget) {
    const localClose = !asMessage && input.trim() === '/close';
    if ((s.draft || s.exam?.settlement || ((s.review?.approval || s.profile?.approval) && !localClose)) && input.trim() !== '/quit') return s.decide(input);
    const action = asMessage && s.module ? { type: 'message', text: input } : routeInput(input, s.modules, s.module, { inExam: Boolean(s.exam) });
    s.notice = '';
    switch (action.type) {
      case 'quit':
        s.stopped = true;
        s.draft = undefined;
        await s.release();
        return;
      case 'open': {
        if (!s.openFile) throw new Error('/open 需要交互式终端。');
        await s.refreshIfChanged();
        const target = await resolveOpenTarget(s.workspace, s.module, action.target);
        await s.openFile(target);
        if (target.initialContent !== undefined) await s.refreshIfChanged();
        s.notice = target.url ? '已交给浏览器打开网页。' : target.page ? `已打开 PDF 第 ${target.page} 页。`
          : target.repository ? '已交给 Zed 打开资料根。' : `已交给 Zed：${target.paths[0]}${target.line ? `:${target.line}` : ''}`;
        return;
      }
      case 'exam':
        if (isPrivateModule(s.module)) { s.notice = '私人交流模块不进行 EXAM 考核。'; return; }
        if (learningTarget !== undefined) {
          if (action.action !== 'start' || action.topic || attachments?.length || !sameLearningTarget(learningTarget, s.dialogue.learningTarget))
            throw Error('学习范围已变化，请重新预览当前目标。');
          action.learningTarget = s.dialogue.learningTarget;
        }
        await s.handleExam(action);
        return;
      case 'profile': {
        await s.refreshIfChanged();
        if (s.routingChanged) throw Error('档案目标已更换，请先回大厅再进入。');
        const discuss = await s.profile.discuss(action.text);
        if (discuss) return s.speak(discuss.question, [], discuss.excerpt);
        s.notice = await s.profile.command(action.text);
        return;
      }
      case 'evolve':
        s.notice = await s.review.command(action.command);
        s.reviewHint = s.review.brief();
        return;
      case 'close': return s.closeModule(action);
      case 'lobby': return s.showLobby();
      case 'brief':
        await s.reloadWorkspace(true);
        s.briefVersion++;
        return;
      case 'mount':
        if (action.module.id !== s.module?.id) {
          await s.refreshIfChanged();
          const latest = findModule(s.modules, action.module.id);
          if (!latest) throw new Error('模块已移除，请用 /list 查看可用模块。');
          await s.mount(latest);
          if (s.stopped) return;
        } else if (action.text === undefined) {
          s.notice = `已在 ${s.module.id} · ${s.module.name}，当前对话保留。`;
        }
        if (action.text !== undefined) await s.speak(action.text, attachments);
        return;
      case 'message':
        if (s.examRequest) return s.handleExam({ ...s.examRequest, scope: action.text.trim() });
        await s.speak(action.text, attachments);
        return;
      case 'quote':
        s.quotes = await addQuote(s.workspace, s.module, action);
        s.notice = action.global ? '已加入全局等待语录。' : '已加入当前模块的等待语录。';
        return;
      case 'incident': {
        const updated = await changeIncidents(s.workspace, action);
        s.incidents = updated.incidents;
        if (!s.module) s.body = overview(s.modules, s.incidents);
        s.notice = updated.message ?? incidentOverview(s.incidents, { audit: true });
        return;
      }
      case 'notice':
        s.notice = action.text;
        return;
      case 'choose':
        s.body = overview(s.modules, s.incidents);
        s.notice = '请先输入模块编号、/use <模块 ID>，或用 @<模块 ID> <问题> 直接提问。';
    }
  }

  function run(operation) {
    s.inFlight = Promise.resolve().then(operation).catch((error) => {
      const message = '错误：' + error.message;
      if (!s.module || s.draft || s.exam?.settlement || s.review?.approval) s.notice = message;
      else s.body += '\n\n' + message;
    }).finally(() => {
      s.busy = s.revising = s.reloading = false;
      s.activeInput = undefined;
      s.inFlight = undefined;
      s.onChange();
    });
    return s.inFlight;
  }

  function submit(input, { attachments, asMessage, learningTarget } = {}) {
    if (s.stopped || !input.trim()) return;
    if (s.inFlight) return s.reloading ? s.inFlight.then(() => s.submit(input, { attachments, asMessage, learningTarget })) : undefined;
    return s.run(() => s.act(input, attachments, asMessage, learningTarget));
  }
  Object.assign(s, { act, run, submit });
  await s.refresh();
  if (initialModule !== undefined) {
    const target = findModule(s.modules, initialModule);
    if (!target) throw new Error(`没有模块「${initialModule}」。可用模块：${s.modules.map(({ id }) => id).join('、') || '无'}。`);
    await s.mount(target);
  } else {
    s.body = overview(s.modules, s.incidents);
    s.lastStamp = await workspaceStamp(s.workspace, s.modules);
    s.quotes = await readQuotePools(s.workspace);
  }
  return {
    snapshot: s.snapshot,
    async releaseModule(id) {if(s.module?.id===id){await s.release();s.module=s.mounted=undefined;await s.showLobby();s.onChange();}else if(s.parked?.module.id===id){await s.parked.dialogue.close();s.parked=undefined;}},
    turnChange(id) { return s.module && !s.exam && !s.examRequest && !s.routingChanged && !isPrivateModule(s.module) ? s.review?.changeFor(id) ?? null : null; },
    turnInput(id) { return !s.exam && !s.examRequest && !s.routingChanged && s.module ? s.dialogue?.readTurnInput(id) ?? null : null; },
    listen(listener) {
      s.onChange = listener;
      return () => { s.onChange = () => { }; };
    },
    submit: s.submit,
    checkWorkspace() {
      if (s.stopped) return;
      if (s.inFlight) return s.inFlight;
      s.reloading = true;
      return s.run(s.refreshIfChanged);
    },
    async shutdown() {
      s.stopped = true;
      await Promise.all([s.release(), s.inFlight]);
    },
  };
}
