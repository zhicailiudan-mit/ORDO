import { liveIncidentNotice } from '../core/incidents.js';
export const label = view => ({codex:'Codex',claude:'Claude',agy:'agy'}[view.mounted?.engine??view.mounted?.foreground?.provider]??'Codex');
export const agentStart = view => '\n\n' + label(view) + ': ';
export const brief = (source) => source.replace(/^\uFEFF/u, '').replace(/<!--[\s\S]*?-->/gu, '').split(/\r?\n/)
  .map((line) => line.trim()).filter((line) => line && !/^(?:#{1,6}(?:\s|$)|[-*_]{3,}$)/u.test(line))
  .map((line) => line.replace(/^(?:[-*+]\s+|\d+[.)]\s+)/u, '').trim()).filter(Boolean).slice(0, 3);
export function unpack(view) {
  const [, module, mode, count] = /MODULE: (\S+) \| MODE: (\S+) \| HYGIENE: (?:CLEAN|DIRTY \((\d+)\))$/u
    .exec(view.header) ?? [];
  return {
    ...view, module, mode, count: Number(count ?? 0),
    text: view.approval ? view.body :
      [view.conversation, view.reply && label(view) + ': ' + view.reply, view.notice].filter(Boolean).join('\n\n')
  };
}
export function takeAlerts(text, incidents) {
  const alerts = [];
  for (const incident of incidents.toReversed()) {
    const { id, description, source, origin, history } = incident;
    const reopened = history?.at(-1)?.kind === 'reopen';
    if (!reopened && (source !== 'auto' || origin !== 'live')) continue;
    const suffix = '\n\n系统：' + liveIncidentNotice(incident);
    if (text.endsWith(suffix)) {
      text = text.slice(0, -suffix.length);
      alerts.unshift({ type: 'alert', text: reopened ? history.at(-1).reason : description, id, reopened });
    }
  }
  return [text, alerts];
}
