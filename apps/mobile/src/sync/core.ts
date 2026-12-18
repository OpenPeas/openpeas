// The sync core on the phone side: decrypt, deduplicate, confirm, resend, ledger, PC online state.
// It touches neither the network nor the UI: raw messages come in through receive(), messages to send go out through the publish callback, and time is supplied by the caller. It can be tested directly in Node.
import { fullImageState, fullMissing, receiveFull, type FullBlob } from './fullImageState.ts';
import { parseUsage, usageKey, type UsageRange, type UsageSaved } from './usage.ts';
import { keepBatch, localDay, pickBatches } from './daily.ts';
import { Inbox, retryDelayMs } from '../relay/envelope.ts';
import { b64decode, openMessage, parseEnvelope, sealMessage, uuid4, type Envelope, type Me, type Peer } from './wire.ts';
import { utf8 } from '../relay/mqttCodec.ts';
import { addPage, keepCut, oldestToAsk, talksToSave, withOlder, type Older } from './conversation.ts';
import { ANSWER_OVER, EMPTY, applyDetailAppend, applyMore, applyPatch, applySnapshot, dropCards, endWait, keepWaiting, unjudged, type AutoState, type DailyBatch, type DailyRecap, type Ledger, type LogItem, type More, type RemoveReason, type TaskDetail, type TaskDiff, type TaskImage, type Waiting } from './ledger.ts';

/** Images and files sent together with a sentence (the files of task.say) */

/** The PC's "think again": thinking_since while it is thinking; how the last one ended (added carries how many, failed carries why). */

/** One background job, in full: the sentence Claude wrote itself, the original words of what it was sent to do, how far it got, the result handed back. Left out when the PC cannot get it. */
export type BackgroundDetail = {
  kind: string;
  what: string | null;
  since: string | null;
  running: boolean;
  brief: string | null;
  counts: Record<string, number>;
  now: { kind: string; what: string | null; at: string } | null;
  report: string | null;
  status: string | null;
  doneAt: string | null;
  gone: boolean;
  /** Background command: the command that is running */
  command: string | null;
  /** Background command: the last few lines of output (read by the PC, at most 20 lines); null while there is no output yet */
  output: string[] | null;
};

export function readBackgroundDetail(m: Record<string, unknown>): BackgroundDetail {
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  const counts: Record<string, number> = {};
  if (m.counts && typeof m.counts === 'object') for (const [k, v] of Object.entries(m.counts as Record<string, unknown>)) if (Number(v) > 0) counts[k] = Number(v);
  const now = m.now && typeof m.now === 'object' ? (m.now as Record<string, unknown>) : null;
  return {
    kind: str(m.kind) ?? 'task',
    what: str(m.what),
    since: str(m.since),
    running: m.running === true,
    brief: str(m.brief),
    counts,
    now: now && typeof now.kind === 'string' ? { kind: now.kind, what: str(now.what), at: str(now.at) ?? '' } : null,
    report: str(m.report),
    status: str(m.status),
    doneAt: str(m.done_at),
    gone: m.gone === true,
    command: str(m.command),
    output: Array.isArray(m.output) ? m.output.filter((x): x is string => typeof x === 'string') : null,
  };
}
export type AgainSeen = { thinking_since: string | null; last: { outcome: 'added' | 'nothing_new' | 'failed'; added: number; reason?: string | null; at: string } | null };

export function readAgain(v: unknown): AgainSeen | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const since = typeof o.thinking_since === 'string' ? o.thinking_since : null;
  const l = o.last as Record<string, unknown> | null | undefined;
  const okOutcome = l && (l.outcome === 'added' || l.outcome === 'nothing_new' || l.outcome === 'failed') && typeof l.at === 'string';
  return {
    thinking_since: since,
    last: okOutcome ? { outcome: l.outcome as 'added', added: Number(l.added) || 0, reason: typeof l.reason === 'string' ? l.reason : null, at: l.at as string } : null,
  };
}
export type SayFile = { file_id: string; name: string; mime: string; size: number };

export const PC_OFFLINE_AFTER_MS = 30_000;
/** After connecting, the PC confirmed receipt of "ask for the ledger" and has sent no ledger for this long: what we hold is the latest (when the PC and phone are equally new it only replies with a confirmation and sends nothing more) */
export const SYNC_SETTLE_MS = 1500;
/** How long before asking the PC again for the rest when the ledger is not complete. */
export const MORE_RETRY_MS = 30_000;
/**
 * The burst of catch-up after connecting (catching): the UI stays on the copy from before the catch-up and swaps once when done, instead of changing item by item.
 * Someone working at the computer all day opens the phone app and the home page replays the day in order, the screen moving the whole time (the catch-up came in a dozen or so pieces, swapped on each, each with animation).
 * It holds at most this long: if the network is slow and catch-up cannot finish, show what we have, and swap later arrivals as usual (only without animation).
 */
export const HOLD_MAX_MS = 2000;
/** An old PC does not say which version it catches up to (no to_version): after the PC confirms receipt of "ask for the ledger", if no ledger comes for this long, treat the catch-up as done */
export const CATCH_QUIET_MS = 500;
/** The longest the catch-up burst counts as: after that it is treated as an ordinary change (with animation as usual, and removed cards keep their grey bar as usual) */
export const CATCH_MAX_MS = 15_000;
/**
 * Split messages: at most this many parts per message (about 30 KB each, enough for 12 MB), and at most this many groups not yet fully received are tracked at once.
 * Raised from 8 to 32 groups: on a slow link the PC cuts every large message into 6 KB pieces (list pages, conversations, and images are each a group, and old groups pushed out by new ones still take a slot),
 * and when 8 was not enough the earliest group was squeezed out and never completed.
 */
const MAX_PARTS = 400;
const MAX_PART_GROUPS = 32;
/**
 * How long after sending each kind of message becomes void.
 * Answers: not by time. While the card is still open, the window has stayed on this question and the question has not changed, so a late answer is still what the user wants;
 * once the card is gone (answered on the PC, window closed), the PC does not execute it anyway and replies "handled" as before. The envelope must carry an expiry, so it is 7 days (the relay keeps things at most 7 days too).
 * It used to be 5 minutes: answering a card on 4G, with "will be delivered when the PC comes online" showing, the phone only reconnected 7 minutes later, the answer had already expired, and the window waited for nothing.
 * Replies, stops, and running a command stay at 5 minutes: the window moves on in the meantime, and a "stop" arriving much later would stop in the wrong place.
 */
export const TTL = { answer: 7 * 24 * 3600_000, say: 5 * 60_000, newTask: 10 * 60_000, control: 60_000, dailyStart: 2 * 3600_000, dailyOther: 24 * 3600_000 };

export type TaskRef = { branch?: string; window?: string; task_id?: string };
/** rule: the matching "always ask you" rule when auto.rule.add replies hits_baseline */
/** model, model_label, effort: the values after the change when task.model.result replies applied */
export type Outcome = {
  type: string;
  outcome: string;
  message?: string;
  task_id?: string;
  task_ref?: TaskRef;
  rule?: string;
  model?: string;
  model_label?: string;
  effort?: string;
  /** task.new.result: file_ids sent along with it that did not arrive or were not saved properly */
  files_missing?: string[];
  /** task.file.result: the location inside the project */
  path?: string;
};

/** Unconfirmed messages stored locally: only the ciphertext envelope and a few items used to match them back in the UI (which card, which choice), no plaintext content. */
export type PendingOut = { env: Envelope; kind: string; ref?: string; choice?: string; first: number };

export type SendStatus =
  | { kind: 'sending'; tries: number }
  | { kind: 'acked' } // the PC has written it into the ledger
  | { kind: 'done'; result: Outcome } // the PC replied with the final result
  | { kind: 'expired' };

/** The values after the change that task.model.result brings back (strings only). */
function pickModel(msg: any): Pick<Outcome, 'model' | 'model_label' | 'effort'> {
  const o: Pick<Outcome, 'model' | 'model_label' | 'effort'> = {};
  for (const k of ['model', 'model_label', 'effort'] as const) if (typeof msg[k] === 'string') o[k] = msg[k];
  return o;
}

/** Requests that only "ask for some data": not stored locally, asked for again after reopening the app. */
/** What this phone understands that is new, carried on every "ask for some data" request: parts = a message too large can be split by the PC into several parts (msg.part), and the phone joins them back. */
// waiting = before sending the whole ledger the PC may first say "which ones are waiting for you now and which are running" (ledger.waiting): an old phone that does not understand it would show "Please update CouchShip", so it has to be said first.
export const CAPS = ['parts', 'waiting'];
const READ_ONLY = new Set(['ledger.sync.request', 'ledger.more.request', 'task.detail.request', 'task.detail.before', 'task.background.detail', 'task.diff.request', 'task.image.request', 'log.request', 'auto.request', 'usage.request']);

type Pending = { env: Envelope; first: number; last: number; tries: number; kind: string; ref?: string; choice?: string };

export type CoreOptions = {
  me: Me;
  myAgreePub: Uint8Array;
  pc: Peer;
  topicToPc: string; // pp/v1/d/{pc}/from/{me}/ctl
  publish: (topic: string, payload: string) => boolean;
  now: () => number;
  log?: (event: string, detail?: unknown) => void;
  /** A daily suggestion was received (including the one the relay pushes again on reconnect): the morning reminder is scheduled from it */
  onDailyBatch?: (b: DailyBatch) => void;
  /** "Think again" finished and added n: pop a notification when not on the daily page */
  onAgainAdded?: (n: number) => void;
  /** Something no longer needs you ("which are still waiting for you" arrived, only found out on tap that it was not waiting): everything the core holds was changed, and the copy shown elsewhere (the first-screen copy in store.ts) is changed the same way. Returns true if something really changed */
  onWaitOver?: (f: (l: Ledger) => Ledger) => boolean;
  /** people.keys.request / people.keys.share from the PC (peopleKeys.ts): handed to the phone's contact send and receive core; not treated as an "unknown type" */
  onPeopleKeys?: (msg: Record<string, unknown>) => void;
};

/** The PC recorded the answer but never said whether the window took it: after this long, reopening the page no longer counts it as answered, and it can be answered again */
export const ANSWERING_MAX_MS = 2 * 60_000;

/** How long until a "ask for usage" request becomes void */
const TTL_USAGE = 60_000;

export class SyncCore {
  private o: CoreOptions;
  private inbox = new Inbox();
  private pending = new Map<string, Pending>();
  private status = new Map<string, SendStatus>();
  private lastFromPc = 0;
  /**
   * The time of the content in hand (see sync/stale.ts for the rules). null: already updated since this connection.
   * Just opened (the content is the locally stored one), and on every reconnect it first rests on the time of the last time we heard from the PC, and only counts as updated once the PC has filled in what is missing; 0 means unknown.
   */
  private frozenAt: number | null = 0;
  /** The time at which the PC confirmed receipt of the "ask for the ledger" sent on this connection (0: not yet confirmed) */
  private syncing: { id: string | null; ackAt: number } | null = null;
  private listeners = new Set<() => void>();
  ledger: Ledger = EMPTY;

  /**
   * The catch-up burst after connecting: since is when it began, lastAt the last time a ledger message arrived, to the version the PC says it catches up to (an old PC does not say),
   * full whether a full ledger was received during this burst, frozen the copy the UI stays on first (swapped when done or at HOLD_MAX_MS; no hold when there was nothing to begin with).
   */
  private catching: { since: number; lastAt: number; to: number | null; full: boolean; frozen: Ledger | null } | null = null;
  /**
   * How many times the ledger the UI looks at was swapped because of catch-up (once when done, and later arrivals after the cap). The UI uses it to recognize "this change came from catch-up": no animation, removed cards do not leave the "answered on the PC first" grey bar
   * (you finished those on the PC long ago), and no automatic scroll to the newly arrived item.
   */
  calmRev = 0;

  /** The ledger the UI looks at: during the catch-up burst it stays on the copy from before; while the full ledger is still being filled in by pages, items from the previous copy not yet re-sent stay shown (except ones removed by an increment); once complete it is the ledger itself. */
  get shownLedger(): Ledger {
    if (this.catching?.frozen) return this.catching.frozen;
    const c = this.carry;
    if (!c || !this.ledger.more || this.ledger.version < 0) return this.ledger;
    if (this.carryView?.from === this.ledger) return this.carryView.view;
    const haveC = new Set(this.ledger.cards.map((x) => x.id));
    const haveT = new Set(this.ledger.tasks.map((x) => x.id));
    const cards = c.cards.filter((x) => !haveC.has(x.id) && !this.gone.cards.has(x.id));
    const tasks = c.tasks.filter((x) => !haveT.has(x.id) && !this.gone.tasks.has(x.id)).map(unjudged);
    const view = cards.length || tasks.length ? { ...this.ledger, cards: [...this.ledger.cards, ...cards], tasks: [...this.ledger.tasks, ...tasks] } : this.ledger;
    this.carryView = { from: this.ledger, view };
    return view;
  }
  /** Cards removed by an increment and why ("already handled on the PC" etc.); the UI clears them itself after reading. */
  removedCards = new Map<string, RemoveReason | undefined>();
  /** Cards and tasks removed by an increment after this full ledger (recorded only while the ledger is incomplete, used by applyMore). */
  private gone = { cards: new Set<string>(), tasks: new Set<string>() };
  /**
   * When a new full ledger arrived and later pages have not come yet, the cards and tasks of the previous copy that have not been re-sent (kept only for the same generation): the UI keeps showing them,
   * and once complete the new one rules (after reconnecting the full ledger gives only the first page at first,
   * and a task being viewed that is on the second page turned the whole page into "window not open" for those seconds).
   */
  private carry: { version: number; cards: Ledger['cards']; tasks: Ledger['tasks'] } | null = null; // version: which version the stand-in is from
  private carryView: { from: Ledger; view: Ledger } | null = null;
  private moreAskedAt = 0;
  /** Taps on a card in "waiting for you in the window": which message -> which one was tapped, and since when it has been waiting */
  private tapped = new Map<string, { task: string; since: string | undefined }>();
  /**
   * Cards the PC replied are done: ledgers arriving later (a full ledger on its way before the answer, pages, increments) may still contain them, and they are not shown again.
   * Case: "the window asks you" with "merge to main, release now" tapped, the PC did it on the spot and replied, but the increment removing the card was queued behind a pile of pages and did not arrive for minutes;
   * leaving and re-entering showed the card as untapped again, and it stayed after three taps.
   */
  private over = new Set<string>();
  /**
   * The PC's latest "which ones are waiting for you now and which are running". Content older than it (pages already on the way before the connection changed, a late full ledger, the copy just read from local storage)
   * is first applied through it before use. A stale page arrived after the card was handled and put the card back into a ledger that was already the new version; the PC only fills in "what changed since this version",
   * and never mentioned this card again, so it stayed on the home page.
   */
  private still: Waiting | null = null;
  private tidy(l: Ledger): Ledger {
    return dropCards(this.still ? keepWaiting(l, this.still) : l, this.over);
  }
  /** Cards answered where the PC has not yet said whether it worked: which message, which choice. While the PC has recorded it (no longer in pending) and the window has not accepted it, reopening this page still recognizes it as answered */
  private answering = new Map<string, { msgId: string; choice: string; at: number }>();
  /** Split messages not yet fully received: part_of -> how many parts in total and the parts received. */
  private parts = new Map<string, { n: number; got: Map<number, string> }>();
  stats = { decryptFailed: 0, expired: 0, duplicate: 0, resent: 0, unknownType: 0 };
  /** The PC sent a message type this version of the phone does not recognize: the UI says "Please update CouchShip" */
  needsUpdate = false;
  /** Task detail (requested when the detail page is opened), the latest wins; afterwards the PC pushes only additions (task.detail.append), joined onto it. */
  details = new Map<string, TaskDetail>();
  /** Earlier conversation the phone keeps itself: what the PC truncated and what scrolling up fetched, only grows */
  older = new Map<string, Older>();
  /** The copy drawn on the page: the kept lines joined in front of the PC's copy (an unchanged copy is the same object) */
  views = new Map<string, TaskDetail>();
  /** Conversations saved before the last time the app quit (local encrypted cache): shown before the PC's copy arrives, merged in when it does */
  saved = new Map<string, TaskDetail>();
  /** How many times the conversation changed: saved to disk again only when it changed */
  talksRev = 0;
  /** "Before which moment" already asked when scrolling up: the same moment is not asked twice */
  askedBefore = new Map<string, string>();
  /** Tasks for which a whole copy was requested again after a join failure and has not been answered yet, and when it was requested: while waiting, further join failures do not ask again. */
  private detailAsking = new Map<string, number>();
  /** Daily suggestions: at most two, the one showing and the one not yet due (sync/daily.ts; on the same day the larger revision wins). */
  dailyBatches: DailyBatch[] = [];
  /** The one to show now (the latest among those whose show_at has arrived or whose day has arrived) */
  get daily(): DailyBatch | null {
    const now = this.o.now();
    return pickBatches(this.dailyBatches, now, localDay(now)).shown;
  }
  /** The one received but not yet due */
  get dailyWaiting(): DailyBatch | null {
    const now = this.o.now();
    return pickBatches(this.dailyBatches, now, localDay(now)).waiting;
  }
  /** The lists of daily-suggestion "never again", "ignore today", and "time to revisit" (the PC decides; the phone only caches them) */
  dailySync: { as_of_revision: number; never: unknown[]; ignored_today: unknown[]; revisit: unknown[]; later?: unknown[]; done?: unknown[]; habits?: unknown[]; again?: AgainSeen; /** whether daily suggestions are on (a PC setting; old PCs do not send it) */ on?: boolean } | null = null;
  private dailySyncParts: { id: string; parts: number; got: Map<number, any> } | null = null;
  /** "What you did that day", the changes page, the action log, auto decisions: pushed by the PC, the latest wins. */
  recap: DailyRecap | null = null;
  diffs = new Map<string, TaskDiff>();
  /** Detail of one background job: "task id|that job's id" -> the latest copy the PC replied with */
  bgDetails = new Map<string, BackgroundDetail>();
  /** Previews of images pasted in the conversation (by image id): once requested they are kept and not requested again. */
  images = new Map<string, TaskImage>();
  log: LogItem[] | null = null;
  auto: AutoState | null = null;
  /** Usage: last 7 days, last 30 days, one item, each storing the PC's latest reply and when it was received; stored locally, shown first on the next open */
  usage = new Map<string, UsageSaved>();
  private usageRev = 0;

  /** Whether the two locally stored parts changed (store.ts compares with what was last stored): the big one is ledger, usage, daily suggestions; the small one is undelivered answers. */
  cacheMark(): { big: unknown[]; small: string } {
    const out = [...this.pending].filter(([, p]) => !READ_ONLY.has(p.kind)).map(([id]) => id);
    return { big: [this.ledger, this.dailyBatches, this.usageRev, this.talksRev], small: `${out.join(',')}|${Math.floor(this.lastFromPc / 300_000)}` };
  }

  constructor(o: CoreOptions) {
    this.o = o;
  }

  subscribe(l: () => void): () => void {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  }

  private emit() {
    this.listeners.forEach((l) => l());
  }

  /**
   * While the content in hand has not been updated, the time this content is from; undefined when it is the latest.
   * After updating, if the PC is silent for half a minute (offline, or the phone was paused in the background for a while and just came back) it is also not the latest, and rests on the last time we heard from it; when it speaks again it counts as the latest again.
   */
  contentAsOf(): number | undefined {
    if (this.frozenAt !== null) return this.frozenAt;
    return this.pcOnline() ? undefined : this.lastFromPc;
  }
  /** The PC filled in what was missing (full: a full ledger; otherwise an increment, which has to wait until it has confirmed receipt of this "ask for the ledger", so that an old increment already on the way before connecting is not taken as catch-up being done) */
  private caughtUp(full: boolean) {
    if (!this.syncing || !(full || this.syncing.ackAt)) return;
    this.frozenAt = null;
    this.syncing = null;
  }

  /** Everything missing after this connection was filled in and the ledger is complete (one background fetch, and at this point it can disconnect). */
  upToDate(): boolean {
    return this.frozenAt === null && this.pcOnline() && !this.catching && !this.ledger.more;
  }

  /** There are user-sent messages the PC has not confirmed (answers, replies, new tasks). */
  hasUnsent(): boolean {
    for (const p of this.pending.values()) if (!READ_ONLY.has(p.kind) && p.kind !== 'daily.sync.request') return true;
    return false;
  }

  /** The time of the last message received from this PC (0 means none received yet). */
  lastSeenPc(): number {
    return this.lastFromPc;
  }

  /** The user taps the same answer again: resend the same one at once (the same msg_id, and the PC executes only once). */
  resendNow(msgId: string): boolean {
    const p = this.pending.get(msgId);
    if (!p) return false;
    p.last = this.o.now();
    this.status.set(msgId, { kind: 'sending', tries: p.tries });
    this.o.publish(this.o.topicToPc, JSON.stringify(p.env));
    this.emit();
    return true;
  }

  /** Stop resending (the user changed to another answer). One already delivered cannot be taken back. */
  cancel(msgId: string) {
    this.pending.delete(msgId);
    for (const [card, a] of this.answering) if (a.msgId === msgId) this.answering.delete(card);
  }

  /** Whether this card has an answer still on its way (after reopening the app the card keeps showing "sending / will be delivered when the PC comes online"). */
  pendingFor(kind: string, ref: string): { msgId: string; choice?: string } | null {
    for (const [id, p] of this.pending) if (p.kind === kind && p.ref === ref) return { msgId: id, choice: p.choice };
    const a = kind === 'card.answer' ? this.answering.get(ref) : undefined;
    if (a && this.status.get(a.msgId)?.kind === 'acked' && this.o.now() - a.at < ANSWERING_MAX_MS) return { msgId: a.msgId, choice: a.choice };
    return null;
  }

  /** For local storage (cache.ts, written to disk only after encryption): the ledger, the time of the last message from the PC, unconfirmed messages (ciphertext envelopes only). */
  exportState(): { ledger: Ledger | null; lastSeen: number; pending: PendingOut[]; usage: Record<string, UsageSaved>; daily: DailyBatch[]; talks: Record<string, TaskDetail> } {
    const pending = [...this.pending.values()]
      // people.keys.share carries the account key: it waits for confirmation in memory only and is not written to disk (the PC will ask again if it did not receive it)
      .filter((p) => !READ_ONLY.has(p.kind) && p.kind !== 'people.keys.share' && !p.kind.startsWith('nav.'))
      .map((p) => ({ env: p.env, kind: p.kind, ref: p.ref, choice: p.choice, first: p.first }));
    // Both daily suggestions are stored: the relay keeps only the latest, so if the app is reopened in the evening after tomorrow's arrives, today's can only come back from local storage
    // Conversations: on leaving and re-entering the app the stored copy is shown first; tasks no longer in the ledger are not stored
    const all = new Map(this.saved);
    for (const id of new Set([...this.details.keys(), ...this.views.keys()])) all.set(id, this.detailView(id)!);
    const known = new Set(this.ledger.tasks.map((t) => t.id));
    const talks = talksToSave(all, (id) => known.has(id), this.o.now());
    return { ledger: this.ledger.version >= 0 ? this.ledger : null, lastSeen: this.lastFromPc, pending, usage: Object.fromEntries(this.usage), daily: this.dailyBatches, talks };
  }

  /** On cold start, put back: the ledger shows first (marked with the last-online time), and unconfirmed messages keep being sent at once (the same msg_id, and the PC executes only once). */
  importState(s: { ledger: Ledger | null; lastSeen: number; pending: PendingOut[]; usage?: Record<string, UsageSaved>; daily?: DailyBatch[]; talks?: Record<string, TaskDetail> }) {
    const now = this.o.now();
    for (const [id, d] of Object.entries(s.talks ?? {})) if (d && Array.isArray(d.messages) && !this.details.has(id)) this.saved.set(id, d);
    // Reading the whole stored copy takes several seconds: meanwhile the PC may have said that some things no longer need you, or you may have answered already
    if (s.ledger && this.ledger.version < 0) this.ledger = this.tidy(s.ledger);
    for (const b of Array.isArray(s.daily) ? s.daily : []) if (b && typeof b.day === 'string' && typeof b.revision === 'number') this.dailyBatches = keepBatch(this.dailyBatches, b);
    for (const [k, v] of Object.entries(s.usage ?? {})) if (!this.usage.has(k) && v?.u && typeof v.at === 'number') this.usage.set(k, v);
    if (s.lastSeen && !this.lastFromPc) this.lastFromPc = s.lastSeen;
    // Locally stored content: it is from that time, not from now
    if (this.frozenAt !== null && s.lastSeen > this.frozenAt) this.frozenAt = s.lastSeen;
    for (const p of s.pending) {
      if (p.env.expires_at <= now || this.pending.has(p.env.msg_id)) continue;
      this.pending.set(p.env.msg_id, { env: p.env, first: p.first, last: 0, tries: 0, kind: p.kind, ref: p.ref, choice: p.choice });
      this.status.set(p.env.msg_id, { kind: 'sending', tries: 0 });
    }
    this.emit();
  }

  pcOnline(): boolean {
    return this.lastFromPc > 0 && this.o.now() - this.lastFromPc < PC_OFFLINE_AFTER_MS;
  }

  statusOf(msgId: string): SendStatus | undefined {
    return this.status.get(msgId);
  }

  /** Send a message that needs confirmation and return its msg_id. If not connected it is remembered first and sent after connecting (until it expires). */
  send(payload: Record<string, unknown>, ttlMs: number, msgId?: string): string {
    const now = this.o.now();
    const caps = READ_ONLY.has(String(payload.type)) ? { caps: CAPS } : {};
    const env = sealMessage(this.o.me, this.o.pc, { schema: 1, device_id: this.o.me.id, created_at: new Date(now).toISOString(), ...payload, ...caps }, { now, ttlMs, msgId });
    const ref = typeof payload.card_id === 'string' ? payload.card_id : typeof payload.task_id === 'string' ? payload.task_id : undefined;
    const choice = typeof payload.choice === 'string' ? payload.choice : undefined;
    this.pending.set(env.msg_id, { env, first: now, last: now, tries: 0, kind: String(payload.type), ref, choice });
    this.status.set(env.msg_id, { kind: 'sending', tries: 0 });
    this.o.publish(this.o.topicToPc, JSON.stringify(env));
    this.emit();
    return env.msg_id;
  }

  private sendNoAck(payload: Record<string, unknown>) {
    const now = this.o.now();
    const env = sealMessage(this.o.me, this.o.pc, { schema: 1, device_id: this.o.me.id, created_at: new Date(now).toISOString(), ...payload }, { now, ttlMs: TTL.control });
    this.o.publish(this.o.topicToPc, JSON.stringify(env));
  }

  answer(cardId: string, choice: string, reason?: string): string {
    const msgId = this.send({ type: 'card.answer', card_id: cardId, choice, ...(reason ? { reason } : {}) }, TTL.answer);
    this.answering.set(cardId, { msgId, choice, at: this.o.now() });
    return msgId;
  }

  /** The buttons on the card "waiting for you in the window". since: when the tapped card has been waiting; when the PC says it is no longer waiting, this card is dismissed. */
  windowAct(taskId: string, action: string, since: string | undefined): string {
    const id = this.request('task.window', { task_id: taskId, action });
    this.tapped.set(id, { task: taskId, since });
    return id;
  }

  /** Answer the question sent back to the window from here: choice and reason are the same as card.answer. */
  answerWindow(taskId: string, cardId: string, choice: string, reason?: string): string {
    return this.send({ type: 'task.window', task_id: taskId, action: 'answer', card_id: cardId, choice, ...(reason ? { reason } : {}) }, TTL.answer);
  }

  /** input: 'voice': this sentence is voice-transcribed text; the PC passes it to the window as is, and the action log marks it as voice. */
  /** files: images and files sent together; the PC waits for them all to arrive and composes them with this sentence into one delivery to the window */
  say(taskId: string, text: string, opts: { resume?: boolean; input?: 'voice'; files?: SayFile[] } = {}): string {
    return this.send({ type: 'task.say', task_id: taskId, text, ...(opts.resume ? { resume: true } : {}), ...(opts.input ? { input: opts.input } : {}), ...(opts.files?.length ? { files: opts.files } : {}) }, TTL.say);
  }
  /** "Run" tapped in a reply: the PC has that window run this one with its own command tool, and the result goes back as task.say.result for the reply */
  run(taskId: string, command: string): string {
    return this.send({ type: 'task.run', task_id: taskId, command }, TTL.say);
  }


  /** Instructions added later: results are matched back with req_msg_id. */
  request(type: string, payload: Record<string, unknown>, ttlMs: number = TTL.say): string {
    return this.send({ type, ...payload }, ttlMs);
  }

  private usageAsks = new Map<string, { id: string; at: number }>();
  /**
   * Ask for one usage copy. If the same copy was asked for within 1 minute and has not come, do not ask again: what was not received is resent from here, what was received but not delivered is resent by the PC,
   * and when the link is slow and drops and reconnects, asking again only takes up another copy.
   */
  requestUsage(range: UsageRange, taskId?: string): string {
    const key = usageKey(range, taskId);
    const now = this.o.now();
    const had = this.usageAsks.get(key);
    if (had && now - had.at < TTL_USAGE && (this.usage.get(key)?.at ?? 0) < had.at) return had.id;
    const id = this.request('usage.request', { schema: 2, range, ...(taskId ? { task_id: taskId } : {}) }, TTL_USAGE);
    this.usageAsks.set(key, { id, at: now });
    return id;
  }

  /** Actions on daily suggestions. The action_id is just this message's id, and the result is matched by it. */
  dailyAction(p: { batch_id: string; item_id: string; stable_key: string; action: string; start_text?: string; project_key?: string; task?: Record<string, unknown>; reason?: string; note?: string }): string {
    const id = uuid4();
    // Validity: "start" is sent only after the user confirmed the text, 2 hours; other actions 24 hours
    return this.send({ type: 'daily.action', action_id: id, ...p }, p.action === 'start' ? TTL.dailyStart : TTL.dailyOther, id);
  }

  /** "Think again", turning on daily suggestions from the phone: the result is matched back by action_id through daily.action.result. */
  dailyAgain(kind: 'daily.again' | 'daily.turn_on'): string {
    const id = uuid4();
    return this.send({ type: kind, action_id: id }, TTL.dailyOther, id);
  }

  /** Ask for a detail: says it understands increments, carrying the sequence number of the copy in hand; if the sequence number matches the PC replies only with what changed. */
  requestDetail(taskId: string): string {
    // The previous request for the same one has not had a PC reply yet: do not send a second (opening the detail page asks once from each of two places, the PC replies with a whole copy each time, and on a slow network that doubles the load for nothing)
    for (const [id, p] of this.pending) {
      if (p.kind === 'task.detail.request' && p.ref === taskId && this.status.get(id)?.kind === 'sending') return id;
    }
    const seq = this.details.get(taskId)?.seq;
    // live: true: this version understands "what is happening right now", so the PC sends it and sends it more often; old versions do not carry it and the PC stays as before
    return this.send({ type: 'task.detail.request', task_id: taskId, append: true, live: true, ...(typeof seq === 'number' ? { seq } : {}) }, TTL.control);
  }

  /** Put in a new detail: the lines truncated from the old copy are first taken into what the phone keeps, so the page only grows */
  private setDetail(taskId: string, next: TaskDetail): void {
    const prev = this.details.get(taskId) ?? this.saved.get(taskId);
    const older = keepCut(this.older.get(taskId), prev, next);
    if (older) this.older.set(taskId, older);
    this.saved.delete(taskId);
    this.details.set(taskId, next);
    this.views.set(taskId, withOlder(next, older));
    this.talksRev++;
  }

  /** The conversation copy drawn on the page */
  detailView(taskId: string): TaskDetail | undefined {
    return this.views.get(taskId) ?? this.details.get(taskId) ?? this.saved.get(taskId);
  }

  /** Scrolled up to the earliest line: ask the PC for an earlier page (replies task.detail.page); not asked when there is nothing before it or when that moment was already asked */
  detailBefore(taskId: string): string | null {
    const before = oldestToAsk(this.detailView(taskId));
    if (!before || this.askedBefore.get(taskId) === before) return null;
    this.askedBefore.set(taskId, before);
    return this.send({ type: 'task.detail.before', task_id: taskId, before }, TTL.control);
  }

  /** Ask for the detail of one background job, replies task.background.detail */
  backgroundDetail(taskId: string, bgId: string): string {
    return this.send({ type: 'task.background.detail', task_id: taskId, bg_id: bgId }, TTL.control);
  }
  /** Stop one background job that this task left in the background; the result comes back by req_msg_id */
  backgroundStop(taskId: string, bgId: string): string {
    return this.send({ type: 'task.background.stop', task_id: taskId, bg_id: bgId }, TTL.say);
  }
  /** sayMsgId: the "send now" under that sentence; it stops only while it is still queued in the window */
  stop(taskId: string, sayMsgId?: string | null): string {
    return this.send({ type: 'task.stop', task_id: taskId, ...(sayMsgId ? { say_msg_id: sayMsgId } : {}) }, TTL.say);
  }

  newTask(p: { project_id: string; new_folder?: { in: string; name: string }; text: string; tier: string; worktree: boolean; plan_first: boolean; input?: 'voice'; model?: string; effort?: string; mode?: string; agent?: string; chrome?: boolean }): string {
    return this.send({ type: 'task.new', ...p }, TTL.newTask);
  }

  /**
   * Create a task and send files with it: task.new lists the files to bring, and returns its msg_id;
   * then uploadFile uploads them one by one, and task.file carries { new_msg_id: this msg_id, file_id } in place of task_id.
   * The PC opens the window only when all have arrived (after 60 seconds it opens anyway, and files_missing in task.new.result lists the file_ids that did not arrive).
   * task.file.result for each file: saved (received, and handed to the window together with the first sentence); ones not received properly are failed as before, etc.
   */
  newTaskWithFiles(
    p: { project_id: string; new_folder?: { in: string; name: string }; text: string; tier: string; worktree: boolean; plan_first: boolean; input?: 'voice'; model?: string; effort?: string; mode?: string; agent?: string; chrome?: boolean },
    files: { file_id: string; name: string; mime: string; size: number }[],
  ): string {
    return this.send({ type: 'task.new', ...p, ...(files.length ? { files } : {}) }, TTL.newTask);
  }

  private connects = 0;

  /** reason: connected (just connected, with which connection number) or gap (a missing number), used by the PC for logging and troubleshooting. */
  requestSync(reason: 'connected' | 'gap' = 'gap'): string | null {
    // There is already an unconfirmed full-ledger request on the way: do not send another (a run of old increments should not cause a run of requests)
    for (const [id, p] of this.pending) {
      if (p.kind === 'ledger.sync.request' && this.status.get(id)?.kind === 'sending') return null;
    }
    // Carry which generation (epoch) and which version the copy in hand is: the PC fills in only what is missing — if equal it sends nothing, if a few steps behind it sends just those increments,
    // and only if far behind does it send the full ledger (a full ledger on every reconnect is too costly on a bad network). When there is no ledger yet it carries nothing and the PC sends the full ledger.
    const have = this.ledger.version >= 0 ? { epoch: this.ledger.epoch } : {};
    return this.send({ type: 'ledger.sync.request', have_version: this.ledger.version, ...have, reason, connects: this.connects }, TTL.control);
  }

  /** When one message cannot hold the ledger, ask the PC for the rest (ledger.more paging). If one is already on the way, do not send another. */
  requestMore() {
    if (this.ledger.version < 0 || !this.ledger.more) return;
    for (const [id, p] of this.pending) {
      if (p.kind === 'ledger.more.request' && this.status.get(id)?.kind === 'sending') return;
    }
    this.moreAskedAt = this.o.now();
    this.send({ type: 'ledger.more.request', epoch: this.ledger.epoch, version: this.ledger.version }, TTL.control);
  }

  /** Called when the relay connects (or reconnects): resend unconfirmed messages at once, then ask for a full ledger. */
  onConnected() {
    this.connects += 1;
    const now = this.o.now();
    this.beginCatchUp();
    // The "ask for the list" messages sent during the previous connection are not resent: the PC recognizes them as the same one and replies only with a receipt without sending again,
    // and what it sent last time disappeared with the dropped connection. Ask again below (with a new id), so that the PC knows this phone has just connected and requeues what was not delivered.
    for (const [id, p] of this.pending) {
      if (p.kind === 'ledger.sync.request' || p.kind === 'ledger.more.request' || p.kind === 'daily.sync.request') {
        this.pending.delete(id);
        this.status.delete(id);
      }
    }
    for (const p of this.pending.values()) {
      if (now > p.env.expires_at) continue;
      p.last = now;
      this.o.publish(this.o.topicToPc, JSON.stringify(p.env));
    }
    // After changing phone, clearing cache, or re-pairing, get the "never again" and "ignore" lists back from the PC; ask for one on connect
    this.send({ type: 'daily.sync.request' }, TTL.control);
    // Things may have been missed while disconnected: treat what we hold as from that time first, and count it as latest only once the PC has filled in what was missing (or confirmed nothing was missing)
    if (this.frozenAt === null) this.frozenAt = this.lastFromPc;
    this.syncing = { id: this.requestSync('connected'), ackAt: 0 };
    // Disconnected last time before everything was received: keep asking (if the PC replies with a new full ledger, receiving it asks once more, and the PC side will not send duplicates)
    this.requestMore();
  }

  /** Ask again for the "never again", "do later", and "your habits" lists (after deleting a habit). */
  requestDailySync() {
    this.send({ type: 'daily.sync.request' }, TTL.control);
  }

  /** Called on a timer (say every 500 ms): resend and expire. */
  tick() {
    const now = this.o.now();
    let changed = false;
    for (const [id, p] of this.pending) {
      if (now > p.env.expires_at) {
        this.pending.delete(id);
        const s = this.status.get(id);
        if (s?.kind === 'sending') {
          this.status.set(id, { kind: 'expired' });
          changed = true;
        }
        continue;
      }
      if (now - p.last >= retryDelayMs(p.tries)) {
        p.last = now;
        p.tries += 1;
        this.stats.resent += 1;
        this.status.set(id, { kind: 'sending', tries: p.tries });
        this.o.publish(this.o.topicToPc, JSON.stringify(p.env));
      }
    }
    // The PC confirmed receipt of this "ask for the ledger" and sent no ledger for a while: it is as new as the phone, and what we hold is the latest
    if (this.syncing?.ackAt && now - this.syncing.ackAt >= SYNC_SETTLE_MS) {
      this.caughtUp(false);
      changed = true;
    }
    if (this.settleCatchUp(now)) changed = true;
    // The ledger is incomplete and silent for half a minute (those pages expired, or the requested one was not delivered): if the PC is online, ask again
    if (this.ledger.more && now - this.moreAskedAt >= MORE_RETRY_MS && this.pcOnline()) this.requestMore();
    // The PC online state changes with time, so the UI needs to refresh
    if (changed || (this.lastFromPc > 0 && now - this.lastFromPc >= PC_OFFLINE_AFTER_MS && now - this.lastFromPc < PC_OFFLINE_AFTER_MS + 1000)) this.emit();
  }

  /**
   * kept: an old message that the relay keeps for the PC (the latest daily suggestion is sent on every connect), not sent by the PC right now, so it **does not count as hearing from the PC**.
   * It used to count: with the PC off, every time the app was opened it said "online" for nearly a minute, and "last online" was changed to the moment the app was opened.
   */
  receive(_topic: string, raw: string, kept = false) {
    const now = this.o.now();
    let env: Envelope;
    let msg: any;
    try {
      env = parseEnvelope(raw);
      msg = openMessage(this.o.me, this.o.myAgreePub, this.o.pc, env);
    } catch (e: any) {
      this.stats.decryptFailed += 1;
      this.o.log?.('drop', e?.code ?? String(e));
      return;
    }
    const wasOnline = kept || this.pcOnline();
    if (!kept) this.lastFromPc = now;
    // The copy that was kept is from when the PC sent it: only used to move "last online" later, and it cannot move into the half minute of "online" (the clocks on the two sides may differ a little)
    else if (env.sent_at > this.lastFromPc && env.sent_at <= now - PC_OFFLINE_AFTER_MS) this.lastFromPc = env.sent_at;
    // The PC just came back: resend unconfirmed ones at once, without waiting for the next resend time (up to 30 seconds)
    if (!wasOnline) {
      for (const p of this.pending.values()) {
        if (now > p.env.expires_at) continue;
        p.last = now;
        this.o.publish(this.o.topicToPc, JSON.stringify(p.env));
      }
    }
    if (msg.type === 'pc.heartbeat') {
      if (!wasOnline) this.emit();
      return;
    }
    if (msg.type === 'msg.ack') {
      const id = msg.ack_of;
      if (this.syncing && this.syncing.id === id && !this.syncing.ackAt) this.syncing.ackAt = now;
      if (this.pending.delete(id)) {
        const s = this.status.get(id);
        if (s?.kind === 'sending') this.status.set(id, { kind: 'acked' });
        this.emit();
      }
      return;
    }
    const verdict = this.inbox.accept({ id: env.msg_id, sentAt: env.sent_at, expiresAt: env.expires_at, body: '' }, now);
    if (verdict === 'expired') {
      this.stats.expired += 1;
      return; // expired ones are not executed and not confirmed
    }
    this.sendNoAck({ type: 'msg.ack', ack_of: env.msg_id });
    if (verdict === 'duplicate') {
      this.stats.duplicate += 1;
      return;
    }
    // The catch-up burst passed its cap and the UI has already followed along: later arrivals are swapped in as usual but count as "catch-up" (no animation, no grey bar)
    const before = this.catching && !this.catching.frozen ? this.shownLedger : null;
    this.handle(msg);
    if (before && this.catching && !this.catching.frozen && this.shownLedger !== before) this.calmRev += 1;
    this.settleCatchUp(now);
    this.emit();
  }

  /**
   * Start catch-up (on connect or reconnect; when the PC sends several pieces at once on its own): the UI stays on the current copy first and swaps once when done.
   * One already in progress and only just begun keeps counting (reconnecting within the same burst does not restart the count, so as not to hold forever).
   */
  beginCatchUp() {
    const now = this.o.now();
    if (this.catching && now - this.catching.since < HOLD_MAX_MS) {
      this.catching.lastAt = now;
      return;
    }
    this.catching = { since: now, lastAt: now, to: null, full: false, frozen: this.ledger.version >= 0 ? this.shownLedger : null };
  }

  /** Whether catch-up is done: the ledger is complete and has reached the version the PC said; if the PC did not say (an old PC, or nothing was missing to begin with) look at whether a full ledger came, or whether it has been quiet for a while after the PC confirmed receipt of "ask for the ledger" */
  private catchDone(now: number): boolean {
    const c = this.catching;
    if (!c || this.ledger.version < 0 || this.ledger.more) return false;
    if (c.to !== null) return this.ledger.version >= c.to;
    if (c.full) return true;
    if (this.syncing && !this.syncing.ackAt) return false;
    return now - Math.max(c.lastAt, this.syncing?.ackAt ?? 0) >= CATCH_QUIET_MS;
  }

  /** Catch-up done, or held up to the cap: swap the held copy for the one in hand. Returns true if what the UI looks at changed (counted as "changed" in tick; at the moment catch-up completes receive would notify anyway) */
  private settleCatchUp(now: number): boolean {
    const c = this.catching;
    if (!c) return false;
    const done = this.catchDone(now);
    let changed = false;
    if (c.frozen && (done || now - c.since >= HOLD_MAX_MS)) {
      const was = c.frozen;
      c.frozen = null;
      if (was !== this.shownLedger) {
        this.calmRev += 1;
        changed = true;
      }
    }
    if (done || now - c.since >= CATCH_MAX_MS) this.catching = null;
    return changed;
  }

  /** The next time the catch-up burst should check whether it is done and whether the cap was reached (the store sets an alarm for it instead of waiting for the once-a-second tick); null when not catching up */
  catchUpWake(): number | null {
    const c = this.catching;
    if (!c) return null;
    const at = [c.since + CATCH_MAX_MS];
    if (c.frozen) at.push(c.since + HOLD_MAX_MS);
    if (c.to === null && !c.full) at.push(Math.max(c.lastAt, this.syncing?.ackAt ?? 0) + CATCH_QUIET_MS);
    return Math.min(...at);
  }

  /** The alarm fired: check once whether catch-up is done, and notify if what the UI looks at changed */
  settle() {
    if (this.settleCatchUp(this.o.now())) this.emit();
  }

  /**
   * Something no longer needs you: it must not remain in any place (the ledger in hand, the held copy, the ones not yet re-sent).
   * Case: on the home page a card "Needs you · Allow" was tapped and said "it is no longer waiting", and the card was still there. That task was on a later page that had not been delivered yet, and what was shown was the previous copy.
   */
  private waitOver(f: (l: Ledger) => Ledger): boolean {
    const was = this.shownLedger;
    this.ledger = f(this.ledger);
    if (this.catching?.frozen) this.catching.frozen = f(this.catching.frozen);
    if (this.carry) {
      const all = { ...this.ledger, ...this.carry };
      const next = f(all);
      if (next !== all) {
        this.carry = { version: this.carry.version, cards: next.cards, tasks: next.tasks };
        this.carryView = null;
      }
    }
    const elsewhere = this.o.onWaitOver?.(f) ?? false;
    return elsewhere || was !== this.shownLedger;
  }

  /** The PC says this card is done: remove it from every place at once, without waiting for the increment that removes the card (it may be queued behind a pile of pages and take minutes on a slow network). */
  private cardOver(id: string, outcome: unknown) {
    this.answering.delete(id);
    const why = ANSWER_OVER[String(outcome)];
    if (!why) return;
    this.removedCards.set(id, why);
    // For a window that was closed: when the window comes back the PC reopens the same card, so only remove it this one time
    if (why !== 'window_gone') this.over.add(id);
    const ids = new Set([id]);
    this.waitOver((l) => dropCards(l, ids));
  }

  /** A page of "the rest of the ledger": applied according to what the PC last said (if the page is newer than that statement, leave it alone) */
  private tidyPage(m: More): More {
    const l: Ledger = { epoch: m.epoch, version: m.version, computer: null, cards: Array.isArray(m.cards) ? m.cards : [], tasks: Array.isArray(m.tasks) ? m.tasks : [] };
    const t = this.tidy(l);
    return t === l ? m : { ...m, cards: t.cards, tasks: t.tasks };
  }

  private handle(msg: any) {
    switch (msg.type) {
      case 'ledger.waiting': {
        // Ones finished on the PC long ago are removed in one go and counted as "catch-up": no animation and no "answered on the PC first" grey bar
        if (typeof msg.epoch !== 'string' || typeof msg.version !== 'number' || !Array.isArray(msg.cards) || !Array.isArray(msg.tasks)) return;
        if (!this.still || this.still.epoch !== msg.epoch || this.still.version <= msg.version) this.still = msg as Waiting;
        if (this.waitOver((l) => keepWaiting(l, msg as Waiting))) this.calmRev += 1;
        return;
      }
      case 'ledger.snapshot': {
        const prev = this.ledger;
        // Not the full ledger asked for here (when a number is missing the PC resends the whole): if there is content in hand treat it as catch-up too, and swap once the whole copy is collected.
        // A changed generation (PC reinstalled, ledger rebuilt) does not hold: the copy in hand is void and is no longer shown (same as carry)
        const sameGen = prev.version >= 0 && prev.epoch === (msg.epoch ?? '');
        if (!this.catching && sameGen) this.beginCatchUp();
        if (this.catching) {
          Object.assign(this.catching, { full: true, lastAt: this.o.now() });
          if (this.catching.frozen && this.catching.frozen.epoch !== (msg.epoch ?? '')) this.catching.frozen = null;
        }
        this.ledger = this.tidy(applySnapshot(msg));
        this.gone = { cards: new Set(), tasks: new Set() };
        this.carry = prev.version >= 0 && prev.epoch === this.ledger.epoch && this.ledger.more ? { version: prev.version, cards: prev.cards, tasks: prev.tasks } : null;
        this.carryView = null;
        this.caughtUp(true);
        this.requestMore();
        return;
      }
      case 'msg.part': {
        // A message too large was split into parts: once all are received, join them back into the original and handle it as usual
        const id = typeof msg.part_of === 'string' ? msg.part_of : '';
        const n = Number(msg.n);
        const i = Number(msg.i);
        if (!id || !Number.isInteger(n) || !Number.isInteger(i) || n < 1 || n > MAX_PARTS || i < 0 || i >= n || typeof msg.data !== 'string') return;
        let g = this.parts.get(id);
        if (!g || g.n !== n) {
          g = { n, got: new Map() };
          this.parts.set(id, g);
          // Keep only the most recent groups not yet fully received (if a group already completed receives a duplicate part again, it cannot be completed and keeping it is useless)
          while (this.parts.size > MAX_PART_GROUPS) this.parts.delete(this.parts.keys().next().value as string);
        }
        g.got.set(i, msg.data);
        if (g.got.size < n) return;
        this.parts.delete(id);
        let whole: any;
        try {
          const bytes = Array.from({ length: n }, (_, k) => b64decode(g!.got.get(k)!));
          const all = new Uint8Array(bytes.reduce((s, b) => s + b.length, 0));
          let at = 0;
          for (const b of bytes) {
            all.set(b, at);
            at += b.length;
          }
          whole = JSON.parse(utf8(all));
        } catch {
          return;
        }
        if (!whole || typeof whole !== 'object' || whole.type === 'msg.part') return;
        this.handle(whole);
        return;
      }
      case 'ledger.more':
        // Still arriving page by page: this does not count as "half a minute of silence" and is not asked again (on a slow network it used to ask again every half minute, the PC resent from the first page, and it could never be collected)
        this.moreAskedAt = this.o.now();
        if (this.catching) this.catching.lastAt = this.o.now();
        this.ledger = dropCards(applyMore(this.ledger, this.tidyPage(msg as More), this.gone), this.over);
        if (!this.ledger.more) {
          this.gone = { cards: new Set(), tasks: new Set() };
          this.carry = null;
        }
        return;
      case 'ledger.patch': {
        // The PC sends several pieces at once (to_version is newer than this one's version): more is coming, so the UI stays put first and swaps once when that version is reached
        const to = typeof msg.to_version === 'number' ? msg.to_version : null;
        if (!this.catching && to !== null && to > msg.version && this.ledger.version >= 0) this.beginCatchUp();
        if (this.catching) {
          this.catching.lastAt = this.o.now();
          if (to !== null) this.catching.to = Math.max(this.catching.to ?? 0, to);
        }
        const r = applyPatch(this.ledger, msg);
        this.ledger = dropCards(r.ledger, this.over);
        // Sent again (the window did not accept it, and the card reopened): can be answered again
        if (this.ledger.version === msg.version) for (const op of msg.ops ?? []) if (op.coll === 'cards') this.answering.delete(op.op === 'remove' ? op.id : op.item?.id);
        for (const x of r.removed) {
          if (x.coll === 'cards') this.removedCards.set(x.id, x.reason);
          // While the ledger is still being filled in by pages, record what increments removed: a page arriving later still contains it, and it must not be put back
          if (this.ledger.more) (x.coll === 'cards' ? this.gone.cards : this.gone.tasks).add(x.id);
        }
        if (r.needSync) this.requestSync();
        else this.caughtUp(false);
        return;
      }
      case 'daily.batch':
        if (typeof msg.day !== 'string' || typeof msg.revision !== 'number') return;
        this.dailyBatches = keepBatch(this.dailyBatches, msg as DailyBatch);
        this.o.onDailyBatch?.(msg as DailyBatch);
        return;
      case 'daily.sync.state': {
        // Sharded: replace only when all parts are received (the same sync_id); as_of_revision is accepted only if newer than the local one
        const parts = Number(msg.parts) || 1;
        const part = Number(msg.part) || 1;
        if (!this.dailySyncParts || this.dailySyncParts.id !== msg.sync_id) this.dailySyncParts = { id: String(msg.sync_id), parts, got: new Map() };
        this.dailySyncParts.got.set(part, msg);
        if (this.dailySyncParts.got.size < parts) return;
        const all = [...this.dailySyncParts.got.entries()].sort((a, b) => a[0] - b[0]).map((x) => x[1]);
        this.dailySyncParts = null;
        const rev = Number(all[0].as_of_revision);
        // The same batch's lists arriving again (a habit deleted, "later" tapped) are accepted as usual; only older ones are blocked
        if (this.dailySync && rev < this.dailySync.as_of_revision) return;
        const cat = (k: string) => all.flatMap((m) => (Array.isArray(m[k]) ? m[k] : []));
        // "Think again": the PC says it is thinking and how it ended; old PCs do not carry it
        const again = readAgain(all[0].again);
        // Just finished thinking and added some (the one that ended while this phone was connected; an old result recovered on reconnect does not count)
        const was = this.dailySync?.again;
        const done = again?.last;
        if (was && done?.outcome === 'added' && done.added > 0 && done.at !== was.last?.at && this.o.now() - (Date.parse(done.at) || 0) < 5 * 60_000) this.o.onAgainAdded?.(done.added);
        this.dailySync = { as_of_revision: rev, never: cat('never'), ignored_today: cat('ignored_today'), revisit: cat('revisit'), later: cat('later'), done: cat('done'), habits: cat('habits'), ...(again ? { again } : {}), ...(typeof all[0].on === 'boolean' ? { on: all[0].on as boolean } : {}) };
        return;
      }
      case 'daily.action.result':
        if (typeof msg.action_id === 'string') {
          this.pending.delete(msg.action_id);
          this.status.set(msg.action_id, { kind: 'done', result: { type: msg.type, outcome: msg.outcome, message: msg.reason ?? msg.detail?.message, task_ref: msg.detail?.task_ref } });
        }
        return;
      case 'task.detail':
        if (typeof msg.task_id === 'string') {
          this.setDetail(msg.task_id, msg as TaskDetail);
          this.detailAsking.delete(msg.task_id);
        }
        return;
      case 'task.detail.page':
        // An earlier page fetched by scrolling up: joined at the very front of what the phone keeps
        if (typeof msg.task_id === 'string') {
          this.older.set(msg.task_id, addPage(this.older.get(msg.task_id), msg));
          const d = this.details.get(msg.task_id);
          if (d) this.views.set(msg.task_id, withOlder(d, this.older.get(msg.task_id)));
          this.talksRev++;
        }
        return;
      case 'task.detail.append': {
        if (typeof msg.task_id !== 'string') return;
        const have = this.details.get(msg.task_id);
        // Old or duplicate (the sequence number is not larger than what we have): drop it
        if (typeof have?.seq === 'number' && typeof msg.seq === 'number' && msg.seq <= have.seq) return;
        const next = applyDetailAppend(have, msg);
        if (next) {
          this.setDetail(msg.task_id, next);
          return;
        }
        // Does not connect: one in the middle was lost. Ask for the whole copy again; if already asking (within 60 seconds) do not ask again
        const asked = this.detailAsking.get(msg.task_id);
        if (asked !== undefined && this.o.now() - asked < TTL.control) return;
        this.detailAsking.set(msg.task_id, this.o.now());
        this.requestDetail(msg.task_id);
        return;
      }
      case 'task.diff':
        if (typeof msg.task_id === 'string') this.diffs.set(msg.task_id, msg as TaskDiff);
        return;
      case 'task.background.detail':
        if (typeof msg.task_id === 'string' && typeof msg.bg_id === 'string') this.bgDetails.set(`${msg.task_id}|${msg.bg_id}`, readBackgroundDetail(msg));
        return;
      case 'task.image':
        // The original image (opened full screen on tap): the PC put it on the server, go fetch it; the preview copy stays as is
        if (typeof msg.image_id === 'string' && msg.outcome === 'blob' && msg.blob && typeof msg.blob === 'object') {
          void receiveFull(msg.image_id, typeof msg.mime === 'string' ? msg.mime : 'image/jpeg', msg.blob as FullBlob);
          return;
        }
        if (typeof msg.image_id === 'string' && msg.outcome === 'missing' && fullImageState(msg.image_id)?.kind === 'loading' && this.images.has(msg.image_id)) {
          fullMissing(msg.image_id);
          return;
        }
        if (typeof msg.image_id === 'string')
          this.images.set(
            msg.image_id,
            msg.outcome === 'ok' && typeof msg.data === 'string' && msg.data.length > 0
              ? { ok: true, uri: `data:${msg.mime === 'image/jpeg' || msg.mime === 'image/png' ? msg.mime : 'image/jpeg'};base64,${msg.data}` }
              : { ok: false },
          );
        return;
      case 'daily.recap':
        this.recap = msg as DailyRecap;
        return;
      case 'log':
        this.log = Array.isArray(msg.items) ? (msg.items as LogItem[]) : [];
        return;
      case 'usage': {
        const u = parseUsage(msg);
        if (u) {
          this.usage.set(usageKey(u.range, u.task_id), { u, at: this.o.now() });
          this.usageRev += 1;
        }
        return;
      }
      case 'people.keys.request':
      case 'people.keys.share':
      case 'ask.run.result': // the PC's reply to a job the phone sent (drafting, looking something up in the project): goes to the contacts side by the same path as the key handover (people/ask/app.ts)
      case 'clone.state': // how the clone is now, and whether the tap I made worked (people/cloneApp.ts): takes the same path
      case 'clone.set.result':
        this.o.onPeopleKeys?.(msg);
        return;
      case 'auto.state':
        this.auto = {
          enabled: !!msg.enabled,
          today: msg.today ?? { allowed: 0, denied: 0 },
          items: Array.isArray(msg.items) ? msg.items : [],
          rules: Array.isArray(msg.rules) ? msg.rules : undefined,
        };
        return;
      default: {
        // Instruction results: each of the old four has its own field names; everything added since 2026-11-07 uses req_msg_id
        if (typeof msg.type === 'string' && msg.type.endsWith('.result')) {
          const ref = msg.answer_msg_id ?? msg.say_msg_id ?? msg.stop_msg_id ?? msg.new_msg_id ?? msg.req_msg_id;
          if (typeof ref === 'string') {
            this.pending.delete(ref);
            const tap = this.tapped.get(ref);
            this.tapped.delete(ref);
            if (tap && msg.outcome === 'not_waiting') this.waitOver((l) => endWait(l, tap.task, tap.since));
            if (msg.type === 'card.answer.result' && typeof msg.card_id === 'string') this.cardOver(msg.card_id, msg.outcome);
            this.status.set(ref, { kind: 'done', result: { type: msg.type, outcome: msg.outcome, message: msg.message, task_id: msg.task_id, ...(typeof msg.rule === 'string' ? { rule: msg.rule } : {}), ...pickModel(msg), ...(Array.isArray(msg.files_missing) ? { files_missing: msg.files_missing.filter((x: unknown) => typeof x === 'string') } : {}), ...(typeof msg.path === 'string' ? { path: msg.path } : {}) } });
          }
          return;
        }
        this.o.log?.('unknown_type', msg.type);
        this.stats.unknownType += 1;
        this.needsUpdate = true;
      }
    }
  }
}
