// Task page: one column, most recently started on top, and how each row is written. Pure functions, tested in Node.
import { askedLine, taskTitle, type Card, type Project, type Task } from '../../sync/ledger.ts';
import { fmtTok, fmtUsd } from '../me/usageModel.ts';
import { pcOf, qid } from '../../sync/multi.ts';
import { staleAt } from '../../sync/stale.ts';
import { cardView, inWindowView, mergeFiles, mergeSay, needOfView, sortCards } from '../pane/model.ts';
import { ago, projectLine, span, whenAt, withWhen } from '../../ui/fmt.ts';
import { stepLine } from '../../sync/checklist.ts';
import { askedIds, runsNow } from '../../sync/counts.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

export const QUIET_MIN = 30; // threshold for "N minutes of silence" and "stalled" (30 minutes for now)

/**
 * Two fields added to the ledger since 2026-12-05 (read here as optional until ledger.ts has the types):
 * last_turn_at: when work last started; not cleared when a turn finishes (the task page sorts by it);
 * quiet_since: given only when the task is really running and not waiting on you; the time of the last action of the longest-idle running window.
 */
type Turned = { last_turn_at?: string | null; quiet_since?: string | null };

/**
 * Minutes of silence: computed only from the running window (quiet_since; if one window waits for permission and another finished long ago, you would get "running, 32 min silent").
 * None for tasks waiting on you or not running. A new PC that sends no quiet_since should not show red text; an old PC (neither new field) falls back to the last action.
 */
export function quietMin(t: Task, now: number): number | null {
  if (!t.busy || t.in_window || t.waiting_in_window) return null;
  // The PC's data has not been refreshed yet (just opened, connecting, offline): now minus that time would be "how long the phone has not been listening", not how long the task was idle, so do not judge (sync/stale.ts)
  if (staleAt(t) !== undefined) return null;
  const x = t as Task & Turned;
  const newPc = x.quiet_since !== undefined || x.last_turn_at !== undefined;
  const iso = newPc ? x.quiet_since : t.last_activity;
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(at) ? Math.max(0, Math.floor((now - at) / 60_000)) : null;
}

/** Whether it counts as stuck ("N minutes of silence"): running, the running window has had no new event for 30 minutes, and it is not waiting on you. Not stuck if a needs-you card exists for it, or it waits on you in its own window,
 *  its waiting is written on that card (otherwise one window would say "waiting for your reply" above and a red card "running a command" below, contradicting each other). */
export function isStuck(t: Task, cards: { task_id: string; kind: string }[], now: number): boolean {
  if (cards.some((c) => c.task_id === t.id && c.kind !== 'merge')) return false;
  const m = quietMin(t, now);
  return m !== null && m >= QUIET_MIN;
}

/** The task page sorts by this: when work last started; falls back to the last action time if unavailable. */
export function turnAt(t: Task): number {
  return Date.parse((t as Task & Turned).last_turn_at ?? t.last_activity) || 0;
}
const DAY = 86_400_000;

// blue: finished a turn and you have not seen it yet (the official sidebar's blue dot); fail: the last turn stopped on an error (the official red "failed" dot), kept apart from the long-silent red; it is not running
export type Dot = 'green' | 'yellow' | 'red' | 'gray' | 'blue' | 'fail';

/** The last turn stopped on an error and nobody has asked it to continue: not running, and not done. */
export const failedNow = (t: Task): boolean => !!t.failed_at && !t.busy && !t.in_window && !t.waiting_in_window;

/**
 * The small dot at the card's top right, as in the official sidebar: need yellow = needs you, run gray (pulsing) = running,
 * quiet gray (still) = running but unresponsive for a long time, fresh blue = new result, fail red = failed; no dot otherwise.
 */
export type Mark = 'need' | 'run' | 'quiet' | 'fresh' | 'fail';
export const markOf = (dot: Dot): Mark | undefined => (dot === 'yellow' ? 'need' : dot === 'green' ? 'run' : dot === 'red' ? 'quiet' : dot === 'blue' ? 'fresh' : dot === 'fail' ? 'fail' : undefined);

export type StuckCard = {
  id: string;
  kind: 'waitMerge' | 'waitRelease' | 'waitVerify';
  name: string;
  project: string;
  projectLine?: string; // projectLine?: string; // small gray first line of the card head: the project (with the copy appended); absent when equal to the task name
  right: string; // right: string; // written when what was done cannot be read: "Today 14:20 done", "Yesterday 09:10 released"
  label: string; // label: string; // small third line: "not merged into main yet", "waiting to release", "waiting to verify"
  at: number; // at: number; // time of the latest activity; the task page sorts by it
  line: string; // line: string; // branch x · N commits / released, nobody has verified yet
  agoMin: number;
  pcLabel?: string; // pcLabel?: string; // which PC this is on when two or more PCs are connected (multi.ts)
  action?: MergeAction; // action?: MergeAction; // waiting to merge: what to say on your behalf
  done?: StuckDone; // done?: StuckDone; // waiting to merge: what was done this time (what was done is the core)
  model?: string;
  usage?: UsageLine;
};

/** The "waiting for your merge" card shows what was done: the note for each saved change (first 5 shown), else Claude's last words, plus which files changed. */
export type StuckDone = { label: string; items: string[]; words?: boolean; more?: string; files?: string }; // // words: items are Claude's last words, not one item per change

// projectLine: small gray first line of each row is the project, with work done in a copy appended; absent when equal to the task name (formerly a project tag)
// lead: the first few words of the status while the AI is active (thinking, running a command), drawn in dark green; the time after it stays gray
// at: time of the last action (the "window closed, not wrapped up" tier shows how long ago)
// head: the leading part of the status ("Needs you · Allow", "New result"), drawn heavier and colored; the rest is written separately
export type DoingRow = { id: string; name: string; asked?: string; project: string; projectLine?: string; status: string; head?: string; lead?: string; step?: string; dot: Dot; pcLabel?: string; model?: string; usage?: UsageLine; at: number };

/** One item in the single column: a task that needs your action is a card with buttons, the rest are one row each. when is the "3 hours ago" at the top right; not written while active or waiting on you (the status has the duration). */
/** order: the whole column sorts by it, the time work last started (milliseconds, turnAt) */
/** pinned: pinned items form the top section of the task page */
export type TaskRow = { id: string; at: number; when?: string; order: number; pinned?: boolean } & (
  | { card: StuckCard; row?: undefined; repeat?: undefined }
  | { row: DoingRow; card?: undefined; repeat?: undefined }
  | { repeat: RepeatRow; row?: undefined; card?: undefined }
);

/** Repeating identical auto-runs folded into one row (a check scheduled every 15 minutes took 20 of the first 30 items). row is the latest run, runs is every run (latest first; text is built only on expand: one task can run 600+ times a week). */
export type RepeatRow = { key: string; row: DoingRow; line: string; usage?: UsageLine; runs: Task[] };

/** Minimum runs to fold: two may just be a repeated name */
export const REPEAT_MIN = 3;

/**
 * Whether it is an automatic repeat: you never spoke in it, it made no changes itself, and it is not waiting on you now. Three or more with the same name in one project fold into one row.
 * Ones waiting on you are not folded; they still get their own row and also appear in "Needs your decision".
 */
export function repeatKey(t: Task, hasCard: boolean): string | null {
  // Pinned ones are not folded in (a pinned task must always stay on its own at the top, same on Mac)
  if (t.pinned || t.asked || t.in_window || t.waiting_in_window || (t.commits ?? 0) > 0 || !(t.stage === 'doing' || t.stage === 'no_change')) return null;
  if (!t.name || t.name === t.project || t.name === t.branch || hasCard) return null;
  return `${pcOf(t.id)}\n${t.project}\n${t.name}`;
}

export type TasksModel = {
  rows: TaskRow[]; // rows: TaskRow[]; // the single column, most recently started on top (formerly grouped as Done / In progress / Merged / No changes)
  stuck: StuckCard[]; // stuck: StuckCard[]; // needs your action (home "Done, one step left for you"), most recently done on top
  doing: DoingRow[]; // doing: DoingRow[]; // the rest
  hidden: DoingRow[]; // hidden: DoingRow[]; // ignored (just not listed, still running); listed as usual when searching, not put here
  total: number;
};

const minsSince = (iso: string | null | undefined, now: number) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / 60_000)) : 0;
};

/**
 * Last line of a task row: after the model capsule, "Usage 96.9M · $243.10" (short form; formerly "This task's usage … · API cost …").
 * Usage and money are given separately: the money part is one unshrinkable piece in the UI; when space is short the usage is dropped first, the money stays complete. Models missing from the price list have no usd, so only "Usage {usage}" is written. None if not used yet.
 */
export type UsageLine = { usage: string; usd?: string };
export function usageLine(t: Pick<Task, 'usage'>, tr: (key: string, opts?: Record<string, unknown>) => string): UsageLine | undefined {
  const u = t.usage;
  if (!u || !(u.tokens > 0)) return undefined;
  const usage = tr('tasks.usage', { n: fmtTok(u.tokens) });
  return typeof u.usd === 'number' && Number.isFinite(u.usd) ? { usage, usd: fmtUsd(u.usd) } : { usage };
}

/**
 * What the waiting task is waiting for, one line: with a card, the sentence on the card (what the command does, which file is changed, what is asked, the plan name); stopped in a window, what it asks.
 * No task name (the task name is on the line above). 2026-12-04 real data: a card only said "waiting for your permission, changed 3 files", which did not show what to allow.
 */
export function waitWhat(t: Task, card: Card | undefined, now: number, tr: Tr): string | undefined {
  return needOf(t, card, now, tr).what;
}

/**
 * What you need to do (official wording): head is "Needs you · Allow", "Needs you · Reply", "Needs you · Decide",
 * "Needs you · Answer 2 questions", "Needs you · Review plan"; what is which item (what the command does, what is asked, the plan name), one line, no task name.
 * Used by both the home "Needs you" card and the waiting line on the task page. If it only knows it is waiting in a window but not for what, head is just "Needs you"; it does not guess permission or reply.
 */
export function needOf(t: Pick<Task, 'in_window' | 'waiting_in_window'> & Partial<Task>, card: Card | undefined, now: number, tr: Tr): { head: string; what?: string } {
  const one = (x: string | undefined) => x?.replace(/\s+/g, ' ').trim() || undefined;
  if (card) return needOfView(cardView(card, [], now, tr), tr);
  if (t.in_window) return { head: tr(t.in_window.waits_for === 'permission' ? 'tasks.stAllow' : 'tasks.stReply'), what: one(inWindowView(t as Task, now, tr).asks) };
  return { head: tr('tasks.stNeed') };
}

/**
 * Whether all of this task's questions were put into "Later": doingStatus and groupOf both use this one, so groups and the drawn dots match.
 * - waiting: has a card not put in Later (counts as "needs you");
 * - putCard: only cards put in Later remain, not on a window dialog (that card); putWindow: stopped on a window dialog and Later was tapped.
 */
export function putOffOf(t: Task, mine: Card[]): { waiting: boolean; open: Card[]; putCard?: Card; putWindow: boolean } {
  const own = mine.filter((c) => c.task_id === t.id);
  const open = own.filter((c) => !c.later);
  const waiting = open.length > 0;
  const putCard = !waiting && !t.in_window && !t.waiting_in_window ? sortCards(own.filter((c) => c.kind !== 'merge'))[0] : undefined;
  const putWindow = !waiting && t.in_window?.later === true && t.waiting_in_window !== true;
  return { waiting, open, ...(putCard ? { putCard } : {}), putWindow };
}

export function doingStatus(t: Task, cards: Card[], now: number, tr: Tr): { status: string; dot: Dot; lead?: string; head?: string; put?: true } {
  // Do not write how long it has waited, worked, or run (meaningless, only pressure); write a duration only for long silence, which means something is wrong
  // A card put in Later does not count as "needs you" (only a question really unanswered and not put in Later says "Needs you"); it says "Later · question"
  // Same for one stopped on a window dialog with Later tapped (formerly "Not now"): it formerly still said "Needs you"
  const { waiting, open, putCard, putWindow } = putOffOf(t, cards);
  let status: string;
  let dot: Dot;
  let lead: string | undefined;
  let what: string | undefined;
  let head: string | undefined;
  const idleMin = quietMin(t, now);
  if (putCard || putWindow) {
    head = tr('pane.later');
    what = needOf(t, putCard, now, tr).what;
    status = [head, what].filter(Boolean).join(' · ');
    // Still working counts as running (green dot; a red dot after long silence), same as Mac; one stopped on a window dialog and not working gets a gray dot.
    // The text still says "Later · what was asked"; it is not rewritten by progress and does not say "New result" (makeRow looks at put)
    dot = putWindow || !t.busy ? 'gray' : idleMin !== null && idleMin >= QUIET_MIN ? 'red' : 'green';
    return { status, dot, head, put: true };
  } else if (t.in_window || t.waiting_in_window || waiting) {
    // Stopped on a dialog in its own window waiting for you: write what you are to do, then which task
    const card = sortCards(open.filter((c) => c.kind !== 'merge'))[0];
    // Only one old-style "done" merge card (the PC stopped sending these on 12-07, old data may still have them): write it as needs-your-decision, not just the three words "Needs you"
    const need = !card && waiting && !t.in_window && !t.waiting_in_window ? { head: tr('tasks.stWaiting'), what: undefined } : needOf(t, card, now, tr);
    what = need.what;
    head = need.head;
    status = [need.head, what].filter(Boolean).join(' · ');
    dot = 'yellow';
  } else if (failedNow(t)) {
    // Stopped on an error: the window probably closed too; write "Failed", not "Closed" or "Done"
    status = head = tr('tasks.stFailed');
    dot = 'fail';
  } else if (t.window === 'stopped' && !t.busy) {
    // Stopped on the PC (the list formerly wrote this the same as paused)
    status = tr('tasks.stStopped');
    dot = 'gray';
  } else if ((t.window === 'closed' || t.window === 'collapsed') && !t.busy) {
    // Busy does not count as closed (when the PC is waking it, it reports "busy", and a new PC then also reports "open"; old data with busy + collapsed counts as running,
    // the same conclusion as the "Running" count and grouping)
    status = tr('tasks.stClosed');
    dot = 'gray';
  } else if (t.busy && idleMin !== null && idleMin >= QUIET_MIN) {
    status = tr('tasks.stQuiet', { t: span(idleMin, tr) });
    dot = 'red';
  } else if (t.busy && t.background) {
    // This turn stopped but background work is still running (background commands, helpers; formerly it was clearly working but the home page did not show it).
    // Claude continues on its own when done, so it still counts as "in progress"; write which one, the command text is still not written
    // The card only says "Running · background" (official wording, keep it short); tap the row to see which one
    lead = status = tr('tasks.stBehind');
    dot = 'green';
  } else if (t.busy) {
    // Do not write the command text; tap into the task to see which command
    lead = status = tr(t.running?.command ? 'tasks.stCmd' : 'tasks.stDoing');
    dot = 'green';
  } else {
    status = tr('tasks.stIdle');
    dot = 'gray';
  }
  // The waiting line writes what it is going to do; how many files changed is seen by tapping in, not crowded in after it
  if (t.uncommitted && t.uncommitted > 0 && !what) status += ` · ${tr('tasks.stUncommitted', { n: t.uncommitted })}`;
  return { status, dot, ...(lead ? { lead } : {}), ...(head ? { head } : {}) };
}

export function matches(t: Task, q: string): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  // Search only task name, project and branch, not the conversation (search)
  return [t.name, t.asked ?? '', t.project, t.branch ?? ''].some((x) => x.toLowerCase().includes(s));
}

function doneOf(card: Card | undefined, tr: Tr): StuckDone | undefined {
  if (!card) return undefined;
  const m = card as Extract<Card, { kind: 'merge' }>;
  const subjects = (m.subjects ?? []).filter((x) => x.trim());
  const files = mergeFiles(m.files, m.file_names, false, tr);
  const shown = 5;
  if (subjects.length) {
    return { label: tr('pane.mergeDoneTitle'), items: subjects.slice(0, shown), more: subjects.length > shown ? tr('pane.mergeSubjMore', { n: subjects.length - shown }) : undefined, files };
  }
  if (m.last_words) return { label: tr('pane.mergeDid'), items: [m.last_words], words: true, files };
  return files ? { label: '', items: [], files } : undefined;
}

/** cardId: the "done" card of this task. With it, answer that card (same path as the chat page and Mac); without it, speak to the window directly. */
export type MergeAction = { label: string; note: string; say: string; cardId?: string; main?: string };

function mergeAction(branch: string, main: string, card: Card | undefined, tr: Tr): MergeAction {
  return {
    label: tr('pane.mergeIn', { main }),
    note: `${tr('pane.mergeAfter', { main })}\n${tr('tasks.hideNote')}`,
    say: mergeSay(branch, main),
    main,
    ...(card ? { cardId: card.id } : {}),
  };
}

/**
 * What Merge sends: if the window is closed or collapsed by the desktop app, the PC wakes it in the background and merges, so nobody has to go back to the PC to open a window.
 * With a "done" card, answer the card and the PC wakes the window itself; without a card (tapped once, window not merged), speak to the window, adding "keep going in the background".
 * Formerly always spoke to the window without this line; with the window not open that row was a single red line "window not open" and merging was impossible.
 */
export function mergeSend(a: MergeAction): { card: string } | { say: string; resume: true } {
  return a.cardId ? { card: a.cardId } : { say: a.say, resume: true };
}

/** Which kind the PC's reply is: took = window accepted; handled = already handled elsewhere; failed = did not work, can tap again; expired = window cannot be woken. Replies from both the answer-card and speak-to-window paths are recognised. */
export function mergeResult(outcome: string): 'took' | 'handled' | 'failed' | 'expired' {
  if (outcome === 'delivered' || outcome === 'applied') return 'took';
  if (outcome === 'handled_on_pc' || outcome === 'handled_by_other_phone' || outcome === 'not_waiting') return 'handled';
  if (outcome === 'failed' || outcome === 'window_closed' || outcome === 'window_stopped') return 'failed';
  return 'expired';
}

/** Time of the latest activity: activity in the window, done, merged, released, verified, whichever is latest. Remembered once computed (a changed item in the ledger is a new object). */
const lastAts = new WeakMap<Task, number>();
function lastAt(t: Task): number {
  let at = lastAts.get(t);
  if (at === undefined) lastAts.set(t, (at = Math.max(0, ...[t.last_activity, t.committed_at, t.merged_at, t.released_at, t.verified_at].map((x) => (x ? Date.parse(x) || 0 : 0)))));
  return at;
}

/** Which kind needs your action; none if none needed. Looks only at the stage reached, builds no text. */
export function stuckKind(_t: Task): StuckCard['kind'] | null {
  // The PC no longer guesses "waiting to merge", "go release", "I verified" from the branch (already merged ones were also called merge, long-ago ones too):
  // no task counts as "done, one step left for you". Whether to merge or release enters the top to-do only when Claude itself asks; finished ones are seen in home "Recent tasks" and the task page.
  return null;
}
/**
 * Whether this task counts as "running": the home "Running" block, the new-task project picker, and the task page "By project" use the same rule and the same count
 * (the picker's "3 in progress" was wrong; formerly three places counted three ways). The window is busy (thinking, running a command; long silence counts too), excluding ignored,
 * archived-project, and stopped-waiting-for-your-answer ones (with a card, or stopped on a window dialog; those are under "Needs you"). `asked`: tasks that have a card waiting for an answer (askedIds).
 */
export const isRunning = (t: Task, asked: ReadonlySet<string>): boolean => runsNow(t, asked) && !stuckKind(t);
/** Tasks that have a card waiting for their answer (merge cards do not count as waiting for you). */
export { askedIds };
/**
 * Running count per project, keyed by "PC id, newline, project name": each PC counts separately; for tasks in a workspace (.claude/worktrees/…), the project name the PC records is the project it belongs to.
 * A task only carries the project name, so two same-named projects on one PC cannot be told apart (the PC would need to send a project id on the task).
 */
export const runningKey = (pc: string, project: string): string => `${pc}\n${project}`;
export function runningByProject(tasks: readonly Task[], cards: readonly Card[]): Map<string, number> {
  const asked = askedIds(cards);
  const n = new Map<string, number>();
  for (const t of tasks) if (isRunning(t, asked)) n.set(runningKey(pcOf(t.id), t.project), (n.get(runningKey(pcOf(t.id), t.project)) ?? 0) + 1);
  return n;
}

/** Needs your action: how long ago it was done, merged, released (minutes). */
export function stuckAgo(t: Task, now: number): number {
  const kind = stuckKind(t);
  return minsSince(kind === 'waitMerge' ? (t.committed_at ?? t.last_activity) : kind === 'waitVerify' ? t.released_at : (t.merged_at ?? t.last_activity), now);
}

/** Which cards each task has, found by task id (walking all cards for each of hundreds of tasks is slow). The same cards are organised only once. */
const byTask = new WeakMap<Card[], Map<string, Card[]>>();
const NO_CARDS: Card[] = [];
function cardsOf(cards: Card[], id: string): Card[] {
  let m = byTask.get(cards);
  if (!m) {
    m = new Map();
    for (const c of cards) {
      const had = m.get(c.task_id);
      if (had) had.push(c);
      else m.set(c.task_id, [c]);
    }
    byTask.set(cards, m);
  }
  return m.get(id) ?? NO_CARDS;
}

/**
 * Task page order: the whole column sorts by when work last started, latest on top, regardless of running or needing action.
 * A task that finished a turn does not drop down (last_turn_at is not cleared on completion); it moves up only when a new turn starts; it does not jump mid-work. The old "running first" rule is void:
 * one waiting on you or hanging busy for days came first, and the one just chatted dropped off the first screen.
 */
const byRow = (a: { id: string; order: number }, b: { id: string; order: number }): number => b.order - a.order || (a.id < b.id ? -1 : 1);

/**
 * Sorted by latest activity (task page by time and home "Recent tasks" use the same order, like Claude's own sidebar):
 * each task by when work last started (turnAt: you said something, or it started another turn itself, last_turn_at recorded by the PC; background activity such as reading changes does not alter it),
 * latest on top; identical auto-repeats fold into one row, sorted by the latest run. lead: the leading section (pinned on the task page, groups by state), smaller first.
 */
export type TimeEntry = { id: string; order: number; lead: number; pinned: boolean; runs?: Task[]; row: () => TaskRow };
export function timeEntries(show: Task[], cards: Card[], now: number, tr: Tr, o: { fold?: boolean; lead?: (t: Task) => number; rest?: number; pinned?: (t: Task) => boolean } = {}): TimeEntry[] {
  const repeats = o.fold === false ? new Map<string, Task[]>() : repeatsIn(show, cards);
  const inRepeat = new Set([...repeats.values()].flat());
  const lead = o.lead ?? (() => 0);
  const entries: TimeEntry[] = show
    .filter((t) => !inRepeat.has(t))
    .map((t) => ({ id: t.id, order: turnAt(t), lead: lead(t), pinned: o.pinned?.(t) ?? false, row: () => rowOf(t, cards, now, tr) }));
  for (const [key, runs] of repeats) entries.push({ id: `repeat:${key}`, order: Math.max(...runs.map(turnAt)), lead: o.rest ?? 0, pinned: false, runs, row: () => repeatRowOf(key, runs, cards, now, tr) });
  return entries.sort((a, b) => a.lead - b.lead || byRow(a, b));
}

/** How one task is written: one that needs your action is a card, the rest a row. mine is its own cards. */
function makeRow(t: Task, mine: Card[], now: number, tr: Tr): TaskRow {
  const at = lastAt(t);
  const when = ago(Math.max(0, Math.floor((now - at) / 60_000)), tr);
  const base = { id: t.id, name: taskTitle(t, tr), project: t.project, projectLine: projectLine(t.project, t.in_copy, taskTitle(t, tr), tr), pcLabel: t.pc_label, at };
  const main = t.main_branch ?? 'main';
  const kind = stuckKind(t);
  if (kind) {
    const agoMin = stuckAgo(t, now);
    // Write at what time it was done, not how long ago
    const at_ = (key: string, iso: string | null | undefined) => withWhen(key, whenAt(iso, now, tr) ?? '', tr).trim();
    let card: StuckCard;
    if (kind === 'waitMerge') {
      const branch = t.branch ?? '';
      card = {
        ...base,
        kind,
        // State facts only, do not draw conclusions for you (formerly wrote "waiting to merge")
        label: tr('tasks.waitMerge', { main }),
        right: at_('tasks.agoDone', t.committed_at ?? t.last_activity),
        line: '',
        agoMin,
        // Same wording as the "done" card: button "Merge into {main}"
        action: branch ? mergeAction(branch, main, mine.find((c) => c.kind === 'merge'), tr) : undefined,
        // The card says what was done this time
        done: doneOf(mine.find((c) => c.kind === 'merge'), tr),
      };
    } else if (kind === 'waitVerify') {
      card = { ...base, kind, label: tr('tasks.waitVerify'), right: at_('tasks.agoReleased', t.released_at), line: tr('tasks.releasedUnverified'), agoMin };
    } else {
      // Waiting to go live: a project with release checks connected, merged but not released (the button goes to release details)
      card = { ...base, kind, label: tr('tasks.waitRelease'), right: at_('tasks.agoMerged', t.merged_at ?? t.last_activity), line: tr('tasks.mergedUnreleased', { main }), agoMin };
    }
    const used = usageLine(t, tr);
    return { id: t.id, at, when, order: turnAt(t), card: { ...card, ...(t.model_label ? { model: t.model_label } : {}), ...(used ? { usage: used } : {}) } };
  }
  let { status, dot, lead, head, put } = doingStatus(t, mine, now, tr);
  // Finished and no files changed: when not active and not waiting on you, write how far it got (a row put in Later is not rewritten)
  if (dot === 'gray' && !put) {
    let got: string | undefined;
    if (t.stage === 'verified') got = tr('tasks.stVerified');
    else if (t.stage === 'merged' || t.stage === 'released') got = tr('tasks.stMerged', { main });
    // Changed and saved: say only this one line, do not guess "not merged yet" for the PC
    else if (t.stage === 'committed') got = tr('tasks.stSaved');
    else if (t.stage === 'no_change') got = tr('tasks.noChange');
    if (got) status = got;
    // Finished a turn and you have not seen it: blue dot, write "New result" followed by how far it got; once opened and seen it returns to normal
    if (t.unseen) {
      dot = 'blue';
      head = tr('tasks.stFresh');
      // With no stage reached, keep the number of changed files after it (same as Mac)
      status = [head, got ?? (t.uncommitted && t.uncommitted > 0 ? tr('tasks.stUncommitted', { n: t.uncommitted }) : undefined)].filter(Boolean).join(' · ');
    }
  }
  const usage = usageLine(t, tr);
  // A running row gets one more line "Step 2/6 · that step's text"
  const step = t.busy ? stepLine(t, tr) : undefined;
  const row: DoingRow = { ...base, ...(t.asked ? { asked: askedLine(t, tr) } : {}), status, ...(head ? { head } : {}), ...(lead ? { lead } : {}), ...(step ? { step } : {}), dot, ...(t.model_label ? { model: t.model_label } : {}), ...(usage ? { usage } : {}) };
  return { id: t.id, at, ...(dot === 'gray' ? { when } : {}), order: turnAt(t), ...(t.pinned ? { pinned: true } : {}), row };
}

// Remember a built item: if the task is unchanged, its cards are unchanged, and it is the same minute and the same language, return the previous one (the UI recognises it as the same, no redraw)
const made = new WeakMap<Task, { mine: Card[]; minute: number; tr: Tr; row: TaskRow }>();
/** How one task is written (for the UI, time computed to the minute). */
export function rowOf(t: Task, cards: Card[], now: number, tr: Tr): TaskRow {
  const mine = cardsOf(cards, t.id);
  const minute = Math.floor(now / 60_000);
  const had = made.get(t);
  if (had && had.minute === minute && had.tr === tr && had.mine.length === mine.length && had.mine.every((c, i) => c === mine[i])) return had.row;
  const row = makeRow(t, mine, now, tr);
  made.set(t, { mine, minute, tr, row });
  return row;
}

/** Auto-repeats with 3 or more runs: which task -> every run, latest first. */
export function repeatsIn(tasks: Task[], cards: Card[]): Map<string, Task[]> {
  const by = new Map<string, Task[]>();
  for (const t of tasks) {
    const k = repeatKey(t, cardsOf(cards, t.id).length > 0);
    if (!k) continue;
    const g = by.get(k);
    if (g) g.push(t);
    else by.set(k, [t]);
  }
  for (const [k, g] of by) {
    if (g.length < REPEAT_MIN) by.delete(k);
    else g.sort((a, b) => lastAt(b) - lastAt(a));
  }
  return by;
}

// Remember a folded row: if no run changed, same minute, same language, return the previous row (same as rowOf)
const folded = new Map<string, { runs: Task[]; minute: number; tr: Tr; row: TaskRow }>();
export function repeatRowOf(key: string, runs: Task[], cards: Card[], now: number, tr: Tr): TaskRow {
  const minute = Math.floor(now / 60_000);
  const had = folded.get(key);
  if (had && had.minute === minute && had.tr === tr && had.runs.length === runs.length && had.runs.every((t, i) => t === runs[i])) return had.row;
  const latest = rowOf(runs[0], cards, now, tr);
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const today = runs.filter((t) => lastAt(t) >= midnight);
  // Total used by today's runs: one run is negligible, but ninety-odd in a day add up
  const used = (today.length ? today : runs).map((t) => t.usage).filter((u): u is NonNullable<typeof u> => !!u);
  const usd = used.every((u) => typeof u.usd === 'number') ? used.reduce((n, u) => n + (u.usd ?? 0), 0) : undefined;
  const usage = usageLine({ usage: { tokens: used.reduce((n, u) => n + u.tokens, 0), ...(usd === undefined ? {} : { usd }) } }, tr);
  const line = today.length ? tr('tasks.repeatToday', { n: today.length }) : tr('tasks.repeatAll', { n: runs.length });
  const row: TaskRow = { id: `repeat:${key}`, at: lastAt(runs[0]), order: Math.max(...runs.map(turnAt)), ...(latest.when ? { when: latest.when } : {}), repeat: { key, row: latest.row!, line, ...(usage ? { usage } : {}), runs } };
  if (folded.size > 200) folded.clear();
  folded.set(key, { runs, minute, tr, row });
  return row;
}
/** Expand a folded row: every run of that task. Undefined if there are none (fewer than 3). */
export function repeatOf(tasks: Task[], cards: Card[], key: string | undefined, now: number, tr: Tr): RepeatRow | undefined {
  const runs = key ? repeatsIn(tasks.filter((t) => !t.hidden), cards).get(key) : undefined;
  return runs && repeatRowOf(key!, runs, cards, now, tr).repeat;
}

/** Write everything out (the ignored page, tests). Writing hundreds out takes long; list pages use tasksPage below, which writes only what is shown. */
export function tasksModel(tasks: Task[], cards: Card[], now: number, tr: Tr, q = ''): TasksModel {
  const list = tasks.filter((t) => matches(t, q));
  const rows: TaskRow[] = [];
  const stuck: StuckCard[] = [];
  const doing: DoingRow[] = [];
  const hidden: DoingRow[] = [];
  const searching = !!q.trim();
  const repeats = repeatsIn(searching ? list : list.filter((t) => !t.hidden), cards);
  const inRepeat = new Set([...repeats.values()].flat());
  for (const t of list) {
    const mine = cardsOf(cards, t.id);
    if (t.hidden && !searching) {
      const { status, dot, lead } = doingStatus(t, mine, now, tr); // the ignored page still gets a one-line status
      hidden.push({ id: t.id, name: taskTitle(t, tr), project: t.project, projectLine: projectLine(t.project, t.in_copy, taskTitle(t, tr), tr), pcLabel: t.pc_label, at: lastAt(t), status, ...(lead ? { lead } : {}), dot });
      continue;
    }
    const r = makeRow(t, mine, now, tr);
    if (r.card) stuck.push(r.card);
    else if (r.row) doing.push(r.row);
    if (!inRepeat.has(t)) rows.push(r);
  }
  for (const [key, runs] of repeats) rows.push(repeatRowOf(key, runs, cards, now, tr));
  const latest = (a: { at: number }, b: { at: number }) => b.at - a.at;
  rows.sort(byRow);
  stuck.sort((a, b) => a.agoMin - b.agoMin); // the time written at the top right of the home block is this one
  doing.sort(latest);
  hidden.sort(latest);
  return { rows, stuck, doing, hidden, total: list.length };
}

/** Groups for the by-state view, top to bottom */
export const GROUPS = ['need', 'fresh', 'run', 'rest'] as const;
export type Group = (typeof GROUPS)[number];
/** Which group a task belongs to, no text built (needed for hundreds of tasks): with a card or stopped in a window waiting on you = needs you; running = running; unseen = new result; else other. Same order as the dots. */
export function groupOf(t: Task, mine: Card[]): Group {
  // Same order as doingStatus exactly, so groups and the drawn dots match (otherwise subheadings would be offset from cards):
  // waiting on you -> window stopped, closed, collapsed and not busy (not counted as running) -> running (busy counts, also while the window is being woken) -> the rest
  // Only ones put in Later remain: working counts as running, the rest go to other (gray dot, not "new result")
  const { waiting, putCard, putWindow } = putOffOf(t, mine);
  if (putCard || putWindow) return putWindow || !t.busy ? 'rest' : 'run';
  if (t.in_window || t.waiting_in_window || waiting) return 'need';
  // Stopped on an error: same as home, grouped with running
  if (failedNow(t)) return 'run';
  const gone = !t.busy && (t.window === 'stopped' || t.window === 'closed' || t.window === 'collapsed');
  if (t.busy && !gone) return 'run';
  return t.unseen ? 'fresh' : 'rest';
}
/** Which group a drawn row belongs to (same result as groupOf, judged from the built row) */
export function groupOfRow(r: TaskRow): Group {
  const m = r.row ? markOf(r.row.dot) : undefined;
  return m === 'need' ? 'need' : m === 'fresh' ? 'fresh' : m ? 'run' : 'rest';
}

/** Which section a task falls in for the time view: pinned, today, yesterday, earlier. Split by the time used for sorting (when work last started), so it matches the order. */
export type Section = 'pinned' | 'today' | 'yesterday' | 'earlier';
export function sectionOf(r: Pick<TaskRow, 'order' | 'pinned'>, now: number): Section {
  if (r.pinned) return 'pinned';
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const y = new Date(midnight);
  y.setDate(y.getDate() - 1);
  return r.order >= midnight ? 'today' : r.order >= y.getTime() ? 'yesterday' : 'earlier';
}

/**
 * Insert subheadings in the column: by time "Pinned", "Today", "Yesterday", "Earlier"; by state "Needs you", "New result", "Running", "Other".
 * rows are already sorted; a section with no tasks gets no heading. Returns, for each row, whether a heading row comes before it (head is the heading text).
 */
export function withHeads(rows: TaskRow[], now: number, by: 'time' | 'state', tr: Tr): { head?: string; r: TaskRow }[] {
  const name = (k: Section | Group): string =>
    tr({ pinned: 'tasks.pinned', today: 'tasks.today', yesterday: 'tasks.yesterday', earlier: 'tasks.earlier', need: 'home.needYou', fresh: 'home.fresh', run: 'home.running', rest: 'tasks.grpRest' }[k]);
  let last: string | undefined;
  return rows.map((r) => {
    const k = by === 'state' ? groupOfRow(r) : sectionOf(r, now);
    const head = k === last ? undefined : name(k);
    last = k;
    return head ? { head, r } : { r };
  });
}

/** One page of the list: pick and sort first, build text only for the limit items shown. Same order and same text as tasksModel's rows. */
export type TasksPage = {
  rows: TaskRow[];
  left: number; // left: number; // how many are not shown yet
  hidden: number; // hidden: number; // how many are ignored
  total: number; // total: number; // total (found)
};
export function tasksPage(tasks: Task[], cards: Card[], now: number, tr: Tr, o: { q?: string; only?: 'stuck'; keep?: { has: (id: string) => boolean }; limit: number; /** by state: needs you, new result, running, other; still by time within each group */ by?: 'time' | 'state' }): TasksPage {
  const q = o.q ?? '';
  const searching = !!q.trim();
  const show: Task[] = [];
  let hidden = 0;
  let total = 0;
  for (const t of tasks) {
    if (searching && !matches(t, q)) continue;
    total += 1;
    if (t.hidden && !searching) hidden += 1;
    else if (!o.only || stuckKind(t) || o.keep?.has(t.id)) show.push(t);
  }
  // Identical auto-repeats fold into one row, sorted by the latest start; they are not on the "one step left" page. Same ordering as home "Recent tasks" (timeEntries)
  // lead: the leading section (pinned in the time view, the group in the state view), smaller first; no sections when searching
  const byState = o.by === 'state' && !searching;
  const entries = timeEntries(show, cards, now, tr, {
    fold: !o.only,
    lead: (t) => (searching ? 0 : byState ? GROUPS.indexOf(groupOf(t, cardsOf(cards, t.id))) : t.pinned ? 0 : 1),
    rest: searching ? 0 : byState ? GROUPS.indexOf('rest') : 1,
    pinned: (t) => !!t.pinned && !searching && !byState,
  });
  // Pinned ones are not limited by "first 30"
  const pinnedN = entries.filter((e) => e.pinned).length;
  const limit = Math.max(o.limit, pinnedN);
  return { rows: entries.slice(0, limit).map((e) => e.row()), left: Math.max(0, entries.length - limit), hidden, total };
}

/**
 * One row of the by-project view. id is "PC + project name" (with two or more PCs connected, a same-named project on two PCs counts as a row each, TaskPM),
 * pc is this PC's id (empty for one PC or old data), projectId is the matching id in the PC's project list (used to start a new task or add a rule; absent when no match).
 */
export type ProjectRow = { id: string; name: string; pc: string; projectId?: string; stuck: number; doing: number; merged: number; onlyChat: boolean; last: number; archived: boolean };

/** Inside a project (TaskP2): this PC's tasks in this project; by name when no PC is given. */
export function inProject(tasks: Task[], project: string, pc?: string): Task[] {
  return tasks.filter((t) => t.project === project && (!pc || pcOf(t.id) === pc));
}

/** By project (TaskP1): one row per project; ones active within a week under "Recently active", the rest under "Untouched for a week"; archived ones form a separate group (2026-12-03). */
export function projectsModel(tasks: Task[], now: number, projects: Project[] = [], cards: readonly Card[] = []): { recent: ProjectRow[]; idle: ProjectRow[]; archived: ProjectRow[] } {
  const running = runningByProject(tasks, cards);
  const by = new Map<string, { name: string; pc: string; list: Task[] }>();
  for (const t of tasks) {
    const pc = pcOf(t.id);
    const key = pc ? qid(pc, t.project) : t.project;
    const g = by.get(key) ?? { name: t.project, pc, list: [] };
    g.list.push(t);
    by.set(key, g);
  }
  const rows: ProjectRow[] = [];
  for (const [id, { name, pc, list }] of by) {
    // No longer count "one step left for you"
    const stuck = 0;
    // "N running": the same number as home "Running" and the new-task project picker (isRunning).
    // The 12-04 rule "window open, running, or stopped waiting on you all count" is void (window open but not running, or waiting for your answer, does not count)
    const doing = running.get(runningKey(pc, name)) ?? 0;
    const merged = list.filter((t) => (t.stage === 'merged' && !t.release_check) || t.stage === 'verified').length;
    const last = Math.max(...list.map((t) => Date.parse(t.last_activity) || 0));
    const projectId = projects.find((p) => p.name === name && pcOf(p.id) === pc)?.id;
    rows.push({ id, name, pc, ...(projectId ? { projectId } : {}), stuck, doing, merged, onlyChat: list.every((t) => t.stage === 'no_change'), last, archived: list.some((t) => t.archived) });
  }
  rows.sort((a, b) => b.last - a.last);
  const on = rows.filter((r) => !r.archived);
  return { recent: on.filter((r) => now - r.last <= 7 * DAY), idle: on.filter((r) => now - r.last > 7 * DAY), archived: rows.filter((r) => r.archived) };
}
