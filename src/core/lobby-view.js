import { isPrivateModule } from './modules.js';
import { latestMethod } from './change-view.js';
import { archivePreview } from './archive.js';
import { examSettlementPreview } from './exam.js';
import { openIncidents } from './incidents.js';
import { incidentOverview } from './overview.js';
import { resumeCard } from './resume-card.js';

export function lobbyView(s) {
  function examSnapshot() {
    if (!s.exam) return undefined;
    return {
      startedAt: s.exam.startedAt,
      durationMs: s.exam.durationMs,
      durationLabel: s.exam.durationLabel,
      topic: s.exam.topic,
      timedOut: s.exam.timedOut,
      settling: Boolean(s.exam.settlement),
      verdict: s.exam.settlement?.verdict,
    };
  }

  function snapshot() {
    const count = openIncidents(s.incidents).length;
    const hygiene = count ? `DIRTY (${count})` : 'CLEAN';
    const name = s.module?.id ?? 'lobby';
    const gate = name === 'ops' && count > 0;
    const mode = s.exam ? 'EXAM' : gate ? 'GATE' : 'EXPLORE';
    const approvalKind = s.draft ? 'archive' : s.exam?.settlement ? 'exam' : s.review?.approval ? 'evolution' : s.profile?.approval ? 'profile' : undefined;
    const active = s.dialogue ?? s.parked?.dialogue;
    const liveModuleId = (s.module ?? s.parked?.module)?.id;
    return {
      header: `[ORDO] MODULE: ${name} | MODE: ${mode} | HYGIENE: ${hygiene}`,
      compactHeader: `ORDO ${name} ${mode} ${hygiene}`,
      body: [
        gate && !s.draft && !s.exam?.settlement && incidentOverview(s.incidents) + '\n用 /incident close <ID> <回执文件> 结案。',
        s.draft ? archivePreview(s.draft) : s.exam?.settlement ? examSettlementPreview(s.exam.settlement) : (s.review?.preview || s.profile?.preview || s.body),
        s.reply && `${s.agentName()}: ${s.reply}`,
        s.notice,
        !approvalKind && s.reviewHint,
      ].filter(Boolean).join('\n\n'),
      home: !s.module,
      busy: s.busy,
      reviewRunning: s.closing, routingChanged: s.routingChanged,
      unsettledSession: Boolean(active?.completedTurns.length), liveModuleId, liveSessionId: active?.sessionId,
      resumeCard: resumeCard(s.resumeCards, liveModuleId, active?.completedTurns.length),
      approval: Boolean(approvalKind),
      approvalKind,
      exam: s.examSnapshot(),
      examRequest: s.examRequest,
      learningTarget: !s.exam && !s.examRequest && !s.routingChanged && !s.editWarning ? s.dialogue?.learningTarget ?? null : null,
      mounted: s.mounted, workspaceUpdate: s.workspaceUpdate, editWarning: s.editWarning, revising: s.revising, modules: s.modules, incidentRecords: s.incidents,
      lastJournalTurn: s.dialogue?.lastJournalTurn,
      latestChange: s.module && !s.exam && !s.examRequest && !s.routingChanged && !isPrivateModule(s.module) ? latestMethod(s.review?.book) : null,
      changeReceipt: s.module ? null : s.changeReceipt,receiptPrivate:Boolean(s.receiptPrivate),
      turnChange: s.module && !s.exam && !s.examRequest && !s.routingChanged && !isPrivateModule(s.module) ? s.dialogue?.turnChange ?? s.review?.turnChange ?? null : null,
      conversation: s.body, reply: s.reply, notice: s.notice, reviewHint: s.reviewHint, activeInput: s.activeInput, briefVersion: s.briefVersion, quotes: s.quotes,
      stopped: s.stopped,
    };
  }
  return { examSnapshot, snapshot };
}
