// Which blocks Home has from top to bottom and what each row says. Pure functions, tested in Node.
// Top usage row -> needs you (including handle later) -> running -> recent tasks (replaces "Done, waiting for you to merge") -> today's suggestions (all). Not split by project;
// There is no separate "new result" block: unseen ones sit in "recent tasks"; opening one only clears the blue dot and doesn't move it.
// No big title, date or report sentence; every row is the thing itself, and each thing appears once. When there is nothing at all, only a "New task" onboarding card remains.
import type { Card, Task } from '../../sync/ledger.ts';
import { stepLine } from '../../sync/checklist.ts';
import { askedIds, failedNow, isRunning, rowOf, timeEntries, type DoingRow, type TaskRow } from '../tasks/model.ts';
import { waitingInWindow, waitsOnYou } from '../../sync/counts.ts';
import { laterCards, laterWindows } from './model.ts';
import { pcOf } from '../../sync/multi.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

/**
 * "Running" shows a few first; extras get a row below "N more", which expands in place on Home and turns into "Collapse"
 * (it used to show 8, with an "All" to the right of the title going to the task page when there were more). "Needs you" has no cap: show as many as there are.
 */
export const RUN_SHOW = 5;

export type HomeBlockKey = 'decide' | 'running' | 'recent' | 'suggest';
/**
 * The order of the blocks on Home from top to bottom. There is no separate "new result"; it is folded into "recent tasks".
 */
export const HOME_ORDER = ['decide', 'running', 'recent', 'suggest'] as const;

export function homeBlocks(n: Partial<Record<HomeBlockKey, number>>, later = 0): { blocks: HomeBlockKey[]; empty: boolean } {
  const blocks = HOME_ORDER.filter((k) => (n[k] ?? 0) > 0);
  return { blocks, empty: blocks.length === 0 && later === 0 };
}

/** Between rows on Home (gap of the scroll area) */
export const HOME_ROW_GAP = 12;
/** The first section's distance from the usage row at the top */
export const HOME_FIRST_TOP = 12;
/** Between sections: from the last row of the previous section to the next section's title */
export const HOME_SECTION_GAP = 30;

/**
 * Home spacing has only this one rule (it used to be pieced together from several conditions: topFirst, LaterBar alone,
 * negative margins): the page lays out section by section; the first section is HOME_FIRST_TOP from the usage row, sections are HOME_SECTION_GAP apart, and a section with nothing doesn't appear at all.
 * The only exception is also written here: when the "needs you" section is left with just the collapsed "Handle later" row, only the row gap is kept between it and the next section.
 * Returns how much extra space each section needs beyond the row gap (the first section is governed by the scroll area's top margin, so 0).
 */
export function homeTops(blocks: HomeBlockKey[], laterAlone: boolean): Partial<Record<HomeBlockKey, number>> {
  const out: Partial<Record<HomeBlockKey, number>> = {};
  blocks.forEach((k, i) => {
    out[k] = i === 0 || (laterAlone && blocks[i - 1] === 'decide') ? 0 : HOME_SECTION_GAP - HOME_ROW_GAP;
  });
  return out;
}

// "New result" isn't its own block: an unseen one is the task page's card in "recent tasks" (tasks/model.ts rowOf: blue dot plus "new result").

/**
 * Tasks already listed by the upper blocks on Home ("recent tasks" doesn't list them again, each thing appears once): the "needs you" list (decide: cards, ones waiting in a window, ones just answered and kept in place),
 * cards in "handle later" and ones stuck waiting in a window (counted even collapsed, matching Mac `DecideModel.later`),
 * all of "running" (including those folded into "N more"). cards are the cards Home uses (ones just tapped "handle later" or "ignore" count as just tapped).
 */
export function aboveIds(decide: string[], tasks: Task[], cards: Card[], running: string[]): Set<string> {
  return new Set([...decide, ...laterCards(cards).map((c) => c.task_id), ...laterWindows(tasks, cards).map((t) => t.id), ...running]);
}

/**
 * Which tasks each block of Home holds (Home must have nothing that can't be found anywhere, used by tests; PaneScreen draws the same blocks):
 * needs you (cards, ones waiting in a window), handle later (cards tapped handle later, ones waiting in a window), running, recent tasks.
 * Things that exist on screen only briefly, such as "handle later" or "ignore" just tapped and the gray bar kept in place, don't count. recentCap: how many recent tasks to put (default all, to see "whether there is room").
 */
export function homePlaces(tasks: Task[], cards: Card[], now: number, tr: Tr, recentCap = Infinity): { decide: string[]; later: string[]; running: string[]; recent: string[] } {
  const listedTasks = tasks.filter((t) => !t.hidden && !t.archived);
  const decide = [...cards.filter((c) => waitsOnYou(c) && !c.ignored).map((c) => c.task_id), ...waitingInWindow(listedTasks, cards).map((t) => t.id)];
  const later = [...laterCards(cards).map((c) => c.task_id), ...laterWindows(listedTasks, cards).map((t) => t.id)];
  const running = homeRunning(listedTasks, cards, now, tr).map((r) => r.id);
  const above = aboveIds(decide, tasks, cards, running);
  const recent = homeRecent(listedTasks, cards, above, now, tr, recentCap).flatMap((r) => r.repeat?.runs.map((t) => t.id) ?? [r.id]);
  return { decide, later, running, recent };
}

/** How many "recent tasks" to show (fixed at 10) */
export const RECENT_SHOW = 10;

/**
 * "Recent tasks": under "running", RECENT_SHOW (10) of them;
 * sorted by the most recent activity, the same ordering as the task page by time (tasks/model.ts timeEntries;
 * it used to sort by task start time, so a few later-started ones pushed out one started at 17:45 and just talked about at 19:40).
 * Ones already in "needs you", "handle later" and "running" above aren't listed again; fill down to 10. Ones backfilled before install (`history`) are also listed, sorted like the rest by the time of the last message
 * (this reverses the earlier "don't list": on a fresh install Home showed just one task while all old tasks were on the task page, which looked like nothing was there). Unseen ones are still listed (they used to be in the "new result" block above,
 * now folded in), which is the blue-dot card from the task page; opening only clears the blue dot, and the time used for sorting (turnAt) doesn't change on viewing, so it stays in place and doesn't disappear. Each one is the task page's row (kept consistent with the task page, not drawn differently):
 * the same text, and ones that rerun themselves are merged into one row the same way (tasks/model.ts rowOf, repeatRowOf), drawn as the task page's card (TaskListRow).
 */
export function homeRecent(tasks: Task[], cards: Card[], shown: Set<string>, now: number, tr: Tr, n = RECENT_SHOW): TaskRow[] {
  const live = tasks.filter((t) => !t.hidden);
  // Ones already listed above aren't listed again: a single item looks at itself; the one folded into a row is not shown only if every run is listed above
  return timeEntries(live, cards, now, tr)
    .filter((e) => (e.runs ? e.runs.some((t) => !shown.has(t.id)) : !shown.has(e.id)))
    .slice(0, n)
    .map((e) => e.row());
}

/**
 * The "doing" row: the ring on the left shows which step, the third line says what that step is doing. Doesn't write how long it has taken (meaningless, and it adds pressure).
 * Without a step list there's no ring; one with no activity for a long time (red) says on the third line how long.
 * beat: when genuinely working, a separate row below the third line with a small green circle plus green text "Thinking about the next step" or "Running a command", without seconds;
 * not shown when waiting for you, silent for a long time, stopped, or the window isn't open (PC offline is judged by the UI, and isn't written either).
 */
export type RunLine = { ring?: { n: number; total: number }; sub: string; bad: boolean; beat?: string };

/**
 * How far the ring goes (0-1): the fraction done; with no step finished, or no list, there is still a small start
 * (even 0 steps gets a small beginning), and when the fraction is shorter than that start it is at least the start.
 */
export const DIAL_START = 0.05;
export function dialArc(ring?: { n: number; total: number }): number {
  const done = ring && ring.total > 0 ? Math.min(ring.n, ring.total) / ring.total : 0;
  return Math.max(DIAL_START, done);
}
export function runLine(t: Task, row: DoingRow, now: number, tr: Tr): RunLine {
  const bad = row.dot === 'red' || row.dot === 'fail';
  const items = stepLine(t, tr) ? (t.checklist?.items ?? []) : [];
  const at = items.findIndex((i) => i.status === 'in_progress');
  // The circle shows how many steps are done (writing 6/6 as step 6 just begins would look finished)
  const ring = items.length ? { n: items.filter((i) => i.status === 'completed').length, total: items.length } : undefined;
  const step = at >= 0 ? items[at].text.split(/\r?\n/).join(' ') : undefined;
  const beat = beatLine(t, row, tr);
  return {
    ...(ring ? { ring } : {}),
    // Without steps, only write how many files changed; "doing" and "running a command" are said by the status row below, not written twice
    sub: bad ? row.status : (step ?? [beat ? '' : (row.lead ?? row.status), t.uncommitted ? tr('tasks.stUncommitted', { n: t.uncommitted }) : ''].filter(Boolean).join('  ')),
    bad,
    ...(beat ? { beat } : {}),
  };
}

/**
 * What it is doing right now, without time (the status row on the Home and task page "doing" cards): running a command says "Running a command", otherwise "Thinking about the next step".
 * Helpers and several commands aren't available to Home (they're in details), so not written. Only present when really working: running, not waiting for you, not silent for long, window open.
 * The text doesn't change with seconds, so the card doesn't redraw every second.
 */
export function beatLine(t: Task, row: Pick<DoingRow, 'dot'>, tr: Tr): string | undefined {
  // Waiting for background work to finish: not "thinking" or "running a command"; the status row already says it
  if (row.dot !== 'green' || !t.busy || t.background || t.in_window || t.waiting_in_window || ['stopped', 'closed', 'collapsed'].includes(t.window)) return undefined;
  return tr(t.running?.command ? 'home.beatRun' : 'home.beatThinking');
}

/**
 * Split a long question in two: the first sentence is the title, and the rest is spread across the full row in normal size (it used to be one whole paragraph of large bold text taking half the screen).
 * Short ones with only one sentence aren't split.
 */
export function splitAsk(text: string): { head: string; rest?: string } {
  const s = text.trim();
  if ([...s].length <= 40 && !s.includes('\n')) return { head: s };
  const m = s.match(/^[^\n]*?(?:[？！。]|[?!.](?=\s)|(?=\n))[」』”"）)]*/);
  const head = m?.[0].trim();
  const rest = head ? s.slice(m![0].length).trim() : '';
  return head && rest ? { head, rest } : { head: s };
}

/** Split the "(Recommended)" after an option name out to be shown as a small tag in the UI. */
export function splitRec(label: string): { label: string; rec: boolean } {
  const cut = label.replace(/\s*[（(]\s*(?:recommended|推荐)\s*[)）]\s*$/i, ''); // zh-ok
  return cut && cut !== label ? { label: cut, rec: true } : { label, rec: false };
}

/** Which of the waiting ones to expand: the one the user opened stays if it's still there; if gone (answered, withdrawn), expand the topmost one that can be answered in place. */
export function openedOf(opened: string | null, rows: { id: string; inline: boolean }[]): string | null {
  if (opened && rows.some((r) => r.id === opened)) return opened;
  return rows.find((r) => r.inline)?.id ?? null;
}

/** How long errored-and-stopped ones stay on Home (earlier ones are visible only on the task page) */
export const FAILED_SHOW_MS = 24 * 3600_000;

/**
 * Stopped by an error and not resumed (a login expiry cut off two, and Home no longer showed them: "these are all stuck here, and Home doesn't show what's running").
 * Ignored, archived, and ones with a card waiting for you don't count; one that reruns itself (you never spoke in it) and whose later run started again no longer shows the earlier failed one.
 */
export function homeFailed(tasks: Task[], asked: ReadonlySet<string>, now: number): Task[] {
  const began = (t: Task) => Date.parse(t.last_turn_at ?? t.last_activity) || 0;
  return tasks.filter((t) => {
    if (!failedNow(t) || t.hidden || t.archived || asked.has(t.id)) return false;
    const at = Date.parse(t.failed_at!);
    if (!(now - at < FAILED_SHOW_MS)) return false;
    return !!t.asked || !tasks.some((x) => x.id !== t.id && !x.asked && pcOf(x.id) === pcOf(t.id) && x.project === t.project && x.name === t.name && began(x) > at);
  });
}

/**
 * "Running" (formerly "doing", renamed to match the official wording): windows that are busy (thinking, running a command, and ones silent for long also count).
 * Those silent for long (red dot, formerly the Home "trouble" block) sort first, the rest by when this turn started, newest first.
 * Not sorted by "who just had activity": with several windows working together the order would change every few seconds and the whole page would flicker.
 * Ones stopped by an error (red dot "failed") are also shown here, ahead of those silent for long; "N running" doesn't count them.
 */
export function homeRunning(tasks: Task[], cards: Card[], now: number, tr: Tr): DoingRow[] {
  const red = (r: DoingRow) => (r.dot === 'fail' ? 0 : r.dot === 'red' ? 1 : 2);
  // Ones waiting for you (with a card, stuck on a dialog in the window) are in "needs you" above and not listed again here.
  // Whether something counts as running has only one rule, also used by "N running" in the project picker and "by project" on the task page
  const asks = askedIds(cards);
  const failed = new Set(homeFailed(tasks, asks, now));
  return tasks
    .filter((t) => failed.has(t) || isRunning(t, asks))
    .flatMap((t) => {
      const row = rowOf(t, cards, now, tr).row;
      return row ? [{ row, since: Date.parse((failed.has(t) ? t.failed_at : t.turn_since) ?? '') || 0 }] : [];
    })
    .sort((a, b) => red(a.row) - red(b.row) || b.since - a.since || (a.row.id < b.row.id ? -1 : 1))
    .map((x) => x.row);
}

/**
 * How the items in Home "waiting for your decision" are ordered: most recent on top, with "waiting for you in the window" items mixed with cards by time.
 * Cards show at most max, but ones waiting in a window aren't collapsed: the "View all" page doesn't have them, so collapsing would lose them.
 */
export function decideRows<C extends { since: number }, W extends { since: number }>(cards: C[], windows: W[], max: number): { card?: C; window?: W; since: number }[] {
  return [...cards.slice(0, max).map((card) => ({ card, since: card.since })), ...windows.map((window) => ({ window, since: window.since }))].sort((a, b) => b.since - a.since);
}

/** Which one is new (the most recent); known is what was seen last time, null means the ledger was just obtained: ones that were already there don't count as new. */
export function newcomer(known: Set<string> | null, ids: string[]): string | null {
  return known ? (ids.find((id) => !known.has(id)) ?? null) : null;
}

/** Where to scroll to see the most recent in full: back to the top if it fits from the top (with the status card showing too), otherwise starting from "needs you". */
export function landAt(firstBottom: number, titleTop: number, viewH: number, inset: number): number {
  return firstBottom <= viewH ? 0 : Math.max(0, titleTop - inset - 8);
}
