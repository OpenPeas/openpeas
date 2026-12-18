// The phone's copy of the ledger. The phone does not compute state itself, it only displays the computer's ledger.
// Pure functions: a full snapshot replaces directly; a delta is applied only when base_version matches, otherwise a fresh full snapshot is requested.

export type Quota = { pct: number; reset_at: string } | null;
/** Other quotas Claude reports besides the 5-hour and weekly ones (`quota.more`): kind is a kind name Claude made up, pct is the remainder, reset_at is omitted when unavailable */
export type QuotaMore = { kind: string; pct: number; reset_at?: string };
/**
 * List for picking a model (computer.models): id is the alias (used to send task.model), model is the full name,
 * price_ratio is the price multiple relative to the first, tag is a note on speed, capability and the like (one sentence, or a whole set given per language). All from the official price-list file.
 */
export type ModelInfo = { id: string; model?: string; label: string; price_ratio?: number; default_effort?: string; tag?: string | Record<string, string> };

export type Computer = { label: string; quota: { h5: Quota; d7: Quota; more?: QuotaMore[] }; today_tokens: number | null; /** today's API-equivalent price (USD), omitted when there is no pricing */ today_usd?: number | null; /** which day on the computer today_* refers to (YYYY-MM-DD), and how many requests today; omitted by old computers */ today_day?: string; today_requests?: number; models?: ModelInfo[]; /** which model and depth the new task's bottom-right shows first: the last one picked, the one in Claude settings, or the most recently used; omitted when the computer does not say */ new_task_model?: { model: string; effort?: string | null }; /** archived projects, by name (project.archive); omitted when none */ archived_projects?: string[]; /** where a new folder goes when there is no project yet (~/Projects, a new user opening the first task from the phone); omitted by old computers */ new_folder_parent?: string; /** which mode a new task picks first: the most recently used on the computer, or auto if none; its presence also means this computer recognizes the five official modes; omitted by old computers */ new_task_mode?: string; /** Claude Code's built-in slash commands: the list that pops up when typing "/" in the compose box; omitted when the computer could not read them, and then the list does not pop up */ commands?: { name: string; aliases?: string[] }[]; /** the modes this computer recognizes (dontAsk was added later); omitted by old computers, meaning the five without dontAsk */ modes?: string[]; /** helpers a new task can pick (--agent): Claude Code's built-in ones; its presence also means this computer recognizes task.new's agent; omitted by old computers */ agents?: { name: string }[]; /** whether "Use Chrome" on the new-task page starts on or off: how it was when the last task was opened; its presence also means this computer recognizes task.new's chrome; omitted by old computers */ new_task_chrome?: boolean; /** right after a fresh install the computer is still reading earlier tasks and spending (the first minute or two): home says a line about it; omitted once done reading and by old computers */ reading_past?: true };

export type DiffLine = { op: '+' | '-' | ' '; text: string };

/** later: "Later" was tapped (card.later): still open and answerable, not counted, no reminder. */
/** from_window: this question has been sent back to that window's dialog and the phone can still answer it (multi.ts takes it from the task's in_window.card; the computer does not send this field) */
/** ignored: ignored from "Later" (card.ignore): listed in no list, the window keeps waiting, and it can still be answered on the task page. */
export type Card = CardKinds & { later?: boolean; ignored?: boolean; from_window?: boolean };
type CardKinds =
  | {
      id: string;
      kind: 'permission';
      task_id: string;
      title?: string;
      command?: string;
      since: string;
      choices: string[];
      // changing files and other tools
      tool?: string;
      file?: string;
      diff?: DiffLine[];
      add?: number;
      del?: number;
      url?: string;
      params?: string;
      // plain-language description of the command to run, computed by the computer
      explain?: CmdExplain;
      // how many times this task has asked today (from 2), how many times within 10 minutes, and the kind remembered by "always allow"
      asks_today?: number;
      asks_recent?: number;
      always?: string;
    }
  | { id: string; kind: 'question'; task_id: string; question: string; options: { id: string; label: string; description?: string; app?: string }[]; multi?: boolean; free_text?: boolean; questions?: QuestionPart[]; closing?: boolean; text?: string; main_branch?: string; since: string; /** Claude just drew a picture before this question in the same turn: the card gets an extra line "has a picture, tap to see", the picture is in the task page's conversation; omitted by old computers */ drawing?: boolean; /** the window proposes opening another task (the desktop app's "suggest a new task"): title, task description, whether a separate folder; wait = the window waits for someone to choose on the computer, the phone cannot answer; omitted by old computers */ proposal?: { title: string; prompt: string; worktree?: boolean; wait?: boolean }; /** needs to be done at the computer (in a turn started from the phone, Claude hit something only doable on the computer: typing a password, signing in in the computer's browser, clicking a system dialog): what is what to do, why is why it can only be done on the computer (may be absent); only one "Got it" button, tapping it sends nothing to the window; omitted by old computers */ at_computer?: { what: string; why?: string } }
  | { id: string; kind: 'plan'; task_id: string; title: string; text?: string; since: string; choices: string[] }
  | { id: string; kind: 'merge'; task_id: string; title: string; since: string; choices: string[]; branch?: string; main_branch?: string; commits?: number; files?: number; committed_at?: string; say?: string; file_names?: string[]; subjects?: string[]; in_copy?: boolean; last_words?: string }
  | { id: string; kind: 'release'; task_id: string; since: string; project: string; last_release_at?: string; live_version?: string; items?: { task_id: string; name: string; merged_at: string }[]; say?: string }
  | { id: string; kind: string; task_id: string; since: string; [k: string]: unknown };

/** Plain-language description of a command: impact, step keys, number of steps not listed. */
export type CmdExplain = { impact: string; steps: { k: string; x?: string }[]; more?: number };

export type Task = {
  id: string;
  name: string;
  project: string;
  branch?: string | null;
  stage: 'doing' | 'committed' | 'merged' | 'released' | 'verified' | 'no_change';
  busy: boolean;
  window: 'open' | 'collapsed' | 'closed' | 'stopped';
  tier: 'ask' | 'auto' | 'official';
  /** which official mode the window is running in now (auto, default, acceptEdits, plan, bypassPermissions, dontAsk); omitted by old computers */
  mode?: string | null;
  last_activity: string;
  steps?: string | null;
  windows?: string[]; // this task's window (session) ids, used to match task_ref.window in the daily suggestions
  pc_label?: string; // added by the phone itself: when connected to two or more computers, the name of the one this task is on (multi.ts), not sent by the computer; the project name project carries no computer name
  // The following are for the task page, left blank when unavailable
  main_branch?: string | null; // main branch name
  commits?: number | null; // commits on the branch not yet merged
  uncommitted?: number | null; // files not committed
  committed_at?: string | null; // last commit
  merged_at?: string | null;
  released_at?: string | null;
  release_check?: boolean; // the project has release checks hooked up
  in_copy?: boolean; // done in a separate copy (worktree), the UI says "Worktree" (it used to say "work in a copy"), not the branch name
  last_command?: string | null; // the last command that was running (Pane "something wrong")
  asked?: string | null; // the first thing you said to it (after install, one line, at most 120 characters), used as the task's title; windows opened before install have none, use name
  running?: { command: string; since: string } | null; // the command running now; none between two commands
  verified_at?: string | null;
  away_until?: string | null; // the time the regular automatic away timer is due
  /** a round finished that you have not seen (the official sidebar's blue dot): the computer records it when a round finishes; opening it in CouchShip, continuing to talk in that window, or tapping "Seen" clears it. Not sent by old computers. */
  unseen?: boolean;
  /** the last round stopped on an error (sign-in expired, rate limit, service error), since what time; absent once it starts working again or while waiting on you. Claude only says it errored, not which kind. Not sent by old computers. */
  failed_at?: string | null;
  /** Pinned: always at the top of the task page. Not sent by old computers. */
  pinned?: boolean;
  /** filled in from Claude's task list from before install, window never opened: it is history, not finished, and home "recent tasks" does not list it; not sent by old computers */
  history?: boolean;
  hidden?: boolean; // ignored (swipe left, task.hide): just not listed, work continues; the computer puts it back by itself when there is new activity
  archived?: boolean; // added by the phone itself: its project is archived (computer.archived_projects, multi.ts), not sent by the computer
  pc_offline?: boolean; // added by the phone itself: the computer it is on is offline (the kind where the UI says "computer offline", ones still connecting do not count; multi.ts), not counted as running, not sent by the computer
  waiting_in_window?: boolean; // Claude Code says it is waiting for you in its own window's dialog (a question, a permission); when there is no card for it here, Pane writes a line "waiting for you in the window"
  in_window?: InWindow | null; // what it is waiting for, where the window is, what the card's buttons can do
  // Model and thinking depth picking: what is in use now; absent until the computer has reported
  model?: string | null; // full model name, e.g. claude-sonnet-5-5
  model_label?: string | null; // 「Sonnet 5.5」
  effort?: string | null; // low / medium / high / xhigh / max；absent when unavailable
  model_by?: 'phone' | 'pc' | null;
  model_at?: string | null;
  /** the phone's switch did not take (the first request after switching was rejected): the new entry is recognized by at, shown as MS4 */
  model_failed?: { model?: string; model_label?: string; reason?: string; at: string } | null;
  /** what the computer window itself shows is not what is in use now (the desktop app did not switch, or a terminal window never switches for it): a line at the top of the model menu; gone once the window switched, a new one was picked, or it was switched on the computer. Not sent by old computers */
  model_window_differs?: boolean | null;
  /** how much this task has used in total since install (the four kinds of tokens added up) and roughly how many US dollars at pay-per-use; no dollar figure for a model not in the price list; absent before the first request */
  usage?: { tokens: number; usd?: number | null } | null;
  /** what time this round started; absent when no round is running ("working · this round 24 minutes") */
  turn_since?: string | null;
  /** the time work last started, not cleared when a round finishes; the task page sorts by it, latest on top. Carried by every item from new computers; absent from old ones */
  last_turn_at?: string | null;
  /** only present when really running and not waiting on you: the time of the last action of the window that has gone longest without moving among the running ones, from which "N minutes with no activity" is counted. Absent from old computers */
  quiet_since?: string | null;
  /** this round stopped but background work is still running (background commands, helpers): busy stays true, and this says what it is waiting on; n how many, what the first one, since when the wait began. Absent while a round is running. Absent from old computers */
  background?: {
    n: number;
    what?: string | null;
    since?: string | null;
    /** each one: id (used to stop it), kind (shell, subagent, monitor, workflow...), the window's plain-language line, the time it was first seen. Absent from old backends */
    items?: { id?: string | null; kind: string; what?: string | null; since?: string | null }[];
  } | null;
  /** when this task started: for ones opened after install it is when it was first seen; for ones from before install or already open at install it is when the session began in Claude's records (Apple-silicon Mac); written at the task's top right. Absent from old backends */
  started_at?: string | null;
  /** steps the window listed with Claude Code's own checklist tool; absent if none were listed */
  checklist?: Checklist | null;
  /**
   * which task it was split from (task id): another conversation opened from one in Claude desktop, or one opened by CouchShip's "open another copy to continue" (sync.rs Task.parent).
   * Omitted if none; when the phone merges ledgers it gets the computer prefix just like id (multi.ts). The UI only writes "split from X" (screens/tasks/split.ts).
   */
  parent?: string | null;
};

/** The window's task checklist: in the order the window listed them, each step's original wording untranslated. */
export type Checklist = {
  items: { id: string; text: string; status: 'pending' | 'in_progress' | 'completed' | string }[];
  at: string; // the time the computer last saw the checklist change
  truncated?: boolean;
};

export type RemoveReason = 'answered_on_pc' | 'answered_on_phone' | 'answered_by_other_phone' | 'expired' | 'window_gone';

/** Projects a new task can be opened in. */
export type Project = { id: string; name: string; path: string; git: boolean; exists: boolean; last_used: string; pc_label?: string /* added by the phone itself, same as Task.pc_label */ };

/** more: the computer's ledger did not fit in one message, and this many cards and tasks have not been fetched (filled in by ledger.more pages); absent once all are in. */
export type Ledger = { epoch: string; version: number; computer: Computer | null; cards: Card[]; tasks: Task[]; projects?: Project[]; more?: number };

export type Op =
  | { op: 'upsert'; coll: 'cards'; item: Card }
  | { op: 'upsert'; coll: 'tasks'; item: Task }
  | { op: 'remove'; coll: 'cards' | 'tasks'; id: string; reason?: RemoveReason }
  | { op: 'set'; coll: 'computer'; item: Computer };

export type Snapshot = { epoch: string; version: number; computer: Computer | null; cards: Card[]; tasks: Task[]; projects?: Project[]; more?: number };
/** The rest of the ledger: cards and tasks that did not fit in the full snapshot, coming page by page. */
export type More = { epoch: string; version: number; seq: number; last: boolean; cards?: Card[]; tasks?: Task[] };
/** to_version: which version this batch of deltas catches up to (carried by every message when the computer splits one catch-up into several; not sent by old computers). The UI does not switch until the phone has caught up to it, see core.ts catching */
export type Patch = { epoch: string; base_version: number; version: number; ops: Op[]; to_version?: number };

export const EMPTY: Ledger = { epoch: '', version: -1, computer: null, cards: [], tasks: [] };

export function applySnapshot(s: Snapshot): Ledger {
  const more = typeof s.more === 'number' && s.more > 0 ? { more: s.more } : {};
  return { epoch: s.epoch ?? '', version: s.version, computer: s.computer ?? null, cards: s.cards ?? [], tasks: s.tasks ?? [], projects: s.projects, ...more };
}

/**
 * Take in one page of "the rest of the ledger": only add cards and tasks not already in hand and leave existing ones alone (deltas are the accurate ones, and a page of old data must not change them back);
 * ones removed by a delta after the full snapshot (gone) are not added back either. A page from a different generation (different epoch) is discarded entirely. When the last page arrives everything counts as fetched.
 */
export function applyMore(l: Ledger, m: More, gone: { cards: Set<string>; tasks: Set<string> }): Ledger {
  if (l.version < 0 || m.epoch !== l.epoch) return l;
  const haveCards = new Set(l.cards.map((c) => c.id));
  const haveTasks = new Set(l.tasks.map((t) => t.id));
  const cards = (Array.isArray(m.cards) ? m.cards : []).filter((c) => c && typeof c.id === 'string' && !haveCards.has(c.id) && !gone.cards.has(c.id) && !!haveCards.add(c.id));
  const tasks = (Array.isArray(m.tasks) ? m.tasks : []).filter((t) => t && typeof t.id === 'string' && !haveTasks.has(t.id) && !gone.tasks.has(t.id) && !!haveTasks.add(t.id));
  const next: Ledger = { ...l, cards: cards.length ? [...l.cards, ...cards] : l.cards, tasks: tasks.length ? [...l.tasks, ...tasks] : l.tasks };
  if (m.last) delete next.more;
  else if (l.more) next.more = Math.max(1, l.more - cards.length - tasks.length);
  return next;
}

/** The computer says "which are still waiting on you and which are running now" (ledger.waiting): ids only, arriving first, ahead of the full snapshot and pages. cards: all cards that exist now; tasks: all tasks parked in their own window waiting on you; busy: all running tasks (if the computer does not say, this field is absent and nothing changes). */
export type Waiting = { epoch: string; version: number; cards: string[]; tasks: string[]; busy?: string[] };

/** These tasks are no longer waiting on you in the window; if none changed, the original array is returned */
function noWait(tasks: Task[], over: (t: Task) => boolean): Task[] {
  let hit = false;
  const next = tasks.map((t) => {
    if ((!t.in_window && !t.waiting_in_window) || !over(t)) return t;
    hit = true;
    return { ...t, in_window: null, waiting_in_window: false };
  });
  return hit ? next : tasks;
}

/** These tasks are no longer running: no longer write "running" or "N minutes unresponsive"; if none changed, the original array is returned */
function noRun(tasks: Task[], busy: Set<string>): Task[] {
  let hit = false;
  const next = tasks.map((t) => {
    if (!t.busy || busy.has(t.id)) return t;
    hit = true;
    return { ...t, busy: false, running: null, background: null, turn_since: null, quiet_since: null };
  });
  return hit ? next : tasks;
}

/**
 * Tasks left over as padding from last time: their page has not been redelivered, so it is not known whether they are moving now, and "how long without activity" is not judged
 * (Four tasks that finished long ago were padded in with their old "running" look, the time kept ticking, and it became red "1 hour unresponsive".)
 */
export const unjudged = (t: Task): Task => (t.busy && t.quiet_since !== null ? { ...t, quiet_since: null } : t);

/**
 * Take it in per "which are still waiting on you and which are running now": cards not on the list are removed, and tasks not on the list no longer count as waiting in the window or running.
 * A ledger of a different generation, or one newer than the list, is left alone (the list is a late-arriving stale statement). If nothing changed, the same object is returned.
 */
export function keepWaiting(l: Ledger, w: Waiting): Ledger {
  if (l.version < 0 || l.epoch !== w.epoch || l.version > w.version) return l;
  const c = new Set(w.cards);
  const t = new Set(w.tasks);
  const cards = l.cards.every((x) => c.has(x.id)) ? l.cards : l.cards.filter((x) => c.has(x.id));
  const still = noWait(l.tasks, (x) => !t.has(x.id));
  const tasks = Array.isArray(w.busy) ? noRun(still, new Set(w.busy)) : still;
  return cards === l.cards && tasks === l.tasks ? l : { ...l, cards, tasks };
}

/**
 * The "waiting for you in the window" card was tapped and the computer says it is no longer waiting: this one no longer counts as waiting.
 * since: when it started waiting at the time of the tap; if it is not the same wait (it is now waiting on something else), leave it alone.
 */
export function endWait(l: Ledger, taskId: string, since: string | undefined): Ledger {
  const tasks = noWait(l.tasks, (x) => x.id === taskId && x.in_window?.since === since);
  return tasks === l.tasks ? l : { ...l, tasks };
}

/** The computer has said these cards are done: remove them. If none are present, the same object is returned. */
export function dropCards(l: Ledger, over: ReadonlySet<string>): Ledger {
  return l.cards.some((c) => over.has(c.id)) ? { ...l, cards: l.cards.filter((c) => !over.has(c.id)) } : l;
}

/** The kinds of reply to an answer that say this card needs no more attention from you, and the reasons for withdrawing a card. Others (this card cannot be answered on the phone) are not in it: the card keeps waiting. */
export const ANSWER_OVER: Readonly<Record<string, RemoveReason>> = {
  applied: 'answered_on_phone',
  handled_on_pc: 'answered_on_pc',
  handled_by_other_phone: 'answered_by_other_phone',
  expired: 'expired',
  window_gone: 'window_gone',
};

export type PatchResult = { ledger: Ledger; needSync: boolean; removed: { coll: string; id: string; reason?: RemoveReason }[] };

export function applyPatch(l: Ledger, p: Patch): PatchResult {
  // The ledger changed generation (the computer was reinstalled or the ledger rebuilt, version numbers restart): deltas of the old generation are never used, a full snapshot is needed
  if (l.version < 0 || p.epoch !== l.epoch) return { ledger: l, needSync: true, removed: [] };
  if (p.base_version !== l.version) {
    // An old delta (already included in the current version) is simply ignored; only a gap needs a full snapshot
    return { ledger: l, needSync: p.version > l.version, removed: [] };
  }
  let cards = l.cards;
  let tasks = l.tasks;
  let computer = l.computer;
  const removed: PatchResult['removed'] = [];
  for (const op of p.ops) {
    if (op.op === 'set' && op.coll === 'computer') computer = op.item;
    else if (op.op === 'upsert' && op.coll === 'cards') cards = upsert(cards, op.item);
    else if (op.op === 'upsert' && op.coll === 'tasks') tasks = upsert(tasks, op.item as Task);
    else if (op.op === 'remove') {
      if (op.coll === 'cards') cards = cards.filter((c) => c.id !== op.id);
      else tasks = tasks.filter((t) => t.id !== op.id);
      removed.push({ coll: op.coll, id: op.id, reason: op.reason });
    }
  }
  return { ledger: { epoch: l.epoch, version: p.version, computer, cards, tasks, projects: l.projects, ...(l.more ? { more: l.more } : {}) }, needSync: false, removed };
}

function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i < 0) return [...list, item];
  const next = list.slice();
  next[i] = item;
  return next;
}

/** One of several questions asked at once (`questions`): answered together, see partsChoice. */
export type QuestionPart = { question: string; header?: string; options: { id: string; label: string; description?: string }[]; multi?: boolean };

/** Whether a card can be answered on the phone (multi-select, free-typed questions, and unrecognized kinds must go back to the computer; ones asking several questions are answered together in the task detail). */
export function answerableOnPhone(c: Card): boolean {
  if (c.kind === 'question' && ((c as any).questions?.length ?? 0) > 1) return true;
  if (c.kind === 'question') return !(c as any).multi && !(c as any).free_text;
  return c.kind === 'permission' || c.kind === 'plan' || c.kind === 'merge' || c.kind === 'release';
}

/** Pictures pasted on the computer (images): only an id and a name, the preview is requested with task.image.request. */
export type DetailImage = { id: string; name?: string };

/** The requested preview: ok carries a data: address that can go straight to <Image>; missing means that computer did not keep it. */
export type TaskImage = { ok: true; uri: string } | { ok: false };

export type DetailMessage =
  | {
      who: 'you' | 'claude';
      via?: 'phone' | 'pc';
      text: string;
      at: string;
      input?: 'voice';
      images?: DetailImage[];
      /** said by Claude midway through a round */ mid?: boolean;
      /** sent from the phone: the time the phone sent it; at is the time the window accepted it. Ordered in the conversation by sent_at ?? at */
      sent_at?: string;
      /** a file sent from the phone: text is the English line handed to Claude and is not shown in the UI; if it is a picture it is also in images */
      file?: { name: string; mime: string; size?: number };
    }
  | {
      who: 'note';
      kind: string;
      outcome?: string;
      model_label?: string;
      effort?: string;
      prev_label?: string;
      prev_effort?: string;
      reason?: string;
      /** kind: 'turn': how long this round took (ms) */ ms?: number;
      at: string;
      /** kind: 'settled': the question settled elsewhere and closed automatically; kind: 'drawing': the picture's short name (not shown to people) */ text?: string;
      /**
       * kind: 'drawing': a picture Claude drew for people to see, a piece of SVG or HTML, sent as-is by the computer, at most 16 KB.
       * Present only when outcome is ok; absent for too_big (too large, not sent) and missing (that window's plugin is old and sent no content). For how it is drawn see screens/task/Drawing.tsx.
       */
      code?: string;
      via?: undefined;
      input?: undefined;
      mid?: undefined;
      sent_at?: undefined;
      file?: undefined;
    };

/** A step that is not a command (steps): reading a file, searching, changing a file, dispatching a helper, searching the web. */
export type DetailStep = { kind: 'read' | 'search' | 'edit' | 'agent' | 'web' | string; file?: string; what?: string; at: string; done_at?: string; error?: boolean };

/** Task detail, fetched on demand, not in the ledger. */
export type TaskDetail = {
  task_id: string;
  started_at?: string | null;
  running?: { command: string; since: string }[];
  turn_done_at?: string | null;
  stopped_at?: string | null;
  changes?: { committed: boolean; files: { path: string; add: number; del: number; new?: boolean }[] } | null;
  commands?: { command: string; at: string; error?: boolean }[];
  /** the steps that are not commands, oldest first */
  steps?: DetailStep[];
  /** what time the current (or previous) round started: what is said after it waits for this round to finish */
  turn_started_at?: string | null;
  /** input: 'voice': text transcribed from speech (present only when the computer provides it; when absent the phone matches against its own stored recording). */
  /** who: 'note': a small line of text in the conversation (kind: 'model' is the model-switch line); an unrecognized who or kind is not shown. */
  messages?: DetailMessage[];
  earlier?: number;
  /**
   * The conversation is read live from Claude's own records on the computer (for tasks whose conversation CouchShip never recorded, mainly ones from before install):
   * read: it was read (the lines, commands and steps in this copy, or the earlier part CouchShip recorded, were read live: just displayed, the phone does not store them), reading: being read,
   * none: no longer in Claude's records (only kept for 30 days), failed: not read this time, unsupported: this computer cannot read it (no helper, an Intel Mac). Omitted for other tasks.
   */
  past?: 'read' | 'reading' | 'none' | 'failed' | 'unsupported' | string;
  /** this copy's sequence number: present only when the phone sent append while asking for detail; the next task.detail.append follows it */
  seq?: number;
  /**
   * What it is doing right now within a request ("the answer appears as it is written", `live`):
   * thinking: sent, no text yet (the thinking content is not available); writing: being written, text is what has been written so far (at most 4000 characters, and a complete sentence written in one step still goes into messages as before);
   * tool: writing a tool call, tool is the tool name, what is the file name or command. Present only while the task is busy and a request is not yet finished; absent from old computers.
   */
  live?: LiveNow;
};

/** TaskDetail.live */
export type LiveNow = { phase: 'thinking' | 'writing' | 'tool' | string; since: string; tool?: string; what?: string; text?: string };

/** A change to one list in task.detail.append: first remove the first drop items, then keep only the first keep, then append add. */
type ListDelta<T> = { drop: number; keep: number; add: T[] };
const DETAIL_LISTS = ['messages', 'steps', 'commands'] as const;

/**
 * Splice a task.detail.append onto the detail in hand.
 * If it cannot be joined (none in hand, no sequence number, base is not the sequence number in hand) it returns null and the caller asks for the whole thing again. The original is not modified.
 */
export function applyDetailAppend(d: TaskDetail | undefined, a: any): TaskDetail | null {
  if (!d || typeof d.seq !== 'number' || a?.base !== d.seq || typeof a.seq !== 'number') return null;
  const out: any = { ...d };
  for (const [k, v] of Object.entries(a)) {
    if (['type', 'schema', 'device_id', 'created_at', 'task_id', 'base'].includes(k)) continue;
    if ((DETAIL_LISTS as readonly string[]).includes(k) && v && typeof v === 'object' && !Array.isArray(v)) {
      const x = v as ListDelta<unknown>;
      const old: unknown[] = Array.isArray(out[k]) ? out[k] : [];
      const drop = Number(x.drop) || 0;
      const keep = Number(x.keep) || 0;
      out[k] = [...old.slice(drop, drop + keep), ...(Array.isArray(x.add) ? x.add : [])];
    } else if (v === null) delete out[k];
    else if (k === 'live' && v && typeof v === 'object' && typeof (v as { text_add?: unknown }).text_add === 'string') {
      // While text is being written only the newly added characters are sent (it used to resend everything written so far each time, hogging a slow line): appended after what is in hand
      const { text_add, ...rest } = v as { text_add: string } & Record<string, unknown>;
      out.live = { ...rest, text: `${typeof d.live?.text === 'string' ? d.live.text : ''}${text_add}` };
    } else out[k] = v;
  }
  return out as TaskDetail;
}

/** The changes page (task.diff). */
export type TaskDiff = { task_id: string; error?: string; more?: number /* beyond the 200 listed, only the count is reported */; files: { path: string; new?: boolean; add: number; del: number; hidden?: boolean; hunks?: { lines: DiffLine[] }[] }[] };

/** Action log (log). */
/** input: 'voice': this entry is text transcribed from speech. */
export type LogItem = { at: string; kind: string; device: string; task_id?: string; task_name?: string; text?: string; /** which request was answered, one line (only from newer computers) */ about?: string; /** the clone's entries (kind: clone): which conversation, a hash only (people/clone.ts whoIs) */ who?: string; delivered?: boolean; input?: 'voice' };

/** Automatic decisions (auto.state). */
export type AutoItem = { id: string; at: string; verdict: 'allow' | 'deny'; task_id?: string; task_name?: string; project?: string; rule_id?: string; rule_label?: string; command: string; locked?: boolean };
/** Rules the user added themselves (the computer includes them in auto.state); `project_id` is the computer's own id (a worktree counts as its main repository). */
export type AutoRule = { id: string; project_id: string; kind: 'allow' | 'deny'; pattern: string; added_at?: string };
export type AutoState = { enabled: boolean; today: { allowed: number; denied: number }; items: AutoItem[]; rules?: AutoRule[]; /** "commands that only read, never change, need no asking": an old computer that does not send it is treated as on */ read_only?: boolean };

/** "What you did {that day}" (daily.recap). */
export type DailyRecap = {
  /** the last day worked; old computers always carry it, new computers may omit it when there is no such day (only the last 7 days, since install) */
  day?: string;
  gap_days?: string[];
  /** the old row of numbers (old computers have only this, new computers still carry it) */
  stats?: { projects: number; windows: number; commits: number; releases?: number | null; merges?: number | null };
  items?: { name: string; project?: string; done: boolean; files?: number; task_ref?: { branch?: string; window?: string; task_id?: string } }[];
  /** three spans of four sets of numbers plus details; omitted by old computers */
  periods?: { day?: RecapPeriod; week?: RecapPeriod; all?: RecapPeriod };
};

/** The numbers for a span of time: all integers, missing ones count as 0; usd is omitted when the model is not in the price list. */
export type RecapStats = {
  done: number;
  merges: number;
  releases: number;
  files: number;
  lines_added: number;
  lines_removed: number;
  commands: number;
  claude_min: number;
  auto: number;
  phone: number;
  tokens: number;
  usd?: number;
};
type RecapRef = { task_ref?: string; name: string; project: string };
/** Details: at most 100 of each kind, newest first, the overflow count in more. */
export type RecapList = {
  done?: (RecapRef & { at?: string })[];
  merges?: (RecapRef & { at?: string })[];
  releases?: (RecapRef & { at?: string })[];
  files?: (RecapRef & { files: number; added: number; removed: number })[];
  commands?: (RecapRef & { n: number })[];
  claude?: (RecapRef & { min: number })[];
  auto?: (RecapRef & { at?: string; text?: string })[];
  phone?: (RecapRef & { at?: string; text?: string })[];
  usage?: (RecapRef & { tokens: number; usd?: number })[];
  more?: Record<string, number>;
};
export type RecapPeriod = {
  from: string;
  to: string;
  stats: RecapStats;
  lists?: RecapList;
  /** details are kept only back to this day, earlier ones have numbers only (the since-install span) */
  detail_from?: string;
  /** the day the new version first ran: carried when this span starts earlier than it, and new numbers such as the command count only start counting from this day */
  counting_since?: string;
};

/** Daily suggestions. */
export type Suggestion = {
  item_id: string;
  stable_key: string;
  rank: number;
  title: string;
  /** why it should be done today, in one plain sentence. Under the card title and in the detail's "why this is suggested" */
  why?: string;
  /** what to do and how far to take it: the detail's "what to do" */
  detail?: string;
  /** what Claude saw in the records: only in the detail's "details", folded by default */
  basis: { text: string; verified: boolean }[];
  action_kind: 'can_run' | 'look_only' | 'cannot_help';
  project_key?: string;
  task_ref?: { branch?: string; window?: string; task_id?: string };
  cost_note?: string;
  requires_human: boolean;
};
export type Revisit = { item_id: string; stable_key: string; due_day: string; title: string; note?: string; source_quote?: string | null; project_key?: string };
export type DailyBatch = {
  batch_id: string;
  revision: number;
  day: string;
  status: 'ok' | 'none' | 'skipped';
  valid_until: string;
  /** the time it is delivered to the phone and the reminder pops up (optional): only at that time does it count as "today's"; an old batch without it is shown as soon as received (sync/daily.ts) */
  show_at?: string;
  /** read_from, read_to: which days of records were read (optional); the source line says "read yesterday" or "read Thursday to Sunday" */
  source: { generated_at: string; windows_read: number; windows_empty: number; verified?: string; read_from?: string; read_to?: string; feedback_count?: number };
  suggestions: Suggestion[];
  revisit: Revisit[];
  skipped_notes?: string[];
  notice?: string | null;
  installed_days?: number;
  desktop_app?: boolean;
  /** "Do later": suggestions the computer kept that you put into do-later and have not handled, carried as-is with their fields at that time plus later_since; carried only if present */
  later?: LaterItem[];
  /** "Your habits": summarized from your picks by the task that makes suggestions */
  habits?: string[];
};
/** One entry in "Do later": the suggestion at that time (or "time to look back"); the latter when revisit is true. */
export type LaterItem = {
  stable_key: string;
  title: string;
  why?: string;
  note?: string;
  project_key?: string;
  action_kind?: 'can_run' | 'look_only' | 'cannot_help';
  revisit?: boolean;
  later_since?: string;
};

/** What the task is shown as: the title Claude gave the window, identical character for character to Claude's sidebar. */
/** A window parked on its own dialog waiting for you (`in_window`). */
export type InWindow = {
  waits_for: 'permission' | 'input' | string;
  place: 'background' | 'claude_app' | 'app' | 'terminal' | string;
  app?: string | null; // the app that has it open when place is app (Terminal, iTerm2, Visual Studio Code...)
  window_name?: string | null; // its name on Claude's side, to find it there
  short_id?: string | null; // short id of a background window (claude attach {short id})
  since: string; // since when it has been waiting (the last time it did anything)
  asked?: string | null; // what it wants to do: the title of the card here before this question was sent back to the window
  command?: string | null; // that card's command
  why: 'returned' | 'not_here' | string;
  can_open: boolean;
  can_stop: boolean;
  later?: boolean; // "Ignore for now" was tapped: the task row is still written, not counted
  ignored?: boolean; // ignored from "Later": listed in no list, the window keeps waiting
  explain?: { impact: string; steps?: { k: string; x?: string }[]; more?: number } | null; // plain-language description of that command (what happens when tapped)
  said?: { kind: 'merge' | 'release' | 'answer' | string; at: string } | null; // what CouchShip said for you before waiting on you (on a merge card, "Merge into main" was tapped...)
  brought_back?: boolean; // the original window closed, and CouchShip brought it back up in the background
  can_allow?: boolean; // can "allow here": stop it, call it back, and let the same command through once
  // The following three are so it can also be answered on the phone; old computers carry none:
  card?: Card; // the card from before this question was sent back to the window, whole and as-is
  can_answer?: boolean; // card can be answered from here (task.window action: answer)
  no_answer?: 'not_here' | 'no_plugin' | string; // why it cannot be answered: this question did not go through CouchShip; CouchShip is not in that window now
};

export function taskTitle(t: Pick<Task, 'name' | 'asked'>, _tr?: (key: string, opts?: Record<string, unknown>) => string): string {
  return t.name;
}

/** The first thing you said to it (quoted), placed on the line under the title; windows opened before install have none. */
export function askedLine(t: Pick<Task, 'asked'>, tr: (key: string, opts?: Record<string, unknown>) => string): string | undefined {
  return t.asked ? tr('tasks.asked', { text: t.asked }) : undefined;
}

/** The answer to each question when several are asked at once: which items were chosen, or text the user wrote (the text is used when writing is true). */
export type PartAnswer = { picks: string[]; words: string; writing: boolean };

/** The answer to one question, in the form the computer recognizes (option id, multiple choices joined by commas, written text as `text:...`); undefined while not yet answered. */
export function partChoice(q: QuestionPart, a: PartAnswer | undefined): string | undefined {
  if (!a) return undefined;
  if (a.writing) {
    const w = a.words.trim();
    return w ? `text:${w}` : undefined;
  }
  const ids = q.options.map((o) => o.id).filter((id) => a.picks.includes(id));
  if (!ids.length) return undefined;
  return q.multi ? ids.join(',') : ids[0];
}

/** Answering several questions together: `parts:` plus a JSON list with one answer per question; returns undefined if any is unanswered. */
export function partsChoice(qs: QuestionPart[], answers: (PartAnswer | undefined)[]): string | undefined {
  const a = qs.map((q, i) => partChoice(q, answers[i]));
  if (a.some((x) => x === undefined)) return undefined;
  return `parts:${JSON.stringify(a)}`;
}
