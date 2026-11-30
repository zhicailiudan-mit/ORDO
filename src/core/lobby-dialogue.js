import { isPrivateModule } from './modules.js';
import { liveIncidentNotice, openIncidents, recordAutoIncidents } from './incidents.js';

export function lobbyDialogue(s) {
  async function speak(input, attachments, excerpt) {
    await s.refreshIfChanged();
    if (s.stopped) return;
    if (s.routingChanged) throw Error('模块的提供方或档案目标已更换。请先 /list 再进入。');
    const current = s.dialogue;
    s.activeInput = input;
    s.body += `\n\n你: ${input}`;
    s.busy = true;
    s.onChange();
    let result;
    try {
      result = await current.speak(input, (text) => { s.reply = text; s.onChange(); }, attachments, {
        mode: s.exam ? 'EXAM' : s.module.id === 'ops' && openIncidents(s.incidents).length ? 'GATE' : 'EXPLORE',
        boundSkills: s.exam ? [s.exam.gate] : [], excerpt,
        index: !s.exam && !isPrivateModule(s.module) ? {
          skills: s.mounted.loadedSkills.map(s => s.contextPath), resources: Object.keys(s.module.resources ?? {}),
          context: [...(s.mounted.hasGoal ? ['goal.md · 目标摘要与标题索引'] : []), 'state.md · 当前断点', ...(s.mounted.hasMemory ? ['memory.md · 模块记忆'] : [])],
        } : undefined,
      });
      if (!result) return;
      s.body += result.text ? `\n\n${s.agentName()}: ${result.text}` : `\n\n${s.agentName()} 没有返回文本。`;
      if (result.notice) s.notice = result.notice;
      if (result.notice && !s.stopped) { await s.review.reload(); s.reviewHint = s.review.brief(); await s.refreshIfChanged(); }
    } catch (error) {
      if (s.reply) s.body += `\n\n${s.agentName()}: ${s.reply}`;
      throw error;
    } finally {
      s.reply = '';
    }
    if (isPrivateModule(s.module) || s.module.evolvePaused) return;
    if ((!result.flags.length && !result.reopens.length) || s.stopped) return;
    try {
      const update = await recordAutoIncidents(s.workspace, result.flags, result.reopens);
      s.incidents = update.incidents;
      for (const description of result.flags) current.signaled.add(description);
      const affected = new Set([...update.added, ...update.reopened].map(({ id }) => id));
      for (const incident of s.incidents) if (affected.has(incident.id)) {
        current.signaled.add(incident.description);
        s.body += '\n\n系统：' + liveIncidentNotice(incident);
      }
    } catch (error) {
      s.body += `\n\n系统：卫生提醒未记账：${error.message}`;
    }
    s.onChange();
  }
  return { speak };
}
