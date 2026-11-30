import { isPrivateModule,engineOf,trustedEngineering } from './modules.js';
import { personaContext } from './persona.js';
import { createProfileDesk } from './profile.js';
import { loadModuleContext, readFocus } from './context.js';
import { createDialogue } from './dialogue.js';
import { workspaceStamp } from './workspace-refresh.js';
import { readHygiene } from './hygiene.js';
import { readQuotePools } from './quotes.js';
import { moduleWelcome, overview, readOverview } from './overview.js';
import { moduleReview } from './module-review.js';
import { formatRecovery, recoveryTurns } from './session-log.js';
import { learningMaterialStamp } from './learning-target.js';
import { readResumeCards } from './resume-card.js';

const routeIdentity = module => JSON.stringify({engine:engineOf(module),private:isPrivateModule(module),profile:module.profile,
  privateGrant:module.privateGrant,disabledSkillFiles:module.disabledSkillFiles,recipe:module.recipe});
const sameRoute = (a, b) => a && b && routeIdentity(a)===routeIdentity(b);
const sessionFields = ['module', 'dialogue', 'review', 'profile', 'mounted', 'body', 'baseContext', 'learningStamp', 'recovered', 'reviewHint', 'lastStamp', 'editWarning','persona'];

export function lobbySession(s) {
  async function refresh() {
    [s.modules, s.incidents] = await readOverview(s.workspace);
    s.resumeCards = await readResumeCards(s.modules);
  }

  async function readMount(target) {
    const next = await loadModuleContext(s.workspace, target, { managed: true });
    const visible = {
      id: target.id, name: target.name, status: next.status, foreground: target.foreground,
      checkpoint:next.checkpoint,engine:engineOf(target),private:isPrivateModule(target),evolvePaused:target.evolvePaused??false, state: next.state, hasMemory: next.hasMemory, hasGoal: Boolean(next.goal), loadedSkills: next.skills,
      goalDigest: next.goal?.digest,
    };
    return {
      ...next, learningStamp: await learningMaterialStamp(target.directory, next.skills),
      visible: { ...visible, ...await s.describeModule?.(target, visible), checkpointProjection:next.checkpoint,statusLine:next.checkpoint.title,checkpoint:next.checkpoint.nextAction??'' }
    };
  }

  async function mount(target) {
    if (s.parked?.module.id === target.id && sameRoute(s.parked.module, target)) {
      Object.assign(s, s.parked);
      s.parked = undefined;
      await s.reloadWorkspace(true);
      s.onChange();
      return;
    }
    await s.release();
    s.module = s.mounted = undefined;
    s.body = overview(s.modules, s.incidents);
    if (s.stopped) return;
    const nextReview = await moduleReview(s.workspace, target.directory);
    const stamp = await workspaceStamp(s.workspace, s.modules, target);
    const [next, nextQuotes, history] = await Promise.all([s.readMount(target), readQuotePools(s.workspace, target),
    isPrivateModule(target) ? [] : recoveryTurns(target.directory, nextReview.book.cursor, nextReview.book.closures,
      { restricted: engineOf(target) !== 'codex' || !trustedEngineering(target) })]);
    if (s.stopped) return;
    s.module = target; s.receiptPrivate=false;s.persona=await personaContext(s.workspace,target);
    s.review = nextReview;
    s.recovered = formatRecovery(history);

    s.profile = undefined;
    if (target.profile) {
      if (!s.desks.has(target.profile)) s.desks.set(target.profile, createProfileDesk({ file: target.profile }));
      s.profile = s.desks.get(target.profile);
    }
    s.reviewHint = s.review.brief();
    s.mounted = { ...next.visible, recent: history.at(-1) };
    s.learningStamp = next.learningStamp;
    s.baseContext = [next.context, s.recovered].filter(Boolean).join('\n\n');
    s.quotes = nextQuotes;
    s.lastStamp = stamp;
    s.workspaceUpdate = { modules: s.modules, incidents: s.incidents, focus: next.focus };
    const desk = s.profile;
    s.dialogue = createDialogue({
      workspace: s.workspace, directory: s.module.directory, context: s.baseContext, stewardContext: next.stewardContext, connect: s.connect,
      learning: target.id !== 'ops' && !isPrivateModule(target), moduleConfig:()=>s.module,
      foreground: () => s.module.foreground, proposeProfile: desk?.propose,
      retrieveProfile: engineOf(target)==='agy' && (target.privateGrant?.profileTopics?.length || target.foreground?.provider==='agy') && desk?.retrieve && (args=>{if(target.privateGrant&&!target.privateGrant.profileTopics.includes(args.topic))throw Error('此档案话题未获授权。');return desk.retrieve(args);})
    });
    s.body = moduleWelcome(s.module, next);
    s.onChange();
  }

  async function reloadWorkspace(force = false) {
    const stamp = await workspaceStamp(s.workspace, s.modules, s.module);
    if (!force && stamp === s.lastStamp) return;
    s.lastStamp = stamp;
    const [nextModules, nextIncidents] = await readOverview(s.workspace);
    const current = s.module && nextModules.find(({ id }) => id === s.module.id);
    if (s.module && !current) throw new Error(`当前模块 ${s.module.id} 的 module.yaml 不可用。`);
    s.routingChanged = Boolean(s.module && !sameRoute(s.module,current));
    if (s.routingChanged) {await s.dialogue?.close();throw new Error('模块的提供方或资料授权已更换。请先 /list 回大厅再进入，原话已保存。');}
    const [next, nextQuotes] = await Promise.all([current && s.readMount(current), readQuotePools(s.workspace, current)]);
    const focus = next ? next.focus : (await Promise.all([readFocus(s.workspace), readHygiene(s.workspace)]))[0];
    [s.modules, s.incidents] = [nextModules, nextIncidents];
    s.resumeCards = await readResumeCards(nextModules);
    s.quotes = nextQuotes;
    if (next) {
      s.module = current;
      s.mounted = { ...next.visible, recent: s.mounted?.recent };
      const persona=await personaContext(s.workspace,current);
      if(persona!==s.persona) {await s.dialogue.close();s.persona=persona; await s.mount(current);return;}
      const context = [next.context, s.recovered].filter(Boolean).join('\n\n');
      if (next.learningStamp !== s.learningStamp) s.dialogue.clearLearningTarget();
      s.learningStamp = next.learningStamp;
      s.baseContext = context; await s.dialogue.updateStewardContext(next.stewardContext);
      s.dialogue.updateContext(s.exam ? s.baseContext + '\n\n' + s.exam.overlay : s.baseContext);
    } else s.body = overview(s.modules, s.incidents);
    s.workspaceUpdate = { modules: s.modules, incidents: s.incidents, focus };
    s.editWarning = undefined;
  }

  async function refreshIfChanged() {
    try { await s.reloadWorkspace(); } catch (error) {
      s.dialogue?.clearLearningTarget();
      s.editWarning = `未刷新工作区：${error.message}`;
    }
  }

  async function release() {
    s.changeReceipt = undefined;
    s.clearExam();
    s.routingChanged = false;
    s.baseContext = '';
    s.learningStamp = undefined;
    s.recovered = s.reviewHint = '';
    s.profile = undefined;
    s.review = undefined;
    const previous = s.dialogue ?? s.parked?.dialogue;
    s.parked = undefined;
    s.dialogue = undefined;
    if (previous) await previous.close();
  }

  async function showLobby() {
    await s.refresh();
    const nextQuotes = await readQuotePools(s.workspace);
    if (s.module) {
      const latest = s.modules.find(m => m.id === s.module.id);
      if (!s.exam && !s.examRequest && !s.routingChanged && !s.draft && sameRoute(s.module, latest)) {
        s.parked = Object.fromEntries(sessionFields.map(key => [key, s[key]]));
        for (const key of sessionFields) s[key] = undefined;
      } else await s.release();
    }
    s.module = s.mounted = undefined;
    s.quotes = nextQuotes;
    s.lastStamp = undefined;
    s.body = overview(s.modules, s.incidents);
  }

  async function returnAfterArchive(message, result) {
    await s.release();
    s.changeReceipt = result;
    s.module = undefined;
    s.mounted = undefined;
    s.quotes = { global: s.quotes.global, local: [] };
    s.notice = message;
    try {
      await s.refresh();
      s.quotes = await readQuotePools(s.workspace);
    } catch (error) {
      s.notice += ` 总览刷新失败：${error.message}。修正后用 /list 重读。`;
    }
    s.body = overview(s.modules, s.incidents);
  }
  return { refresh, readMount, mount, reloadWorkspace, refreshIfChanged, release, showLobby, returnAfterArchive };
}
