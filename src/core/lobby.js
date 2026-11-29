import { openModuleSession } from '../adapters/module-session.js';
import { latestMethod } from './change-view.js';
import { createProfileDesk } from './profile.js';
import { archivePreview, proposeArchive } from './archive.js';
import { saveArchive } from './archive-files.js';
import { loadModuleContext, readFocus } from './context.js';
import { createDialogue } from './dialogue.js';
import { buildExamContext, examOpeningPrompt, examSettlementPreview, proposeExamSettlement, saveExamSettlement } from './exam.js';
import { resolveOpenTarget } from './open-target.js';
import { workspaceStamp } from './workspace-refresh.js';
import { readHygiene } from './hygiene.js';
import { addQuote, readQuotePools } from './quotes.js';
import { changeIncidents, liveIncidentNotice, openIncidents, recordAutoIncidents } from './incidents.js';
import { incidentOverview, moduleWelcome, overview, readOverview } from './overview.js';
import { savedProgress } from './progress.js';
import { moduleReview } from './module-review.js';
import { formatRecovery, recoveryTurns, withModuleLock } from './session-log.js';
import { findModule, routeInput } from './router.js';
import { readSkillByName, skillVersion } from './skills.js';
import { learningMaterialStamp, sameLearningTarget } from './learning-target.js';

export async function openLobby(workspace, { connect = openModuleSession, openFile, describeModule, initialModule } = {}) {
  let modules;
  let incidents;
  let module;
  let dialogue;
  let baseContext = '';
  let review, profile, changeReceipt, closing = false, recovered = '', reviewHint = '';
  const desks = new Map();
  let exam, examRequest, learningStamp;
  let body = '';
  let notice = '';
  let reply = '';
  let busy = false;
  let inFlight;
  let reloading = false;
  let stopped = false;
  let onChange = () => {};
  let draft;
  let mounted, workspaceUpdate, lastStamp, editWarning, revising = false;
  let routingChanged = false;
  let activeInput, briefVersion = 0;
  let quotes;
  function examSnapshot() {
    if (!exam) return undefined;
    return {
      startedAt: exam.startedAt,
      durationMs: exam.durationMs,
      durationLabel: exam.durationLabel,
      topic: exam.topic,
      timedOut: exam.timedOut,
      settling: Boolean(exam.settlement),
      verdict: exam.settlement?.verdict,
    };
  }

  const agentName=()=>module?.foreground?.provider==='agy'?'agy':'Codex';

  function snapshot() {
    const count = openIncidents(incidents).length;
    const hygiene = count ? `DIRTY (${count})` : 'CLEAN';
    const name = module?.id ?? 'lobby';
    const gate = name === 'ops' && count > 0;
    const mode = exam ? 'EXAM' : gate ? 'GATE' : 'EXPLORE';
    const approvalKind = draft ? 'archive' : exam?.settlement ? 'exam' : review?.approval ? 'evolution' : profile?.approval ? 'profile' : undefined;
    return {
      header: `[ORDO] MODULE: ${name} | MODE: ${mode} | HYGIENE: ${hygiene}`,
      compactHeader: `ORDO ${name} ${mode} ${hygiene}`,
      body: [
        gate && !draft && !exam?.settlement && incidentOverview(incidents) + '\n用 /incident close <ID> <回执文件> 结案。',
        draft ? archivePreview(draft) : exam?.settlement ? examSettlementPreview(exam.settlement) : (review?.preview || profile?.preview || body),
        reply && `${agentName()}: ${reply}`,
        notice,
        !approvalKind && reviewHint,
      ].filter(Boolean).join('\n\n'),
      home: !module,
      busy,
      reviewRunning: closing, routingChanged,
      unsettledSession:Boolean(dialogue?.liveSession && dialogue.completedTurns.length),
      approval: Boolean(approvalKind),
      approvalKind,
      exam: examSnapshot(),
      examRequest,
      learningTarget: !exam && !examRequest && !routingChanged && !editWarning ? dialogue?.learningTarget ?? null : null,
      mounted, workspaceUpdate, editWarning, revising, modules, incidentRecords: incidents,
      lastJournalTurn:dialogue?.lastJournalTurn,
      latestChange:module && !exam && !examRequest && !routingChanged && module.foreground?.provider!=='agy' ? latestMethod(review?.book) : null,
      changeReceipt:module ? null : changeReceipt,
      turnChange:module && !exam && !examRequest && !routingChanged && module.foreground?.provider!=='agy' ? dialogue?.turnChange ?? review?.turnChange ?? null : null,
      conversation: body, reply, notice, reviewHint, activeInput, briefVersion, quotes,
      stopped,
    };
  }

  function clearExam({ restoreContext = false } = {}) {
    examRequest = undefined;
    if (!exam) return;
    clearTimeout(exam.timer);
    exam = undefined;
    if (restoreContext && dialogue) {
      dialogue.updateContext(baseContext + '\n\n[EXAM 闭卷考核已结束，恢复常规对话模式。]');
    }
  }

  async function refresh() {
    [modules, incidents] = await readOverview(workspace);
  }

  async function readMount(target) {
    const next = await loadModuleContext(workspace, target, { managed: true });
    const visible = {
      id: target.id, name: target.name, status: next.status, foreground: target.foreground,
      state: next.state, hasMemory: next.hasMemory, hasGoal: Boolean(next.goal), loadedSkills: next.skills,
      goalDigest:next.goal?.digest,
    };
    return { ...next, learningStamp: await learningMaterialStamp(target.directory, next.skills),
      visible: { ...visible, ...await describeModule?.(target, visible) } };
  }

  async function mount(target) {
    const nextReview = await moduleReview(workspace,target.directory);
    const stamp = await workspaceStamp(workspace, modules, target);
    const [next, nextQuotes, history] = await Promise.all([readMount(target), readQuotePools(workspace, target),
      target.foreground?.provider === 'agy' ? [] : recoveryTurns(target.directory, nextReview.book.cursor,nextReview.book.closures)]);
    if (!stopped) await release();
    if (stopped) return;
    module = target;
    review = nextReview;
    recovered = formatRecovery(history);

    profile = undefined;
    if (target.profile) {
      if (!desks.has(target.profile)) desks.set(target.profile,createProfileDesk({file:target.profile}));
      profile=desks.get(target.profile);
    }
    reviewHint = review.brief();
    mounted = { ...next.visible, recent: history.at(-1) };
    learningStamp = next.learningStamp;
    baseContext = [next.context, recovered].filter(Boolean).join('\n\n');
    quotes = nextQuotes;
    lastStamp = stamp;
    workspaceUpdate = { modules, incidents, focus: next.focus };
    const desk=profile;
    dialogue = createDialogue({ workspace, directory: module.directory, context: baseContext, stewardContext:next.stewardContext, connect,
      learning: target.id !== 'ops' && target.foreground?.provider !== 'agy',
      foreground: () => module.foreground, proposeProfile:desk?.propose,
      retrieveProfile:target.foreground?.provider==='agy' && desk?.retrieve });
    body = moduleWelcome(module, next);
    onChange();
  }

  async function reloadWorkspace(force = false) {
    const stamp = await workspaceStamp(workspace, modules, module);
    if (!force && stamp === lastStamp) return;
    lastStamp = stamp;
    const [nextModules, nextIncidents] = await readOverview(workspace);
    const current = module && nextModules.find(({ id }) => id === module.id);
    if (module && !current) throw new Error(`当前模块 ${module.id} 的 module.yaml 不可用。`);
    routingChanged = Boolean(module && ((module.foreground?.provider ?? 'codex') !== (current.foreground?.provider ?? 'codex') || module.profile !== current.profile));
    if (routingChanged) throw new Error('模块的提供方或档案目标已更换。请先 /list 回大厅再进入，原话已保存。');
    const [next, nextQuotes] = await Promise.all([current && readMount(current), readQuotePools(workspace, current)]);
    const focus = next ? next.focus : (await Promise.all([readFocus(workspace), readHygiene(workspace)]))[0];
    [modules, incidents] = [nextModules, nextIncidents];
    quotes = nextQuotes;
    if (next) {
      module = current;
      mounted = { ...next.visible, recent:mounted?.recent };
      const context = [next.context, recovered].filter(Boolean).join('\n\n');
      if (next.learningStamp !== learningStamp) dialogue.clearLearningTarget();
      learningStamp = next.learningStamp;
      baseContext = context; await dialogue.updateStewardContext(next.stewardContext);
      dialogue.updateContext(exam ? baseContext + '\n\n' + exam.overlay : baseContext);
    } else body = overview(modules, incidents);
    workspaceUpdate = { modules, incidents, focus };
    editWarning = undefined;
  }

  async function refreshIfChanged() {
    try { await reloadWorkspace(); } catch (error) {
      dialogue?.clearLearningTarget();
      editWarning = `未刷新工作区：${error.message}`;
    }
  }

  async function release() {
    changeReceipt=undefined;
    clearExam();
    routingChanged = false;
    baseContext = '';
    learningStamp = undefined;
    recovered = reviewHint = '';
    profile = undefined;
    review = undefined;
    const previous = dialogue;
    dialogue = undefined;
    if (previous) await previous.close();
  }

  async function returnAfterArchive(message, result) {
    await release();
    changeReceipt=result;
    module = undefined;
    mounted = undefined;
    quotes = { global: quotes.global, local: [] };
    notice = message;
    try {
      await refresh();
      quotes = await readQuotePools(workspace);
    } catch (error) {
      notice += ` 总览刷新失败：${error.message}。修正后用 /list 重读。`;
    }
    body = overview(modules, incidents);
  }

  async function decideExam(input) {
    const choice = input.trim();
    if (choice === 'n') {
      const target = exam.settlement.file;
      clearExam({ restoreContext: true });
      body += `\n\n系统：已放弃写入 ${target}，考核已结束并恢复常规模式。`;
      return;
    }
    if (choice !== 'y') return;
    const settlement = exam.settlement;
    busy = true;
    onChange();
    const receipt = await withModuleLock(module.directory, () => saveExamSettlement(settlement));
    clearExam({ restoreContext: true });
    await reloadWorkspace(true);
    body += `\n\n系统：${receipt}`;
  }

  async function decide(input) {
    if (exam?.settlement) return decideExam(input);
    const choice = input.trim();
    if (review?.approval) {
      busy = true;
      revising = /^other\s/u.test(choice);
      onChange();
      await refreshIfChanged();
      if(routingChanged) {notice='提供方或档案位置已改变。请回大厅再进入，尚未处理提案。'; return;}
      const message = await review.decide(choice, dialogue.liveSession);
      notice = message;
      reviewHint = review.brief();
      if (!review.approval) await refreshIfChanged();
      return;
    }
    if (profile?.approval && !draft) {
      await refreshIfChanged();
      if (routingChanged) {notice='档案目标已改变，请先回大厅再进入。'; return;}
      notice=await profile.decide(choice);
      if (!profile.approval) await refreshIfChanged();
      return;
    }
    if (choice === 'n') {
      draft = undefined;
      return returnAfterArchive('已丢弃归档草案，没有写入。');
    }
    const correction = /^other\s+([\s\S]+)$/u.exec(choice)?.[1]?.trim();
    if (correction) {
      busy = revising = true;
      notice = '';
      onChange();
      try {
        await refreshIfChanged();
        if (editWarning) throw new Error(editWarning);
        const session = await dialogue.getSession();
        if (session && !stopped) {
          const previous = draft;
          const revised = await proposeArchive(workspace, module.directory, session, dialogue.transcript, dialogue.signaled,
            { previous, instructions: correction });
          if (!stopped) draft = revised;
        }
      } catch (error) {
        notice = `修订未完成，保留原草案：${error.message}`;
      }
      return;
    }
    if (choice !== 'y') return;
    const approved = draft;
    if (!approved.changes.length) {
      draft = undefined;
      return returnAfterArchive(['本次没有需要保存的变更。', approved.advisory].filter(Boolean).join('\n'));
    }
    busy = true;
    onChange();
    let warning;
    try {
      warning = await withModuleLock(approved.directory, () => saveArchive(approved));
    } catch (error) {
      notice = `归档未完成：${error.message}`;
      draft = undefined;
      return;
    }
    draft = undefined;
    await returnAfterArchive([`已保存：${approved.changes.map(({ file }) => file).join('、')}。${warning ?? ''}`, approved.advisory].filter(Boolean).join('\n'));
  }

  async function speak(input, attachments, excerpt) {
    await refreshIfChanged();
    if (stopped) return;
    if (routingChanged) throw Error('模块的提供方或档案目标已更换。请先 /list 再进入。');
    const current = dialogue;
    activeInput = input;
    body += `\n\n你: ${input}`;
    busy = true;
    onChange();
    let result;
    try {
      result = await current.speak(input, (text) => { reply = text; onChange(); }, attachments, {
        mode: exam ? 'EXAM' : module.id === 'ops' && openIncidents(incidents).length ? 'GATE' : 'EXPLORE',
        boundSkills: exam ? [exam.gate] : [], excerpt,
        index: !exam && module.foreground?.provider !== 'agy' ? {
          skills: mounted.loadedSkills.map(s => s.contextPath), resources: Object.keys(module.resources ?? {}),
          context:[...(mounted.hasGoal?['goal.md · 目标摘要与标题索引']:[]),'state.md · 当前断点',...(mounted.hasMemory?['memory.md · 模块记忆']:[])],
        } : undefined,
      });
      if (!result) return;
      body += result.text ? `\n\n${agentName()}: ${result.text}` : `\n\n${agentName()} 没有返回文本。`;
      if (result.notice) notice=result.notice;
      if (result.notice && !stopped) {await review.reload(); reviewHint=review.brief(); await refreshIfChanged();}
    } catch (error) {
      if (reply) body += `\n\n${agentName()}: ${reply}`;
      throw error;
    } finally {
      reply = '';
    }
    if ((!result.flags.length && !result.reopens.length) || stopped) return;
    try {
      const update = await recordAutoIncidents(workspace, result.flags, result.reopens);
      incidents = update.incidents;
      for (const description of result.flags) current.signaled.add(description);
      const affected = new Set([...update.added, ...update.reopened].map(({ id }) => id));
      for (const incident of incidents) if (affected.has(incident.id)) {
        current.signaled.add(incident.description);
        body += '\n\n系统：' + liveIncidentNotice(incident);
      }
    } catch (error) {
      body += `\n\n系统：卫生提醒未记账：${error.message}`;
    }
    onChange();
  }

  async function handleExam(action) {
    if (action.action === 'abort') {
      if (!exam && !examRequest) { notice = '当前未在 EXAM 考核模式。'; return; }
      clearExam({ restoreContext: true });
      body += '\n\n系统：已取消 EXAM 考核（未写入文件），已恢复常规模式。';
      return;
    }
    if (action.action === 'end') {
      if (!exam) { notice = '当前未在 EXAM 考核模式。用 /exam [时长] [主题] 开始闭卷考核。'; return; }
      await refreshIfChanged();
      if (editWarning) throw new Error(editWarning);
      if (exam.goalRequired && !mounted.hasGoal) throw new Error('本场使用的 goal.md 已移除，请恢复后再裁决，或用 /exam abort 取消。');
      busy = true;
      onChange();
      const session = await dialogue.getSession();
      if (!session || stopped || !exam) return;
      const slice = dialogue.transcript.slice(exam.transcriptStart);
      const settlement = await proposeExamSettlement({ module, exam, session, transcript: slice });
      if (!stopped && exam) {
        if (settlement.kind === 'exam-unassessed') {
          clearExam({restoreContext:true});
          body += '\n\n系统：本场未裁决，未写入考核回执或盲区。' + settlement.summary;
        } else exam.settlement = settlement;
      }
      return;
    }
    if (exam) {
      notice = '当前已在 EXAM 考核中；用 /exam end 结案落盘，或 /exam abort 取消。';
      return;
    }
    await refreshIfChanged();
    if (stopped || editWarning) return;
    if (routingChanged) throw Error('模块配置已变化，请重新进入后开考。');
    if (action.learningTarget && !sameLearningTarget(action.learningTarget, dialogue.learningTarget))
      throw Error('学习范围已变化，请重新预览当前目标。');
    const gate = await readSkillByName(workspace, module.directory, 'active-gate');
    if (!gate) throw new Error('未找到 active-gate Skill，请确认 workspace/global/skills/active-gate/SKILL.md 存在。');
    if (!mounted.hasGoal && !action.scope) {
      examRequest = action;
      notice = `本模块没有 goal.md。请确认本场考核侧重（拟${action.topic ? `考「${action.topic}」` : '沿用当前断点'}）和禁考项，回复后开始计时。`;
      return;
    }
    examRequest = undefined;
    const overlay = buildExamContext(gate.content, { module, topic: action.topic, durationLabel: action.durationLabel,
      goal: mounted.hasGoal, scope: action.scope, learningTarget: action.learningTarget });
    const started = {
      startedAt: Date.now(),
      durationMs: action.durationMs,
      durationLabel: action.durationLabel,
      topic: action.learningTarget?.ability ?? action.topic,
      learningTarget: action.learningTarget,
      goalRequired: mounted.hasGoal,
      gate: { id: gate.skill.id, path: gate.skill.contextPath, version: skillVersion(gate.content) },
      scope: action.scope,
      timedOut: false,
      timer: undefined,
      transcriptStart: dialogue.transcript.length,
      overlay,
      settlement: undefined,
    };
    const timer = setTimeout(() => {
      if (!exam || exam.timer !== timer || stopped) return;
      exam.timedOut = true;
      notice = 'EXAM 时间到：请收尾本轮回答后输入 /exam end 结案落盘。';
      onChange();
    }, action.durationMs);
    timer.unref?.();
    started.timer = timer;
    exam = started;
    dialogue.clearLearningTarget();
    dialogue.updateContext(baseContext + '\n\n' + overlay);
    onChange();
    await speak(examOpeningPrompt(started));
  }

  async function act(input, attachments, asMessage, learningTarget) {
    const localClose = !asMessage && input.trim() === '/close';
    if ((draft || exam?.settlement || ((review?.approval || profile?.approval) && !localClose)) && input.trim() !== '/quit') return decide(input);
    const action = asMessage && module ? { type: 'message', text: input } : routeInput(input, modules, module, { inExam: Boolean(exam) });
    notice = '';
    switch (action.type) {
      case 'quit':
        stopped = true;
        draft = undefined;
        await release();
        return;
      case 'open': {
        if (!openFile) throw new Error('/open 需要交互式终端。');
        await refreshIfChanged();
        const target = await resolveOpenTarget(workspace, module, action.target);
        await openFile(target);
        if (target.initialContent !== undefined) await refreshIfChanged();
        notice = target.url ? '已交给浏览器打开网页。' : target.page ? `已打开 PDF 第 ${target.page} 页。`
          : target.repository ? '已交给 Zed 打开资料根。' : `已交给 Zed：${target.paths[0]}${target.line ? `:${target.line}` : ''}`;
        return;
      }
      case 'exam':
        if (module.foreground?.provider==='agy') {notice='私人交流模块不进行 EXAM 考核。'; return;}
        if (learningTarget !== undefined) {
          if (action.action !== 'start' || action.topic || attachments?.length || !sameLearningTarget(learningTarget, dialogue.learningTarget))
            throw Error('学习范围已变化，请重新预览当前目标。');
          action.learningTarget = dialogue.learningTarget;
        }
        await handleExam(action);
        return;
      case 'profile': {
        await refreshIfChanged();
        if (routingChanged) throw Error('档案目标已更换，请先回大厅再进入。');
        const discuss=await profile.discuss(action.text);
        if (discuss) return speak(discuss.question,[],discuss.excerpt);
        notice=await profile.command(action.text);
        return;
      }
      case 'evolve':
        notice = await review.command(action.command);
        reviewHint = review.brief();
        return;
      case 'close': {
        if (exam) {
          notice = '当前处于 EXAM 考核中，请先用 /exam end 结案落盘，或用 /exam abort 取消后再 /close。';
          return;
        }
        if (!action.review || module.foreground?.provider==='agy') {
          const current=dialogue, directory=module.directory;
          await refreshIfChanged();
          const privateModule=module.foreground?.provider==='agy' || routingChanged;
          let receipt=privateModule?'已结束本次交流。':'';
          if (current.completedTurns.length) {
            busy=closing=true; notice='正在请本模块原会话收尾…'; onChange();
            try {
              receipt=await review.finish(current,privateModule,()=>!stopped && !routingChanged && current===dialogue);
            } finally {closing=false;}
          }
          if (stopped) return;
          if (current.lostTurns) receipt+=' 原先失联会话的原话保留，未另建线程补审。';
          const summary = privateModule?'':await savedProgress(directory);
          return returnAfterArchive([receipt,summary].filter(Boolean).join('\n\n'), privateModule ? null : review.changeReceipt);
        }
        const current = dialogue;
        if (!current?.transcript.length) {
          notice = '当前模块没有可结算的对话；可以用 /list 回大厅。';
          return;
        }
        if (!current.liveSession || current.lostTurns) {
          notice='深度归档需要完整的原会话。原话已保存；未新建线程重审，可用 /close 结束。';
          return;
        }
        await refreshIfChanged();
        if (editWarning) throw new Error(editWarning);
        busy = true;
        onChange();
        const directory = module.directory;
        const session = current.liveSession;
        if (!session || stopped) return;
        const proposed = await proposeArchive(workspace, directory, session, current.transcript, current.signaled);
        if (!stopped) {
          if (proposed.changes.length) draft = proposed;
          else await returnAfterArchive(['本次没有需要保存的变更。', proposed.advisory].filter(Boolean).join('\n'));
        }
        return;
      }
      case 'lobby': {
        await refresh();
        const nextQuotes = await readQuotePools(workspace);
        await release();
        module = undefined;
        mounted = undefined;
        quotes = nextQuotes;
        lastStamp = undefined;
        body = overview(modules, incidents);
        return;
      }
      case 'brief':
        await reloadWorkspace(true);
        briefVersion++;
        return;
      case 'mount':
        if (action.module.id !== module?.id) {
          await refreshIfChanged();
          const latest = findModule(modules, action.module.id);
          if (!latest) throw new Error('模块已移除，请用 /list 查看可用模块。');
          await mount(latest);
          if (stopped) return;
        } else if (action.text === undefined) {
          notice = `已在 ${module.id} · ${module.name}，当前对话保留。`;
        }
        if (action.text !== undefined) await speak(action.text, attachments);
        return;
      case 'message':
        if (examRequest) return handleExam({ ...examRequest, scope: action.text.trim() });
        await speak(action.text, attachments);
        return;
      case 'quote':
        quotes = await addQuote(workspace, module, action);
        notice = action.global ? '已加入全局等待语录。' : '已加入当前模块的等待语录。';
        return;
      case 'incident': {
        const updated = await changeIncidents(workspace, action);
        incidents = updated.incidents;
        if (!module) body = overview(modules, incidents);
        notice = updated.message ?? incidentOverview(incidents, { audit: true });
        return;
      }
      case 'notice':
        notice = action.text;
        return;
      case 'choose':
        body = overview(modules, incidents);
        notice = '请先输入模块编号、/use <模块 ID>，或用 @<模块 ID> <问题> 直接提问。';
    }
  }

  function run(operation) {
    inFlight = Promise.resolve().then(operation).catch((error) => {
      const message = '错误：' + error.message;
      if (!module || draft || exam?.settlement || review?.approval) notice = message;
      else body += '\n\n' + message;
    }).finally(() => {
      busy = revising = reloading = false;
      activeInput = undefined;
      inFlight = undefined;
      onChange();
    });
    return inFlight;
  }

  function submit(input, { attachments, asMessage, learningTarget } = {}) {
    if (stopped || !input.trim()) return;
    if (inFlight) return reloading ? inFlight.then(() => submit(input, { attachments, asMessage, learningTarget })) : undefined;
    return run(() => act(input, attachments, asMessage, learningTarget));
  }

  await refresh();
  if (initialModule !== undefined) {
    const target = findModule(modules, initialModule);
    if (!target) throw new Error(`没有模块「${initialModule}」。可用模块：${modules.map(({ id }) => id).join('、') || '无'}。`);
    await mount(target);
  } else {
    body = overview(modules, incidents);
    lastStamp = await workspaceStamp(workspace, modules);
    quotes = await readQuotePools(workspace);
  }
  return {
    snapshot,
    turnChange(id) {return module && !exam && !examRequest && !routingChanged && module.foreground?.provider!=='agy' ? review?.changeFor(id) ?? null : null;},
    turnInput(id) {return !exam && !examRequest && !routingChanged && module ? dialogue?.readTurnInput(id) ?? null : null;},
    listen(listener) {
      onChange = listener;
      return () => { onChange = () => {}; };
    },
    submit,
    checkWorkspace() {
      if (stopped) return;
      if (inFlight) return inFlight;
      reloading = true;
      return run(refreshIfChanged);
    },
    async shutdown() {
      stopped = true;
      await Promise.all([release(), inFlight]);
    },
  };
}
