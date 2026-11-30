import { isPrivateModule } from './modules.js';
import { proposeArchive } from './archive.js';
import { saveArchive } from './archive-files.js';
import { savedProgress } from './progress.js';
import { withModuleLock } from './session-log.js';

export function lobbyArchive(s) {
  async function decide(input) {
    if (s.exam?.settlement) return s.decideExam(input);
    const choice = input.trim();
    if (s.review?.approval) {
      s.busy = true;
      s.revising = /^other\s/u.test(choice);
      s.onChange();
      await s.refreshIfChanged();
      if (s.routingChanged) { s.notice = '提供方或档案位置已改变。请回大厅再进入，尚未处理提案。'; return; }
      const message = await s.review.decide(choice, s.dialogue.liveSession);
      s.notice = message;
      s.reviewHint = s.review.brief();
      if (!s.review.approval) await s.refreshIfChanged();
      return;
    }
    if (s.profile?.approval && !s.draft) {
      await s.refreshIfChanged();
      if (s.routingChanged) { s.notice = '档案目标已改变，请先回大厅再进入。'; return; }
      s.notice = await s.profile.decide(choice);
      if (!s.profile.approval) await s.refreshIfChanged();
      return;
    }
    if (choice === 'n') {
      s.draft = undefined;
      return s.returnAfterArchive('已丢弃归档草案，没有写入。');
    }
    const correction = /^other\s+([\s\S]+)$/u.exec(choice)?.[1]?.trim();
    if (correction) {
      s.busy = s.revising = true;
      s.notice = '';
      s.onChange();
      try {
        await s.refreshIfChanged();
        if (s.editWarning) throw new Error(s.editWarning);
        const session = await s.dialogue.getSession();
        if (session && !s.stopped) {
          const previous = s.draft;
          const revised = await proposeArchive(s.workspace, s.module.directory, session, s.dialogue.transcript, s.dialogue.signaled,
            { previous, instructions: correction });
          if (!s.stopped) s.draft = revised;
        }
      } catch (error) {
        s.notice = `修订未完成，保留原草案：${error.message}`;
      }
      return;
    }
    if (choice !== 'y') return;
    const approved = s.draft;
    if (!approved.changes.length) {
      s.draft = undefined;
      return s.returnAfterArchive(['本次没有需要保存的变更。', approved.advisory].filter(Boolean).join('\n'));
    }
    s.busy = true;
    s.onChange();
    let warning;
    try {
      warning = await withModuleLock(approved.directory, () => saveArchive(approved));
    } catch (error) {
      s.notice = `归档未完成：${error.message}`;
      s.draft = undefined;
      return;
    }
    s.draft = undefined;
    await s.returnAfterArchive([`已保存：${approved.changes.map(({ file }) => file).join('、')}。${warning ?? ''}`, approved.advisory].filter(Boolean).join('\n'));
  }

  async function closeModule(action) {
    if (s.exam) {
      s.notice = '当前处于 EXAM 考核中，请先用 /exam end 结案落盘，或用 /exam abort 取消后再 /close。';
      return;
    }
    if (!action.review || isPrivateModule(s.module)) {
      const current = s.dialogue, directory = s.module.directory;
      await s.refreshIfChanged();
      const privateModule = isPrivateModule(s.module) || s.routingChanged;
      let receipt = privateModule ? '已结束本次交流。' : '';
      if (current.completedTurns.length) {
        s.busy = s.closing = true; s.notice = '正在请本模块原会话收尾…'; s.onChange();
        try {
          receipt = await s.review.finish(current, privateModule, () => !s.stopped && !s.routingChanged && current === s.dialogue);
        } finally { s.closing = false; }
      }
      if (s.stopped) return;
      if (current.lostTurns) receipt += ' 原先失联会话的原话保留，未另建线程补审。';
      const summary = privateModule ? '' : await savedProgress(directory);
      s.receiptPrivate=privateModule;
      return s.returnAfterArchive([receipt, summary].filter(Boolean).join('\n\n'), privateModule ? null : s.review.changeReceipt);
    }
    const current = s.dialogue;
    if (!current?.transcript.length) {
      s.notice = '当前模块没有可结算的对话；可以用 /list 回大厅。';
      return;
    }
    if (!current.liveSession || current.lostTurns) {
      s.notice = '深度归档需要完整的原会话。原话已保存；未新建线程重审，可用 /close 结束。';
      return;
    }
    await s.refreshIfChanged();
    if (s.editWarning) throw new Error(s.editWarning);
    s.busy = true;
    s.onChange();
    const directory = s.module.directory;
    const session = current.liveSession;
    if (!session || s.stopped) return;
    const proposed = await proposeArchive(s.workspace, directory, session, current.transcript, current.signaled);
    if (!s.stopped) {
      if (proposed.changes.length) s.draft = proposed;
      else await s.returnAfterArchive(['本次没有需要保存的变更。', proposed.advisory].filter(Boolean).join('\n'));
    }
    return;

  }
  return { decide, closeModule };
}
