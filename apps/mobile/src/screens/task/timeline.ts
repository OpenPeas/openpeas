// "Conversation and process" (merged into one line, collapsed into one row between two sentences and tapped to open,
// the step in progress always expanded, the thinking process not shown for now). What you said, what Claude said midway, what was done between two sentences, and how each round ended are arranged by time in one column going down;
// the "heartbeat" line above the input box says what it is doing and for how long. Pure functions, tested in Node; the Mac uses the same set (apps/desktop/mac/CouchShip/ProcessTimeline.swift).
import type { Checklist, DetailMessage, Task, TaskDetail } from '../../sync/ledger.ts';
import { backgroundLine } from './background.ts';
import { plainOf } from '../../ui/plainText.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

export type StepKind = 'run' | 'read' | 'search' | 'edit' | 'agent' | 'web';
export type Step = { kind: StepKind; at: string; command?: string; file?: string; what?: string; error?: boolean };
export type Live = { kind: 'run' | 'agent'; since: string; command?: string; what?: string };
export type Receipt = { kind: 'started'; at: string } | { kind: 'queued' };

export type Item =
  | { kind: 'message'; m: DetailMessage; index: number; receipt?: Receipt }
  | { kind: 'fold'; id: string; steps: Step[] }
  | { kind: 'end'; m: DetailMessage }
  | { kind: 'live'; rows: Live[] }
  /** The checklist finished in the previous round: it stays where it was finished, moves up with the conversation, collapsed to one line, tap to see all */
  | { kind: 'list'; list: Checklist };

const KINDS: StepKind[] = ['read', 'search', 'edit', 'agent', 'web'];
const t = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN);

export const isTurnEnd = (m: DetailMessage) => m.who === 'note' && m.kind === 'turn';

/**
 * What time this sentence sorts at: a sentence sent from the phone sorts at the time the phone sent it (sent_at; when the window is busy the computer receives it at 02:21 and only hands it in at 02:23,
 * and sorting by the handing-in time would move this sentence from the very bottom to after a few groups of commands in the middle, looking like it vanished); without sent_at, use the time the window accepted it.
 */
export const msgAt = (m: DetailMessage): number => t((m as { sent_at?: string | null }).sent_at ?? m.at);

/** A picture Claude drew for people to see: one row in the conversation, placed at the position where it was drawn. */
export const isDrawing = (m: DetailMessage) => m.who === 'note' && m.kind === 'drawing';

/** What the conversation recognizes: you, Claude, the model-switch line, the round-end line, a picture Claude drew; nothing else is shown. */
const shown = (m: DetailMessage) =>
  m.who === 'you' || m.who === 'claude' || (m.who === 'note' && (m.kind === 'model' || m.kind === 'turn' || m.kind === 'drawing' || (m.kind === 'settled' && !!m.text)));

/** How long to keep the text being written after it finishes (waiting for that sentence to enter the conversation); if it has not arrived by then, drop it, so a stretch of text nobody claims is never left hanging */
export const LIVE_HOLD_MS = 8000;
/** The kept text: `last` is the marker of Claude's last sentence in the conversation at the moment it was kept, `at` is the last time the computer reported it */
export type HeldLive = { text: string; last: string; at: number };
/**
 * Until when the text appearing as it is written is drawn (seen in a simulator screen recording): as soon as the computer finishes writing it stops reporting the text being written, but that sentence enters the conversation a second or two later
 * (the conversation is pushed only every 2.5 seconds), and in between the whole stretch of text vanishes, the page jumps back to the top, and then it pops up again. So after it finishes it is kept as it was, until Claude has one more sentence in the conversation
 * (`last` changed), then dropped, with the position unchanged; if that never comes, dropped after LIVE_HOLD_MS.
 * `live`: the text being written as reported by the computer this time (not given if not being written or already identical to the last sentence); `last`: the marker of Claude's last sentence in the conversation (empty string if none).
 */
export function holdLive(prev: HeldLive | undefined, live: string | undefined, last: string, now: number): HeldLive | undefined {
  if (live) return prev && prev.text === live && prev.last === last ? prev : { text: live, last, at: now };
  if (!prev || last !== prev.last || now - prev.at > LIVE_HOLD_MS) return undefined;
  return prev;
}

/**
 * Which pictures are drawn directly: the newest keep of them (each is a web component, and a phone cannot cope with too many open on one page); earlier ones take one row first and are drawn only on tap.
 * Returns the messages to draw directly.
 */
export function liveDrawings(items: Item[], keep: number): Set<DetailMessage> {
  const all = items.flatMap((it) => (it.kind === 'message' && isDrawing(it.m) ? [it.m] : []));
  return new Set(all.slice(Math.max(0, all.length - keep)));
}

/**
 * The checklist is already the previous round's (at the bottom hangs the previous matter "3/3 all done", yet it is already doing something else):
 * every step is done, and a new round started after the checklist last changed. An unfinished one meeting a new round still counts as this round's (most likely continuing).
 */
export function staleChecklist(task: Pick<Task, 'checklist' | 'last_turn_at'> | undefined): boolean {
  const items = task?.checklist?.items ?? [];
  if (!items.length || !items.every((i) => i.status === 'completed')) return false;
  const changed = t(task?.checklist?.at);
  const turn = t(task?.last_turn_at);
  return Number.isFinite(changed) && Number.isFinite(turn) && turn > changed + 1000;
}

/** placeAt: when given, it is placed at this moment (a lone picture is placed at the moment "Send" was tapped, sentPics.picPlaces) */
export function buildTimeline(d: TaskDetail | undefined, task: Pick<Task, 'busy' | 'window'> & Partial<Pick<Task, 'checklist' | 'last_turn_at'>> | undefined, placeAt?: Map<DetailMessage, number>): Item[] {
  if (!d) return [];
  const msgs = (d.messages ?? []).filter(shown);
  const busy = !!task?.busy;
  const runningNow = d.running ?? [];
  const isRunning = (c: { command: string; at: string }) => runningNow.some((r) => r.command === c.command && r.since === c.at);

  const steps: Step[] = (d.commands ?? []).filter((c) => !isRunning(c)).map((c) => ({ kind: 'run', at: c.at, command: c.command, error: c.error }));
  const live: Live[] = runningNow.map((r) => ({ kind: 'run', since: r.since, command: r.command }));
  for (const s of d.steps ?? []) {
    if (!KINDS.includes(s.kind as StepKind)) continue;
    if (s.kind === 'agent' && !s.done_at && busy) {
      live.push({ kind: 'agent', since: s.at, what: s.what });
      continue;
    }
    steps.push({ kind: s.kind as StepKind, at: s.at, file: s.file, what: s.what, error: s.error });
  }
  // The phone gets only the most recent sentences (earlier ones are fetched by "See earlier"): steps earlier than the first sentence belong to the part not shown
  const cutoff = d.earlier && msgs.length ? t(msgs[0].at) : NaN;
  const kept = Number.isFinite(cutoff) ? steps.filter((s) => !(t(s.at) < cutoff)) : steps;

  // Sorted by time; at the same moment the sentence comes before the step (the sentence said before this step is reported together with it)
  type Entry = { at: number; order: number; i: number; m?: DetailMessage; s?: Step; list?: Checklist };
  const old = staleChecklist(task as Pick<Task, 'checklist' | 'last_turn_at'>) ? task?.checklist ?? undefined : undefined;
  const entries: Entry[] = [
    ...msgs.map((m, i) => ({ at: placeAt?.get(m) ?? (msgAt(m) || 0), order: 0, i, m })),
    ...kept.map((s, i) => ({ at: t(s.at) || 0, order: 1, i, s })),
    ...(old ? [{ at: t(old.at) || 0, order: 2, i: 0, list: old }] : []),
  ].sort((a, b) => a.at - b.at || a.order - b.order || a.i - b.i);

  let lastYou = -1;
  msgs.forEach((m, i) => {
    if (m.who === 'you') lastYou = i;
  });
  let receipt: Receipt | undefined;
  const ts = t(d.turn_started_at);
  // It has already gone on to say something, so it saw this sentence, so "queued" is no longer written
  const answered = msgs.slice(lastYou + 1).some((m) => m.who === 'claude');
  if (lastYou >= 0 && busy && !answered && Number.isFinite(ts) && !['stopped', 'closed', 'collapsed'].includes(task?.window ?? '')) {
    // The round that started after (or at the same time as) this sentence is the one doing it
    // A sentence sent from the phone or the Mac client is recorded in the conversation only at the moment it is handed into the window (engine.rs pushes only when the result of handing in returns): once recorded, it has gone in,
    // so "queued" is no longer written (measured 2026-12-09: it entered the window at 11:24:16 and this round started at 11:22:51, yet the orange text "Queued: it will look at this when the round is done" stayed below,
    // and people would tap to interrupt following that text). Only a sentence typed in the computer's own window (via 'pc') is still judged by when this round started
    const started = ts + 1000 >= t(msgs[lastYou].at);
    receipt = started ? { kind: 'started', at: d.turn_started_at as string } : msgs[lastYou].via === 'pc' ? { kind: 'queued' } : undefined;
  }

  const items: Item[] = [];
  let group: Step[] = [];
  const flush = () => {
    if (!group.length) return;
    items.push({ kind: 'fold', id: `fold-${group[0].at}-${items.length}`, steps: group });
    group = [];
  };
  for (const e of entries) {
    if (e.s) {
      group.push(e.s);
      continue;
    }
    if (e.list) {
      flush();
      items.push({ kind: 'list', list: e.list });
      continue;
    }
    const m = e.m as DetailMessage;
    flush();
    if (isTurnEnd(m)) items.push({ kind: 'end', m });
    else items.push({ kind: 'message', m, index: e.i, receipt: e.i === lastYou ? receipt : undefined });
  }
  flush();
  if (live.length) items.push({ kind: 'live', rows: live });
  return items;
}

/**
 * What the "Copy" and "Share" under each round's reply copy, and where they sit.
 * A segment = everything Claude said between one sentence of yours and your next sentence (in conversation order). The last segment to the end of the list counts as cut off: the sentence this phone just sent that the computer has not pushed back
 * (not in items) also counts as a cut-off, and whether it appears depends only on "done or not" below.
 * Each sentence follows the text on screen (plainOf: no formatting marks, lists with dots, code blocks as is, tables drawn as on the phone), with a blank line between sentences. Commands (the collapsed "ran N commands"),
 * checklists, pictures, the model-switch line and the round-end line are not copied. Returns: which index in items Claude's last sentence of this segment is -> the copied text.
 * **Not shown while still working** (to avoid copying half): when the window is busy, only the segments finished before this round started are given --
 * those whose last sentence is earlier than the time this round started (opt.turnStart, turn_started_at in the detail), or that sit before the last "round ended" line. A sentence you inserted while it was working,
 * the segment before the insertion also counts as this round's and appears only when the whole round is done. When neither is known (older conversation did not record round ends), while busy none appear. A segment where Claude said nothing does not appear either.
 */
export function turnReplies(items: Item[], busy: boolean, opt: { turnStart?: string | null } = {}): Map<number, string> {
  const out = new Map<number, string>();
  let lastEnd = -1;
  items.forEach((it, i) => {
    if (it.kind === 'end') lastEnd = i;
  });
  const start = t(opt.turnStart);
  const done = (i: number) => {
    if (!busy) return true;
    if (i < lastEnd) return true;
    const it = items[i];
    return Number.isFinite(start) && it.kind === 'message' && msgAt(it.m) < start;
  };
  let said: string[] = [];
  let last = -1;
  const close = () => {
    if (last >= 0 && said.length && done(last)) out.set(last, said.join('\n\n'));
    said = [];
    last = -1;
  };
  items.forEach((it, i) => {
    if (it.kind !== 'message') return;
    if (it.m.who === 'you') return close();
    if (it.m.who !== 'claude') return;
    const words = plainOf(it.m.text ?? '');
    if (!words) return;
    said.push(words);
    last = i;
  });
  close();
  return out;
}

/** "Ran 3 commands, changed 2 files, looked at 8 files": commands, changed files, looked-at files (the same file counted once), searches, helpers, web. */
export function foldSummary(steps: Step[], tr: Tr): string {
  const distinct = (k: StepKind) => {
    const s = steps.filter((x) => x.kind === k);
    return new Set(s.filter((x) => x.file).map((x) => x.file)).size + s.filter((x) => !x.file).length;
  };
  const count = (k: StepKind) => steps.filter((x) => x.kind === k).length;
  const parts: [string, number][] = [
    ['proc.foldRun', count('run')],
    ['proc.foldEdit', distinct('edit')],
    ['proc.foldRead', distinct('read')],
    ['proc.foldSearch', count('search')],
    ['proc.foldAgent', count('agent')],
    ['proc.foldWeb', count('web')],
  ];
  const text = parts
    .filter(([, n]) => n > 0)
    .map(([k, n]) => tr(k, { count: n }))
    .join(tr('proc.foldSep'));
  return text.slice(0, 1).toUpperCase() + text.slice(1);
}

/** The line for a question to you that was resolved elsewhere and closed automatically. */
export function settledLine(m: DetailMessage, tr: Tr): string {
  return tr(m.who === 'note' && m.outcome === 'branch_gone' ? 'detail.settledGone' : 'detail.settledMerged', { q: m.text ?? '' });
}

/** How long: the heartbeat has seconds; a round that ended more than a minute ago shows only minutes. */
export function durClock(sec: number, tr: Tr): string {
  const s = Math.max(0, Math.floor(sec));
  if (s < 60) return tr('proc.durS', { n: s });
  if (s < 3600) return tr('proc.durMS', { m: Math.floor(s / 60), s: s % 60 });
  return tr('proc.durHM', { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60) });
}
export function durRough(sec: number, tr: Tr): string {
  const s = Math.max(0, Math.floor(sec));
  if (s < 60) return tr('proc.durS', { n: s });
  if (s < 3600) return tr('proc.durM', { n: Math.floor(s / 60) });
  return tr('proc.durHM', { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60) });
}

/** How a round ended: "Done · took 18 minutes", "Stopped · worked 2 minutes", "Stopped on error · worked 25 minutes". */
export function endLine(m: DetailMessage, tr: Tr): string {
  const ms = m.who === 'note' ? m.ms : undefined;
  const took = typeof ms === 'number' ? durRough(ms / 1000, tr) : null;
  if (m.who === 'note' && m.outcome === 'stopped') return took ? tr('proc.endStopped', { d: took }) : tr('proc.endStoppedQuick');
  // One that stopped on an error (login expired, rate limit, service error) is not done; the reason Claude gives is error, and which kind is not said
  if (m.who === 'note' && m.reason === 'error') return took ? tr('proc.endFailed', { d: took }) : tr('proc.endFailedQuick');
  return took ? tr('proc.endDone', { d: took }) : tr('detail.turnDone');
}

/**
 * The line above the input box: running a command, a helper working, thinking of the next step, with how long it has run (the bottom line of the Claude desktop app "Running a command 18m 35s").
 * `from`: the time Send was tapped for the sentence this phone just sent; that line is drawn from the moment Send is tapped (early.ts). After the computer says it is busy,
 * "thinking" is also counted from here, not from when the window accepted the sentence or this round started, so the timer does not jump back; after it has run a command or done a step, it counts from that step as before.
 */
export function heartbeat(d: TaskDetail | undefined, task: Pick<Task, 'busy' | 'window' | 'background'> | undefined, now: number, tr: Tr, from?: number): string | null {
  if (!task?.busy || ['stopped', 'closed', 'collapsed'].includes(task.window)) return null;
  // This round stopped but work left running in the background is still going: once it finishes Claude carries on by itself, so "thinking" is not written
  if (task.background) return backgroundLine(task.background, tr);
  const running = d?.running ?? [];
  if (running.length) {
    const since = Math.min(...running.map((r) => t(r.since)).filter(Number.isFinite));
    const dur = durClock((now - (Number.isFinite(since) ? since : now)) / 1000, tr);
    return running.length > 1 ? tr('proc.beatRunN', { count: running.length, d: dur }) : tr('proc.beatRun', { d: dur });
  }
  const helpers = (d?.steps ?? []).filter((s) => s.kind === 'agent' && !s.done_at);
  if (helpers.length) {
    const since = Math.min(...helpers.map((s) => t(s.at)).filter(Number.isFinite));
    return tr('proc.beatHelpers', { count: helpers.length, d: durClock((now - (Number.isFinite(since) ? since : now)) / 1000, tr) });
  }
  // What it is doing at this moment within one request: writing an answer, writing a tool call, counted from this moment
  const live = d?.live;
  if (live && (live.phase === 'writing' || live.phase === 'tool')) {
    const s = t(live.since);
    const dur = durClock((now - (Number.isFinite(s) ? s : now)) / 1000, tr);
    if (live.phase === 'writing') return tr('proc.beatWriting', { d: dur });
    const key = toolKey(live.tool);
    return key === 'toolRun' ? tr('proc.beatRun', { d: dur }) : tr('proc.beatTool', { what: tr(`proc.${key}`), d: dur });
  }
  const last =
    from !== undefined
      ? Math.max(from, ...[d?.commands?.at(-1)?.at, d?.steps?.at(-1)?.at].map((x) => t(x)).filter(Number.isFinite))
      : Math.max(...[d?.messages?.at(-1)?.at, d?.commands?.at(-1)?.at, d?.steps?.at(-1)?.at, d?.turn_started_at].map((x) => t(x)).filter(Number.isFinite));
  // When the computer says it is thinking (only newer computers say so) write "Thinking"; an older computer does not know whether it is thinking or writing, and as before writes only "Running"
  return tr(live?.phase === 'thinking' ? 'proc.beatThinkingNow' : 'proc.beatThinking', { d: durClock((now - (Number.isFinite(last) ? last : now)) / 1000, tr) });
}

/**
 * What the tool call being written is called ("Running · editing file · 3 seconds"): Claude Code's tool name mapped to a plain-language action, language file proc.tool*.
 * Ones not recognized (various MCP tools) write "using a tool"; CouchShip's own "ask you" and the desktop app's question write "preparing to ask you".
 */
export function toolKey(tool: string | undefined): string {
  const n = tool ?? '';
  if (n === 'Bash') return 'toolRun';
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(n)) return 'toolEdit';
  if (n === 'Read') return 'toolRead';
  if (n === 'Grep' || n === 'Glob') return 'toolSearch';
  if (n === 'Agent' || n === 'Task') return 'toolAgent';
  if (n === 'WebSearch' || n === 'WebFetch') return 'toolWeb';
  if (n === 'AskUserQuestion' || /__(ask|wrap_up)$/.test(n)) return 'toolAsk';
  return 'toolOther';
}

/** Whether what is drawn is the same: unchanged items are not redrawn (each time the window says a sentence, the hundred before it need not be redrawn). */
export function sameItem(a: Item, b: Item): boolean {
  if (a === b) return true;
  if (a.kind === 'message') return b.kind === 'message' && a.m === b.m && a.receipt?.kind === b.receipt?.kind && (a.receipt as { at?: string } | undefined)?.at === (b.receipt as { at?: string } | undefined)?.at;
  if (a.kind === 'end') return b.kind === 'end' && a.m === b.m;
  const flat = (x: object, y: object) => {
    const k = Object.keys(x);
    return k.length === Object.keys(y).length && k.every((f) => (x as Record<string, unknown>)[f] === (y as Record<string, unknown>)[f]);
  };
  const list = (x: object[], y: object[]) => x.length === y.length && x.every((v, i) => flat(v, y[i]));
  if (a.kind === 'fold') return b.kind === 'fold' && list(a.steps, b.steps);
  if (a.kind === 'list') return b.kind === 'list' && a.list.at === b.list.at && a.list.items.length === b.list.items.length;
  return b.kind === 'live' && list(a.rows, b.rows);
}

/** After how long of silence the next sentence gets a time line above it */
const QUIET_MS = 20 * 60_000;

/**
 * The centered time line in the middle of the conversation, like "Messages": written only after a gap of 20+ minutes or a change of day, not under every sentence.
 * Today's shows only the time, yesterday's "Yesterday 21:40", earlier "Dec 1 09:05". Aligned one-to-one with items, undefined where there is none.
 */
export function timeMarks(items: Item[], now: number, tr: Tr, placeAt?: Map<DetailMessage, number>): (string | undefined)[] {
  let last = NaN;
  const dayOf = (back: number) => {
    const x = new Date(now);
    x.setDate(x.getDate() - back);
    return x.toDateString();
  };
  return items.map((it) => {
    if (it.kind !== 'message' || it.m.who === 'note') return undefined;
    const at = placeAt?.get(it.m) ?? msgAt(it.m);
    if (!Number.isFinite(at)) return undefined;
    const d = new Date(at);
    const show = !Number.isFinite(last) || at - last >= QUIET_MS || new Date(last).toDateString() !== d.toDateString();
    last = at;
    if (!show) return undefined;
    const clock = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const day = d.toDateString();
    return day === dayOf(0) ? clock : `${day === dayOf(1) ? tr('tasks.yesterday') : tr('tasks.date', { m: d.getMonth() + 1, d: d.getDate() })} ${clock}`;
  });
}

/**
 * Each item has a fixed id: decided by content, not by position (keeping at most 100 sentences, dropping one from the head when one arrives, so ids by position would all change).
 * The collapsed steps are identified by the sentence before them: when the computer squeezes out the earliest segment, the first step of that group changes, and identifying by the first step would redraw the whole group as new.
 */
/** What time this row of the conversation is (milliseconds; the "in progress" rows have no time of their own, returning NaN). A sentence you sent that the computer's copy has not yet received is placed by it (queued.ts). */
export function itemAt(it: Item, placeAt?: Map<DetailMessage, number>): number {
  // A lone picture is placed at the moment "Send" was tapped (placeAt): comparisons of order also follow it, otherwise a later sentence would be placed before it
  if (it.kind === 'message') return placeAt?.get(it.m) ?? msgAt(it.m);
  if (it.kind === 'fold') return t(it.steps[0]?.at);
  if (it.kind === 'end') return t(it.m.at);
  if (it.kind === 'list') return t(it.list.at);
  return NaN;
}

export function itemKeys(items: Item[]): string[] {
  const n = new Map<string, number>();
  let prev = 'head';
  return items.map((it) => {
    const base = it.kind === 'live' ? 'live' : it.kind === 'fold' ? `fold-after-${prev}` : it.kind === 'list' ? `list-${it.list.at}` : `${it.kind}-${it.m.who}-${it.m.at}`;
    const seen = n.get(base) ?? 0;
    n.set(base, seen + 1);
    const key = seen ? `${base}-${seen}` : base;
    if (it.kind === 'message' || it.kind === 'end') prev = key;
    return key;
  });
}
