import { buildExamContext, examOpeningPrompt, proposeExamSettlement, saveExamSettlement } from './exam.js';
import { withModuleLock } from './session-log.js';
import { readSkillByName, skillVersion } from './skills.js';
import { sameLearningTarget } from './learning-target.js';

export function lobbyExam(s) {
  function clearExam({ restoreContext = false } = {}) {
    s.examRequest = undefined;
    if (!s.exam) return;
    clearTimeout(s.exam.timer);
    s.exam = undefined;
    if (restoreContext && s.dialogue) {
      s.dialogue.updateContext(s.baseContext + '\n\n[EXAM 闭卷考核已结束，恢复常规对话模式。]');
    }
  }

  async function decideExam(input) {
    const choice = input.trim();
    if (choice === 'n') {
      const target = s.exam.settlement.file;
      s.clearExam({ restoreContext: true });
      s.body += `\n\n系统：已放弃写入 ${target}，考核已结束并恢复常规模式。`;
      return;
    }
    if (choice !== 'y') return;
    const settlement = s.exam.settlement;
    s.busy = true;
    s.onChange();
    const receipt = await withModuleLock(s.module.directory, () => saveExamSettlement(settlement));
    s.clearExam({ restoreContext: true });
    await s.reloadWorkspace(true);
    s.body += `\n\n系统：${receipt}`;
  }

  async function handleExam(action) {
    if (action.action === 'abort') {
      if (!s.exam && !s.examRequest) { s.notice = '当前未在 EXAM 考核模式。'; return; }
      s.clearExam({ restoreContext: true });
      s.body += '\n\n系统：已取消 EXAM 考核（未写入文件），已恢复常规模式。';
      return;
    }
    if (action.action === 'end') {
      if (!s.exam) { s.notice = '当前未在 EXAM 考核模式。用 /exam [时长] [主题] 开始闭卷考核。'; return; }
      await s.refreshIfChanged();
      if (s.editWarning) throw new Error(s.editWarning);
      if (s.exam.goalRequired && !s.mounted.hasGoal) throw new Error('本场使用的 goal.md 已移除，请恢复后再裁决，或用 /exam abort 取消。');
      s.busy = true;
      s.onChange();
      const session = await s.dialogue.getSession();
      if (!session || s.stopped || !s.exam) return;
      const slice = s.dialogue.transcript.slice(s.exam.transcriptStart);
      const settlement = await proposeExamSettlement({ module: s.module, exam: s.exam, session, transcript: slice });
      if (!s.stopped && s.exam) {
        if (settlement.kind === 'exam-unassessed') {
          s.clearExam({ restoreContext: true });
          s.body += '\n\n系统：本场未裁决，未写入考核回执或盲区。' + settlement.summary;
        } else s.exam.settlement = settlement;
      }
      return;
    }
    if (s.exam) {
      s.notice = '当前已在 EXAM 考核中；用 /exam end 结案落盘，或 /exam abort 取消。';
      return;
    }
    await s.refreshIfChanged();
    if (s.stopped || s.editWarning) return;
    if (s.routingChanged) throw Error('模块配置已变化，请重新进入后开考。');
    if (action.learningTarget && !sameLearningTarget(action.learningTarget, s.dialogue.learningTarget))
      throw Error('学习范围已变化，请重新预览当前目标。');
    const gate = await readSkillByName(s.workspace, s.module.directory, 'active-gate');
    if (!gate) throw new Error('未找到 active-gate Skill，请确认 workspace/global/skills/active-gate/SKILL.md 存在。');
    if (!s.mounted.hasGoal && !action.scope) {
      s.examRequest = action;
      s.notice = `本模块没有 goal.md。请确认本场考核侧重（拟${action.topic ? `考「${action.topic}」` : '沿用当前断点'}）和禁考项，回复后开始计时。`;
      return;
    }
    s.examRequest = undefined;
    const overlay = buildExamContext(gate.content, {
      module: s.module, topic: action.topic, durationLabel: action.durationLabel,
      goal: s.mounted.hasGoal, scope: action.scope, learningTarget: action.learningTarget
    });
    const started = {
      startedAt: Date.now(),
      durationMs: action.durationMs,
      durationLabel: action.durationLabel,
      topic: action.learningTarget?.ability ?? action.topic,
      learningTarget: action.learningTarget,
      goalRequired: s.mounted.hasGoal,
      gate: { id: gate.skill.id, path: gate.skill.contextPath, version: skillVersion(gate.content) },
      scope: action.scope,
      timedOut: false,
      timer: undefined,
      transcriptStart: s.dialogue.transcript.length,
      overlay,
      settlement: undefined,
    };
    const timer = setTimeout(() => {
      if (!s.exam || s.exam.timer !== timer || s.stopped) return;
      s.exam.timedOut = true;
      s.notice = 'EXAM 时间到：请收尾本轮回答后输入 /exam end 结案落盘。';
      s.onChange();
    }, action.durationMs);
    timer.unref?.();
    started.timer = timer;
    s.exam = started;
    s.dialogue.clearLearningTarget();
    s.dialogue.updateContext(s.baseContext + '\n\n' + overlay);
    s.onChange();
    await s.speak(examOpeningPrompt(started));
  }
  return { clearExam, decideExam, handleExam };
}
