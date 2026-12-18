// A few things in the opening new task (opening.ts) that can be tested in Node: which task a result from the computer maps to, and what the conversation page draws at this moment.
import type { Task } from '../../sync/ledger.ts';
import type { SendPhase } from '../../sync/sendPhase.ts';

type Ref = { task_id?: string; window?: string } | null | undefined;

/** Merged id of the task that opened: a new task's result gives the task id directly; Today "Start" gives a window id, matched back by this computer's tasks (it may only match on the next sync). */
export function openedTaskId(r: { task_id?: string; task_ref?: Ref }, pc: string, byRef: (ref: Ref) => string | null, qid: (pc: string, id: string) => string): string | null {
  if (r.task_id) return pc ? qid(pc, r.task_id) : r.task_id;
  return byRef(r.task_ref);
}

/**
 * What the conversation page says at the "Opening" moment:
 * opening: the computer is opening (spinner); slow: no acknowledgement in 5 seconds, "Still sending..."; queued: the computer is offline, opens once online;
 * failed: line dropped or no acknowledgement in 30 seconds, red text "Not delivered to computer" + "Send again"; expired: it expired; refused: the computer says it cannot open (red reason + "Go back and edit");
 * lost: that computer is not connected, nothing was sent at all (red text + "Go back and edit").
 */
export type OpeningLine = 'opening' | 'slow' | 'queued' | 'failed' | 'expired' | 'refused' | 'lost';
export function openingLine(o: { preparing: boolean; msgId: string | null; failed?: unknown }, phase: SendPhase | null): OpeningLine {
  if (o.failed) return 'refused';
  if (o.preparing) return 'opening';
  if (!o.msgId) return 'lost';
  if (phase === 'expired') return 'expired';
  if (phase === 'failed') return 'failed';
  if (phase === 'queued') return 'queued';
  if (phase === 'slow') return 'slow';
  return 'opening';
}

/** A message written while the computer is still opening: kept on the phone first, sent in order once the task has an id. */
export type QueuedSay = { text: string; at: number };

/**
 * While a new task has been sent but the computer has not yet put it in the ledger, what the conversation page uses as "this task":
 * the same set as the real conversation page, with data from the copy just sent first —
 * the name is the first line of your message (replaced by the window's own title once the computer has opened it), the project is the chosen one, model and thinking depth are those chosen on the new-task page. Counted as in progress, window open:
 * the input box works as usual. Everything else (usage, changes, checklist) does not exist yet.
 */
export function openingTask(o: { taskId?: string; text: string; projectName: string; at: number; model?: string; effort?: string }, modelLabel?: string): Task {
  const at = new Date(o.at).toISOString();
  return {
    id: o.taskId ?? '',
    name: o.text.split('\n')[0].trim(),
    project: o.projectName,
    stage: 'doing',
    busy: true,
    window: 'open',
    tier: 'official',
    last_activity: at,
    started_at: at,
    ...(o.model ? { model: o.model } : {}),
    ...(modelLabel ? { model_label: modelLabel } : {}),
    ...(o.effort ? { effort: o.effort } : {}),
  };
}

/** The draft text when going back to the writing page: the first message, followed by the ones written in the meantime (one per line), not one character lost. */
export function draftText(text: string, queued: { text: string }[] | undefined): string {
  return [text, ...(queued ?? []).map((q) => q.text)].filter((x) => x.trim() !== '').join('\n');
}

/**
 * Whether a message written in the meantime is still accepted: if the computer is still opening (spinner, still sending, offline waiting to come online) accept it and queue it; if it is known not to open or was not sent, do not accept (nowhere to hand it in).
 */
export const takesMore = (what: OpeningLine): boolean => what === 'opening' || what === 'slow' || what === 'queued';
