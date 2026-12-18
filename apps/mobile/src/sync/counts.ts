// How many are "waiting for you" and how many "running": the whole app has only this one algorithm (the numbers on the lock screen and Dynamic Island used to be often wrong and did not clear once done).
// The home page, the tab bar number, the lock screen and Dynamic Island (liveactivity/state.ts), the Android ongoing notification, and whether the notification-center "N things waiting for you" is kept (push/push.ts) all use what is here.
// The PC core computes by the same rules (waits_on_you, waiting_count, runs in crates/core/src/liveactivity.rs): when the app is not open the number on the lock screen is computed by the PC and pushed through the server,
// and so are the numbers in the Mac menu bar and the left column. When this changes, change both sides together, and the sample cases in the tests on both sides must match.
// Pure functions, tested in Node.
import type { Card, Task } from './ledger.ts'

/**
 * A question card that asks nothing: no question, no options. The PC no longer generates such cards (the core and plugin both block empty questions); this is one more layer of safety,
 * so one sent by an old PC is not shown either: no card may be left with only type text like "The window asks you".
 */
export function blankAsk(c: Card): boolean {
  if (c.kind !== 'question') return false
  const q = c as Extract<Card, { kind: 'question' }>
  const asks = [q.question, ...(Array.isArray(q.questions) ? q.questions.map((x) => x.question) : [])]
  return !asks.some((x) => typeof x === 'string' && x.trim()) && !(q.options ?? []).some((o) => !!o.label?.trim() || !!o.app)
}

/** Whether it counts as "waiting for your decision": "Done" (merge card) does not count, as it is under "Waiting for you to merge" on the Tasks page; ones tapped "Handle later" do not count. */
export const waitsOnYou = (c: Card): boolean => c.kind !== 'merge' && !c.later && !blankAsk(c)

/** Tasks with a card waiting for an answer (merge cards do not count as waiting for your answer). A "Handle later" card counts too: that task is stopped there waiting for you, does not count as running, and is no longer counted again as "waiting for you in the window". */
export const askedIds = (cards: readonly Card[]): Set<string> => new Set(cards.filter((c) => c.kind !== 'merge').map((c) => c.task_id))

/** Since when that window has been waiting (milliseconds). */
export const windowSince = (t: Task): number => Date.parse(t.in_window?.since ?? t.last_activity) || 0

/** Tasks waiting for you in their own window's dialog with no card here: one card each on the Pane, which can only be answered in the window (formerly after a question was sent back to the window CouchShip said nothing).
 *  Ones tapped "Ignore for now" do not count; a task that has a card (including a "Handle later" card) is not counted again; the most recent on top, and on the home page mixed with other cards by time. */
export function waitingInWindow(tasks: Task[], cards: Card[]): Task[] {
  const asked = askedIds(cards)
  return tasks
    .filter((t) => (t.in_window ? t.in_window.later !== true : t.waiting_in_window === true) && !asked.has(t.id))
    .sort((a, b) => windowSince(b) - windowSince(a))
}

/** Number waiting for you (the tab bar number, "N waiting for you" on the lock screen and Dynamic Island): cards waiting for your decision, plus tasks waiting for you in the window. */
export function waitingCount(tasks: Task[], cards: Card[]): number {
  return cards.filter(waitsOnYou).length + waitingInWindow(tasks, cards).length
}

/**
 * Whether this one counts as "running": the "Running" block on the home page, the new-task project picker page, "By project" on the Tasks page, and "N running" on the lock screen follow the same rule and the same number.
 * A window that is busy (thinking, running a command; one silent for a long time also counts), minus ignored,
 * archived projects, ones stopped waiting for your answer (with a card, including a "Handle later" card, or stopped on a dialog in the window), and ones whose PC is offline
 * (formerly with the PC's lid closed or the app quit it still said "1 running", which is wrong; ones waiting for you are counted as usual). `asked`: askedIds.
 * When the app is not open the server merges the numbers of all PCs by this rule too: an offline PC does not count as running (services/account/src/push/live-activity.ts merge).
 */
export const runsNow = (t: Task, asked: ReadonlySet<string>): boolean =>
  !!t.busy && !t.hidden && !t.archived && !t.pc_offline && !asked.has(t.id) && !t.in_window && !t.waiting_in_window
