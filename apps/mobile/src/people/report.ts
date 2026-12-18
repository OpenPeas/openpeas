// The report that is sent (POST /v1/reports, REPORT_CONTEXT in the server http-input.ts): the reported party is written as an account id, and a person from the web is written as his account, not the id of that conversation;
// at most one source: if attached to a task, that task; for the web, his account; for in-app messages nothing needs to be written. Pure function, testable under Node.
import type { ReportBody, ReportReason } from './api.ts';
import type { ContactView } from './model.ts';

export type ReportFrom = { reason: ReportReason; note?: string; ask_id?: string; attach?: { msg_id: string; text: string; sent_at: string }[] };
/** What a report carries for a message: that message is always carried; if ticked, the last few are carried too, without repeating that message if it is among them */
export const withRecent = (one: { msg_id: string; text: string; sent_at: string }, recent: { msg_id: string; text: string; sent_at: string }[]) =>
  recent.some((m) => m.msg_id === one.msg_id) ? recent : [...recent, one];
export function reportBody(peer: string, c: Pick<ContactView, 'web'> | undefined, x: ReportFrom): ReportBody {
  const visitor = c?.web?.visitor;
  // this server field does not accept newlines, at most 500 characters
  const note = x.reason === 'other' ? (x.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 500) : '';
  return {
    target_account: visitor ?? peer,
    reason: x.reason,
    ...(note ? { note } : {}),
    context: x.ask_id ? { ask_id: x.ask_id } : visitor ? { thread: visitor } : {},
    ...(x.attach?.length ? { attach_messages: x.attach.map((m) => ({ ...m, text: m.text.slice(0, 4000) })) } : {}),
  };
}
