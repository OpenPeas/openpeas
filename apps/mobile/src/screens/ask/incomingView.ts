// What an item entrusted by someone else shows on my side, one screen: (incoming and deliver specs).
// Pure functions: given an item (folded exchanges + the take progress the computer reported + the tap of mine that has had no reply yet),
// the tier I chose for this person, and whether the computer is on, produce each block of this screen and the row in the box at the top of the conversation. The UI (IncomingScreen.tsx) only draws from it; tested in Node (incomingView.test.ts).
//
// Rule (deliver spec section 1): what waits on my tap is orange with only buttons at the bottom and no composer; what does not wait on me is white, with a composer or nothing at the bottom.
// The card only says which step it has reached and when it started, never how long it has waited. The UI never shows words like "evidence", "not verified", "cannot tell", "waited" (the M3a test checks this too; the spec says "not yet known whether it works").
import { isFinal, type AskState, type Folded, type Item, type Question } from '../../people/ask/fold.ts';
import type { AskRec } from '../../people/ask/book.ts';
import type { TakeMismatch } from '../../people/ask/types.ts';
import { tapStale, wordsIn } from '../../people/ask/take.ts';
import { coreSaid } from '../../people/ask/coreSaid.ts';
import type { AskBoxRow } from '../../people/askBox.ts';
import { isWeb, type FileRef } from '../../people/repo.ts';
import { meaningOf, withMeaning } from '../../people/ask/gloss.ts';
import { dueLabel, howChecked, sinceLine } from '../../people/ask/view.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;
const K = (k: string) => `ask.in.${k}`;
// Why the computer did not start → the line on the phone (those not listed stay "Did not start, tap to retry")
const START_FAILED: Record<string, string> = {
  not_trusted: 'startUntrusted',
  no_access: 'startNoAccess',
  cant_write: 'startCantWrite',
  no_answer: 'startNoAnswer',
  gone: 'startGone',
};
/** An item from a person on the web: the web does not do delivery or review (web-clone-chat spec section 9); they cannot see whether it was delivered, so I have to say so in the chat myself. These lines are replaced with truthful ones */
const WEB: Record<string, string> = { doneTitle: 'webDoneTitle', doneBody: 'webDoneBody', doneBodyNoCheck: 'webDoneBodyNoCheck', deliverTo: 'webDeliver', fixingAfter: 'webFixingAfter', noPcDo: 'webNoPcDo' };

export type Tier = 'me' | 'receive' | 'receive_work';
/** Computer: none at all / has some but the one that claimed this item (if unknown, all of them) is asleep / awake */
/** unpaired: the account has a computer, but this phone has never connected to it */
export type PcState = 'none' | 'unpaired' | 'asleep' | 'awake';

export type InCtx = {
  r: AskRec;
  /** What the other person is called (nickname first) */
  name: string;
  tier: Tier;
  pc: PcState;
  now: number;
  /** Projects on my computer (listed under the "change" column when it cannot be guessed); take.projects sent by the computer takes priority */
  projects?: string[];
  /** Computer id -> computer name (account device list; the device_id never appears in the UI) */
  pcNames?: Record<string, string>;
  /** The last time they spoke in the chat (when no computer reads their words for me, ignored items come back by it) */
  heardAt?: number;
};

export type Act =
  | 'accept' | 'discuss' | 'ignore' | 'decline' | 'sendWords' | 'editWords' | 'acceptDirect'
  | 'deliver' | 'more' | 'redeliver' | 'goCheck' | 'goFix' | 'stopRework' | 'tellCannot' | 'deliverAsIs'
  | 'seenOk' | 'giveup' | 'startIn' | 'putOff' | 'retry' | 'openSpinoff' | 'deliverByHand' | 'sendQuestion' | 'dropQuestion' | 'continue' | 'tellWeb';
export type Btn = { act: Act; label: string; primary?: boolean; danger?: boolean };

export type ItemMark = 'num' | 'done' | 'open' | 'ask' | 'moved';
export type ItemView = {
  item_id: string;
  n: number;
  text: string;
  nice: boolean;
  mark: ItemMark;
  /** The line under that item: orange text (needs my look) or gray text */
  note?: { text: string; orange: boolean };
  /** Tap to see where and how it was checked (delivered, or checked by the clone) */
  detail?: { where?: string; how: string };
  /** The image handed in: shown right on the right of that row */
  pics?: FileRef[];
};

export type Block = {
  orange: boolean;
  title: string;
  /** Red: what was handed in contains something that looks like a password */
  alert?: boolean;
  /** In progress, done: the progress ring on the left (same as the side I entrusted from) */
  progress?: { done: number; total: number };
  /** What the clone did and changed this time (the overall note handed over): the first sentence under the title; if too long show two lines first, tap to see it all */
  did?: string;
  lines: string[];
  /** The other side's original words (with quotes) */
  quote?: string;
  /** One more line below the original words */
  tail?: string[];
  /** Spinner: the clone is reading, checking, or changing */
  spin?: boolean;
  /** A light small button in the block ("Cannot do it, stop", "I looked, it is fine", "Stop changing", "Accept directly first") */
  small?: Btn;
  /** The gray line after the small button is tapped ("You looked") */
  smallDone?: string;
  /** A tappable row in the block that goes into the split-off item */
  spinoff?: { ask_id: string; title: string; line: string; total: number };
};

export type InView = {
  /** Used by tests and the top box: which kind of screen this is */
  kind: string;
  /** The light orange line at the very top "{name} changed the request, it is now version N" */
  banner?: string;
  block?: Block;
  /** "Start in {project}" and "Change" */
  project?: { name: string | null; canChange: boolean };
  /** Spots that do not match / what was asked about */
  places?: { head: string; right: string; list: TakeMismatch[]; withMine: boolean };
  /** "What your clone asked" */
  asked?: string;
  /** "Asked between clones, not in the chat..." */
  aiNote?: boolean;
  /** The message drafted for me */
  words?: { head: string; text: string | null; /** What that message means in my language: only present when the other side reads another language; not sent (G4) */ meaning?: string; note: string; busy: boolean };
  /** The white card for choosing a project to start in; after accepting there is no "Do not start, leave it for now" */
  /** id, folder: two same-name projects on one computer; write the folder name on both rows; the chosen id is passed back */
  pick?: { options: { name: string; device?: string; folder?: string; id?: string }[]; chosen: string | null; putOff: boolean };
  /** Before delivery, let me see clearly what is being sent: what the clone decided for me; the overall note is written in the top block (block.did) */
  sending?: { decisions: { text: string; chose?: string }[] };
  /** "Waiting on you": the other side's clone asked and my clone could not answer */
  decide: Question[];
  /** Answered ones ("You decided", "Your clone answered", always kept) */
  decided: Question[];
  /** The glance the other side wrote (does not depend on my clone) */
  glance: boolean;
  list: { right: string; items: ItemView[] };
  /** The rows below the list: all = "The task on the computer for this item", "Full brief", "All exchanges"; brief = not started yet, only "Full brief" */
  links: false | 'brief' | 'all';
  cost?: string;
  /** When it started and was delivered ("Started today 10:14"), never how long it has waited */
  since?: string;
  /** The gray line below how much it cost */
  after?: string;
  /** The background clone has a problem or the computer is off (does not count as needing my decision, does not go in "Needs you") */
  /** link: this phone is not yet connected to the computer, gives "Go connect" */
  trouble?: { text: string; retry: boolean; link?: boolean };
  rows: Btn[][];
  /** Tapping "Deliver" asks this line first (what is handed in contains something that looks like a password) */
  ask?: { title: string; body: string };
  composer: boolean;
  /** What is inside "..." (none before accepting) */
  menu: ('giveup' | 'profile')[];
  /** The row in the box at the top of the conversation; none for closed ones (done, ignored) */
  box: Omit<AskBoxRow, 'ask_id' | 'title' | 'at' | 'line1'> | null;
  /** Replaces the first small line of the top box (while working: "{name} entrusted you · your clone is on it"); if none, write it from the glance */
  boxLine1?: string;
};

// ================================================================ small helpers
const BEFORE: AskState[] = ['sent', 'clarifying', 'awaiting_accept'];
const s = (v: unknown): string => (typeof v === 'string' ? v : '');

/** What time of day: today 10:14 / yesterday 21:10 / Dec 3 09:15 (never how long ago) */
export function whenWord(ms: number, now: number, tr: Tr): string {
  const d = new Date(ms);
  const t = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(new Date(now)) - day(d)) / 86_400_000);
  if (days <= 0) return tr('contactChat.today', { t });
  if (days === 1) return tr('contactChat.yesterday', { t });
  return tr('contactChat.onDate', { m: d.getMonth() + 1, d: d.getDate(), t });
}

/** A moment in the future (when the quota resets): today writes "06:00", tomorrow "Tomorrow 06:00", later writes the date (like troubleLine in M3a) */
export function untilWord(ms: number, now: number, tr: Tr): string {
  const d = new Date(ms);
  const t = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(d) - day(new Date(now))) / 86_400_000);
  if (days <= 0) return t;
  if (days === 1) return tr(K('tomorrowAt'), { t });
  return tr(K('dateAt'), { m: d.getMonth() + 1, d: d.getDate(), t });
}

/** "{name} entrusted you · about 1 hour · wanted Monday" (first line of the glance) */
export function glanceLine(f: Folded, name: string, now: number, tr: Tr, withEstimate = true): string {
  const due = dueLabel(f.fields.due_at, { tr, now });
  const est = s(f.fields.estimate);
  return [tr(K('boxFrom'), { name }), withEstimate && est ? tr(K('est'), { x: est }) : null, due].filter(Boolean).join(' · ');
}

/** Whether this item counts as ignored now: after ignoring, if they speak about it again or change the brief, it comes back by itself.
 * heardAt: the last time they spoke in the chat -- when I have no computer reading their words for me, all I can see is whether they spoke */
export function isIgnored(r: AskRec, heardAt?: number): boolean {
  if (!r.self.ignored || r.mine) return false;
  const at = r.self.ignored_at ?? 0;
  if (heardAt && heardAt > at) return false;
  return !r.events.some((e) => e.from_account === r.peer && e.server_ms > at && ['ask.revise', 'ask.question', 'ask.answer', 'ask.cancel'].includes(String(e.body.type)));
}

/** Waiting on me to decide: the other side's clone asked and it needs me personally, or my clone could not answer and passed it to me; not yet answered */
export function decideOf(f: Folded): Question[] {
  return f.questions.filter((q) => q.who === 'sender' && !q.answer && (q.to === 'human' || q.escalated?.who === 'taker'));
}

/** Ones that waited on me and are already answered */
export function decidedOf(f: Folded): Question[] {
  return f.questions.filter((q) => q.who === 'sender' && !!q.answer && (q.to === 'human' || !!q.escalated));
}

/** How many times it was delivered (redelivery is worded differently) */
const deliverCount = (f: Folded) => f.steps.filter((x) => x.type === 'ask.deliver' && !x.skipped).length;

/** What each list line looks like now */
function itemViews(c: InCtx, tr: Tr, o: { numbered: boolean; reworkKind?: string }): ItemView[] {
  const { r, name } = c;
  const f = r.f;
  const take = r.self.take;
  const gloss = r.self.gloss;
  /** The gray small note only gives the meaning (the original plus meaning appears when that item is opened) */
  const mineOf = (x: unknown) => meaningOf(gloss, s(x)) ?? s(x);
  const deliverItems = new Map<string, Record<string, any>>();
  for (const x of (f.deliver?.body.items as Record<string, any>[] | undefined) ?? []) if (x && typeof x.item_id === 'string') deliverItems.set(x.item_id, x);
  // Not delivered yet (done, waiting on me to deliver): the copy the computer prepared
  const ready = new Map<string, Record<string, any>>();
  for (const x of take?.delivery?.items ?? []) if (typeof x.item_id === 'string') ready.set(x.item_id, x);
  const review = new Map<string, Record<string, any>>();
  for (const x of (f.review?.body.items as Record<string, any>[] | undefined) ?? []) if (x && typeof x.item_id === 'string') review.set(x.item_id, x);
  const checks = new Map((take?.checks ?? []).map((x) => [x.item_id, x]));
  const delivered = f.state === 'delivered' || isFinal(f.state);
  const items: Item[] = f.state === 'accepted_partial' || f.mark ? (f.versions[f.versions.length - 1]?.items ?? f.items) : f.items;
  return items.map((it, i) => {
    const v: ItemView = { item_id: it.item_id, n: i + 1, text: String(it.text ?? ''), nice: it.level === 'nice', mark: o.numbered ? 'num' : 'open' };
    if (o.numbered) return v;
    const d = ready.get(it.item_id) ?? (delivered || f.mark ? deliverItems.get(it.item_id) : undefined);
    const rv = f.review && (f.mark || isFinal(f.state)) ? review.get(it.item_id) : undefined;
    const done = d ? d.result === 'done' : f.item_states[it.item_id] === 'done';
    v.mark = done ? 'done' : 'open';
    const pics = (Array.isArray(d?.evidence) ? (d!.evidence as FileRef[]) : []).filter((x) => x && typeof x.blob_id === 'string' && String(x.mime ?? '').startsWith('image/'));
    if (pics.length) v.pics = pics;
    if (d) v.detail = { ...(s(d.where) ? { where: withMeaning(gloss, s(d.where), tr) } : {}), how: withMeaning(gloss, howChecked(d.how_verified, tr), tr) };
    // The copy the computer just finished, waiting for me to redeliver: follow it, and no longer carry the mark from the other side's last review
    const fresh = ready.has(it.item_id);
    if (rv?.verdict === 'moved') {
      v.mark = 'moved';
      delete v.detail; // moved away, nothing to see when opened
      v.note = { text: tr(K('movedNote')), orange: false };
    } else if (fresh) {
      // Hang "unsure" and "changed this time" below
    } else if (rv?.verdict === 'need_proof' && f.mark === 'awaiting_evidence') {
      v.mark = 'ask';
      v.note = o.reworkKind ? { text: tr(K('checking')), orange: false } : { text: tr(K('cantTell'), { name, what: coreSaid(s(rv.note), tr) || v.text }), orange: true };
    } else if (rv?.verdict === 'not_done' && f.mark === 'rejected') {
      v.mark = 'open';
      v.note = o.reworkKind ? { text: tr(K('fixing')), orange: false } : { text: tr(K('backItem'), { name }), orange: true };
    }
    // The item the clone checked and is unsure about (stops and waits for me)
    const ck = checks.get(it.item_id);
    if (ck && ck.verdict !== 'ok' && take?.step === 'wait_deliver') {
      v.mark = 'open';
      v.note = { text: coreSaid(ck.note, tr) || tr(K('unsureItem')), orange: true };
    } else if (take?.step === 'wait_deliver' && f.mark && d && s(d.where) && !v.note) {
      // Before redelivering: one gray line under the item changed this time (gray, not orange)
      if (review.has(it.item_id) && review.get(it.item_id)!.verdict !== 'ok') v.note = { text: f.mark === 'awaiting_evidence' ? mineOf(d.where) : tr(K('thisTime'), { what: mineOf(d.where) }), orange: false };
    } else if (f.state === 'delivered' && d && s(d.where) && f.review && f.deliver && f.review.at_ms < f.deliver.at_ms && ['not_done', 'need_proof'].includes(String(review.get(it.item_id)?.verdict)) && !v.note) {
      // After redelivering: keep that gray line so that at review they can match which item it is
      v.note = { text: f.review.body.outcome === 'needs_evidence' ? mineOf(d.where) : tr(K('thisTime'), { what: mineOf(d.where) }), orange: false };
    }
    return v;
  });
}

const doneCount = (items: ItemView[]) => items.filter((x) => x.mark === 'done').length;

// ================================================================ this screen
export function incomingView(c0: InCtx, tr: Tr): InView {
  // Computer awake and 2 minutes with no reply to my tap: put the button back
  const stale = tapStale(c0.r.self.tap, c0.now, c0.pc === 'awake');
  let c = stale ? { ...c0, r: { ...c0.r, self: { ...c0.r.self, tap: undefined } } } : c0;
  // The account has a computer but this phone never connected: lay it out as if the computer were asleep, but do not say "computer asleep"; say "This phone is not yet connected to your computer" and give "Go connect"
  const unpaired = c.pc === 'unpaired';
  if (unpaired) c = { ...c, pc: 'asleep' };
  const v = viewOf(c, tr);
  // The other side just changed the request (the light orange one at the top): under the changed item write what it was before (incoming spec section 7)
  if (v.banner) v.list.items = v.list.items.map((x) => (x.note ? x : withChange(x, c.r.f, tr)));
  if (c.r.f.state === 'working' || c.r.f.state === 'delivered') v.since = sinceLine(c.r, { tr, now: c.now });
  polish(v, c, tr);
  // No computer: there is no "which project to start in"
  if (c.pc === 'none') v.project = undefined;
  if (unpaired && !isFinal(c.r.f.state)) notLinked(v, tr);
  if (stale && !isFinal(c.r.f.state) && !v.trouble) v.trouble = { text: tr(K('noEcho')), retry: false };
  // The other side's clone asked and I must answer personally (waiting on you): the top box turns orange to call me, and goes into home "Needs you"
  if (v.decide.length && !isFinal(c.r.f.state) && !isIgnored(c.r, c.heardAt) && v.box && !v.box.urgent) {
    v.box = { line3: tr(v.decide.every((q) => q.by === 'human') ? 'ask.theyAsked' : K('cloneAskedN'), { name: c.name, n: v.decide.length }), urgent: true, button: tr(K('goReply')) };
  }
  return v;
}

/** Kinds that put the progress ring at the very top (spinning ones, ones waiting on my nod to ask a line are not shown) */
const RING = ['working', 'untapped', 'wait_deliver', 'unsure', 'redo_ready', 'cant', 'evidence', 'rejected'];
/** Kinds that have an item for me to look into: that item goes first */
const TROUBLED = ['unsure', 'cant', 'evidence', 'rejected', 'redo_ready', 'checking', 'fixing', 'resent', 'wait_deliver'];
/** Laid out like the side I entrusted from: the top first says where it stands, with a progress ring, and problems also go in this block; the item with a problem goes first */
function polish(v: InView, c: InCtx, tr: Tr) {
  const items = v.list.items;
  const total = items.length;
  const done = doneCount(items);
  // Did not start: do not say "your clone is on it", just write the did-not-start line as before
  const notStarted = c.r.self.take?.step === 'start_failed';
  if (v.kind === 'working' && !v.block && total && !notStarted) {
    const title = c.pc === 'none' ? tr(K('youDoing')) : c.pc === 'asleep' ? tr(K('pcAsleepDoing')) : tr(K('cloneDoing'));
    v.block = { orange: false, title, lines: [done < total ? tr('ask.doneSoFar', { n: done, left: total - done }) : tr(K('allDone'))] };
  }
  // Quota used up, desktop app needed: while working, merge into the top block, not a separate small gray line. If my tap did not work and can be retried, still a separate line as before
  if (v.trouble && !v.trouble.retry && !c.r.self.take_err && !notStarted && v.block && ['working', 'untapped'].includes(v.kind)) {
    v.block.lines = [...v.block.lines, v.trouble.text];
    v.trouble = undefined;
  }
  if (total && RING.includes(v.kind)) {
    if (v.block && !v.block.spin && !v.block.alert) v.block.progress = { done, total };
    if (!v.block?.alert) v.list.right = tr(K('countN'), { n: total });
  }
  if (TROUBLED.includes(v.kind)) {
    const rank = (x: ItemView) => (x.note?.orange || x.mark === 'ask' ? 0 : x.mark === 'open' ? 1 : x.note ? 2 : 3);
    v.list.items = [...items].sort((a, b) => rank(a) - rank(b));
  }
}

/** "Computer asleep..." lines become "This phone is not yet connected to your computer", and the top line carries "Go connect" */
const ASLEEP = ['pcAsleepStart', 'pcAsleepRead', 'pcAsleepCheck', 'pcAsleepFix', 'pcAsleepDoing', 'pcAsleepDeliver'];
function notLinked(v: InView, tr: Tr) {
  const words = new Set(ASLEEP.map((k) => tr(K(k))));
  const line = tr(K('notLinked'));
  // Working: write "your clone is on it" as is; if not connected write it on the line below
  if (v.block && v.block.title === tr(K('pcAsleepDoing'))) v.block.title = tr(K('cloneDoing'));
  else if (v.block && words.has(v.block.title)) v.block.title = line;
  if (v.box?.line3 && words.has(v.box.line3)) v.box.line3 = line;
  if (v.trouble && words.has(v.trouble.text)) v.trouble = undefined;
  const done = /(\d+)\/(\d+)$/.exec(v.list.right);
  if (done && v.list.right === tr(K('pcAsleepDone'), { i: done[1], n: done[2] })) v.list.right = tr(K('doing'), { i: done[1], n: done[2] });
  v.trouble ??= { text: line, retry: false, link: true };
  if (v.trouble.text === line) v.trouble.link = true;
}

/** The line for a background problem: my tap was not done by the computer > quota used up, could not read */
function troubleOf(c: InCtx, tr: Tr): InView['trouble'] | undefined {
  const err = c.r.self.take_err;
  if (err?.outcome === 'changed') return { text: tr(K('changedRecheck'), { name: c.name }), retry: false };
  if (err) {
    const text = coreSaid(err.text, tr) || tr(K(err.outcome === 'unsupported' ? 'pcOld' : err.outcome === 'quota' ? 'quota' : err.outcome === 'refused' ? 'refused' : 'runFailed'), { name: c.name });
    return { text, retry: false };
  }
  const ai = c.r.self.ai;
  if (!ai || ai.outcome === 'later') return undefined;
  if (ai.outcome === 'quota') {
    const at = Date.parse(ai.resets_at ?? '');
    return { text: Number.isFinite(at) && at > c.now ? tr(K('quotaAt'), { t: untilWord(at, c.now, tr) }) : tr(K('quota')), retry: false };
  }
  if (ai.outcome === 'unsupported') return { text: tr(K('pcOld')), retry: false };
  return { text: coreSaid(ai.card_text, tr) || tr(K('failed')), retry: true };
}

function viewOf(c: InCtx, tr: Tr): InView {
  const { r, name, pc } = c;
  const web = isWeb(r.peer);
  const K = (k: string) => `ask.in.${(web && WEB[k]) || k}`;
  const f = r.f;
  const take = r.self.take;
  const tap = r.self.tap;
  const state = f.state ?? 'sent';
  const tier: Tier = c.tier;
  const v: InView = { kind: 'new', glance: true, list: { right: '', items: [] }, links: 'brief', rows: [], composer: false, menu: [], decide: decideOf(f), decided: decidedOf(f), box: null };
  const B = (act: Act, key: string, o: { primary?: boolean; danger?: boolean; opts?: Record<string, unknown> } = {}): Btn => ({ act, label: tr(K(key), { name, ...o.opts }), ...(o.primary ? { primary: true } : {}), ...(o.danger ? { danger: true } : {}) });
  const four = (): Btn[][] => [[B('accept', 'accept', { primary: true }), B('discuss', 'discuss')], [B('ignore', 'ignore'), B('decline', 'decline')]];
  const cost = r.self.cost ? tr(K('cost'), { x: r.self.cost.cost_usd.toFixed(2) }) : undefined;
  const trouble = troubleOf(c, tr);
  const revisedBy = (() => {
    const last = f.versions[f.versions.length - 1];
    return f.version > 1 && last && (last.source_account ?? last.from_account) === r.peer && (r.self.seen_version ?? 1) < f.version;
  })();
  if (revisedBy && !isFinal(state)) v.banner = tr(K('revisedBanner'), { name, n: f.version });
  const project = take?.project ?? (s(f.accept?.project) || r.self.project) ?? null;
  const pickNames = () =>
    take?.projects?.length
      ? take.projects.map((p) => ({ name: p.name, ...(c.pcNames?.[p.device_id] ? { device: c.pcNames[p.device_id] } : {}), ...(p.folder ? { folder: p.folder } : {}), ...(p.id ? { id: p.id } : {}) }))
      : (c.projects ?? []).map((n) => ({ name: n }));
  // The line carried when the computer is waiting on me (waiting for accept, project, or delivery)
  const noteOf = () => (take?.note && ['wait_accept', 'wait_project', 'wait_deliver'].includes(take.step) ? [coreSaid(take.note, tr)] : []);
  // I tapped "Start in X" and the computer has not replied: switch to "Started in X" at once (a result right away)
  const starting = (): boolean => {
    if (tap?.what !== 'start_in') return false;
    v.kind = 'starting';
    v.block = pc === 'awake' ? { orange: false, spin: true, title: tr(K('startingIn'), { project: tap.project ?? '' }), lines: [] } : { orange: false, title: tr(K('pcAsleepStart')), lines: [] };
    v.box = { line3: v.block.title, urgent: false, ...(pc === 'awake' ? { spinning: true } : {}) };
    return true;
  };
  // Not sure which project to start in, waiting for me to choose (possible before or after accepting)
  const where = (putOff: boolean): boolean => {
    if (take?.step !== 'wait_project' || tap?.what === 'put_off') return false;
    const names = pickNames();
    v.kind = 'where';
    v.block = { orange: true, title: tr(K('whereTitle')), lines: [tr(K('whereBody')), ...noteOf()] };
    v.pick = { options: names, chosen: take.project ?? names[0]?.name ?? null, putOff };
    v.list.items = [];
    v.composer = false;
    v.box = { line3: tr(K('whereTitle')), urgent: true, button: tr(K('goPick')) };
    return true;
  };
  // Stops and waits for my tap (the daily limit also goes through it)
  const paused = (beforeAccept = false): boolean => {
    if (take?.step !== 'paused' || tap?.what === 'continue_in_task') return false;
    v.kind = 'paused';
    v.block = { orange: true, title: tr(K('pausedTitle')), lines: take.note ? [coreSaid(take.note, tr)] : [] };
    // Stopped before accepting: can also decline directly
    v.rows = beforeAccept ? [[B('continue', 'goOn', { primary: true })], [B('decline', 'decline')]] : [[B('continue', 'goOn', { primary: true })]];
    v.composer = false;
    v.box = { line3: tr(K('pausedTitle')), urgent: true, button: tr(K('go')) };
    return true;
  };

  // ---------------------------------------------------------------- concluded
  if (isFinal(state)) {
    const items = itemViews(c, tr, { numbered: false });
    v.links = state === 'declined' || !f.accept ? 'brief' : 'all';
    v.cost = cost;
    v.list = { right: tr(K('doneN'), { i: doneCount(items), n: items.length }), items };
    // Done: the list follows right under the first block, and the highlights are in "Full brief"
    if (state === 'accepted' || state === 'accepted_partial') v.glance = false;
    if (state === 'accepted') {
      v.kind = 'taken';
      v.block = { orange: false, title: tr(K('takenTitle'), { name }), lines: [tr(K('takenBody'))] };
      v.after = tr(K('takenNote'), { name });
    } else if (state === 'accepted_partial') {
      v.kind = 'partial';
      const kept = items.filter((x) => x.mark !== 'moved').length;
      const moved = items.length - kept;
      v.list.right = tr(K('takenN'), { n: kept });
      v.block = { orange: false, title: tr(K('partTitle'), { name, n: kept }), lines: [tr(K('partBody'), { m: moved })] };
      if (f.spinoff_ask_id) v.block.spinoff = { ask_id: f.spinoff_ask_id, title: s(f.fields.title), line: tr(K('doingLine'), { name }), total: moved };
    } else if (state === 'cancelled') {
      v.kind = 'cancelled';
      // Cancelled before accepting: no task was ever opened, do not write "task stopped"
      v.block = { orange: false, title: tr(K('cancelledTitle'), { name }), lines: [tr(K(f.accept ? 'cancelledBody' : 'cancelledBefore'))] };
      if (!f.accept) v.list = { right: tr(K('countN'), { n: f.items.length }), items: itemViews(c, tr, { numbered: true }) };
    } else if (state === 'given_up') {
      v.kind = 'stopped';
      v.block = { orange: false, title: tr(K('stoppedTitle')), lines: [tr(K('stoppedBody'))] };
    } else {
      v.kind = 'declined';
      v.block = { orange: false, title: tr(K('declinedTitle')), lines: [], ...(f.decline?.reason ? { quote: f.decline.reason } : {}) };
      v.list = { right: tr(K('countN'), { n: f.items.length }), items: itemViews(c, tr, { numbered: true }) };
    }
    return v;
  }

  // ---------------------------------------------------------------- handed over, waiting for the other side to review
  // From the web: on my side it counts as done, nobody reviews, and the top box is closed
  const webDone = (): InView => {
    v.kind = 'web_done';
    v.glance = false;
    v.block = { orange: false, title: tr(K('webSentTitle'), { name }), lines: [tr(K('webSentBody'), { name })] };
    v.rows = [[B('tellWeb', 'webDeliver', { primary: true })]];
    v.composer = false;
    v.box = null;
    return v;
  };
  if (state === 'delivered') {
    v.glance = false;
    const items = itemViews(c, tr, { numbered: false });
    v.list = { right: tr(K('doneN'), { i: doneCount(items), n: items.length }), items };
    v.links = 'all';
    v.cost = cost;
    v.composer = true;
    v.menu = ['profile'];
    if (web) return webDone();
    const again = deliverCount(f) > 1;
    if (f.delivered_by_clone) {
      v.kind = 'clone_delivered';
      v.block = {
        orange: false,
        title: again ? tr(K('cloneResent'), { name }) : tr(K('cloneDoneTitle'), { name }),
        lines: [tr(K('cloneDoneBody'), { name })],
        ...(f.taker_seen_ok ? { smallDone: tr(K('seen')) } : { small: B('seenOk', 'seenOk') }),
      };
      v.box = { line3: tr(K('cloneDelivered')), urgent: false };
    } else {
      v.kind = again ? 'resent' : 'delivered';
      v.block = again ? { orange: false, title: tr(K('resentTitle'), { name }), lines: [tr(K('resentBody'), { name })] } : { orange: false, title: tr(K('sentTitle2'), { name }), lines: [tr(K('sentBody2'), { name })] };
      v.box = { line3: tr(K('waitReview'), { name }), urgent: false };
    }
    return v;
  }

  // ---------------------------------------------------------------- in progress
  if (state === 'working') {
    v.links = 'all';
    v.cost = cost;
    v.menu = ['giveup', 'profile'];
    const rework = f.mark; // 'awaiting_evidence' | 'rejected' | null
    const kind = rework === 'awaiting_evidence' ? 'evidence' : rework === 'rejected' ? 'reject' : null;
    // Checking, changing: the computer says it is changing (if I tapped "Stop changing" it does not count); or I just tapped "Go check / Go change" or "Needs changes" and the computer has not replied. Every tier waits for my tap
    const reworking = (take?.step === 'reworking' && tap?.what !== 'stop_rework') || tap?.what === 'rework';
    const items = itemViews(c, tr, { numbered: false, ...(reworking && kind ? { reworkKind: kind } : {}) });
    // After finishing (waiting for me to deliver, handed over, still changing, sent back, needs checking) do not show the brief highlights card, the list follows right under the first block
    if (kind || reworking || take?.step === 'wait_deliver' || tap?.what === 'deliver') v.glance = false;
    const n = items.length;
    const i = doneCount(items);
    const reviewNote = s(f.review?.body.note);
    const need = (f.review?.body.items as Record<string, any>[] | undefined)?.filter((x) => x?.verdict === (kind === 'evidence' ? 'need_proof' : 'not_done')) ?? [];
    const what = coreSaid(s(need[0]?.note), tr) || (need[0] ? s(f.items.find((x) => x.item_id === need[0].item_id)?.text) : '');
    v.list = { right: pc === 'asleep' ? tr(K('pcAsleepDone'), { i, n }) : tr(K('doing'), { i, n }), items };
    // No computer: I am doing it myself, do not write "your clone is on it"
    if (pc === 'none') v.list.right = tr(K('doneN'), { i, n });
    v.composer = true;
    const progress = { done: i, total: n };
    const checks = take?.checks ?? [];
    if (trouble) v.trouble = trouble;

    if (paused()) return v;
    // First look at the "Start in X" I just tapped, then at whether it waits on me to choose a project (tapping the other way round does nothing)
    if (starting()) return v;
    if (where(false)) return v;

    // I just tapped "Deliver" or "Redeliver" and the computer has not replied: awake writes handed over; asleep or not sent writes "Computer asleep, will deliver when it wakes" (a result right away, no false words)
    if (tap?.what === 'deliver') {
      v.list.right = tr(K('doneN'), { i, n });
      if (web) return webDone();
      const wait = pc !== 'awake' || !tap.sent;
      v.kind = wait ? 'deliver_wait' : 'delivering';
      v.block = wait ? { orange: false, title: tr(K('pcAsleepDeliver')), lines: [] } : { orange: false, title: tr(K('sentTitle2'), { name }), lines: [tr(K('sentBody2'), { name })] };
      v.list.right = tr(K('doneN'), { i, n });
      v.composer = !wait;
      v.box = { line3: wait ? tr(K('pcAsleepDeliver')) : tr(K('waitReview'), { name }), urgent: false };
      return v;
    }

    // After "Needs changes", the computer is changing as I said (no return from the other side): "Deliver" no longer appears
    if (reworking && !kind) {
      const asleep = pc !== 'awake';
      v.kind = 'more_fixing';
      v.block = { orange: false, spin: !asleep, title: asleep ? tr(K('pcAsleepFix')) : tr(K('fixingTitle')), lines: tap?.text ? [tr(K('moreBody'))] : [], ...(tap?.text ? { quote: tap.text } : {}), tail: [tr(K('fixingAfter'), { name })] };
      if (tier === 'me' && take?.step === 'reworking') v.block.small = B('stopRework', 'stopRework');
      v.list.right = tr(K('doneN'), { i, n });
      v.box = { line3: tr(K('fixing')), urgent: false, ...(asleep ? {} : { spinning: true }) };
      return v;
    }

    const unsure = checks.filter((x) => x.verdict !== 'ok').length;
    // Done, stops and waits for me ("Do it myself" every time; other tiers only stop when unsure, unable, or blocked by the outbound check)
    if (take?.step === 'wait_deliver' && (tier === 'me' || web || unsure > 0 || take.held)) {
      v.composer = false;
      if (kind && unsure > 0) {
        v.kind = 'cant';
        v.block = { orange: true, title: tr(K(kind === 'evidence' ? 'cantTitle' : 'cantFixTitle')), lines: [coreSaid(checks.find((x) => x.verdict !== 'ok')?.note, tr) ?? '', tr(K('cantAsk'), { name })].filter(Boolean) };
        v.list.right = tr(K('doneN'), { i, n });
        v.rows = [[B('tellCannot', 'tellThem', { primary: true })], [B('deliverAsIs', 'deliverAnyway')]];
        v.box = { line3: tr(K(kind === 'evidence' ? 'cantTitle' : 'cantFixTitle')), urgent: true, button: tr(K('go')) };
      } else if (kind) {
        v.kind = 'redo_ready';
        const done = kind === 'evidence' ? 'checkedTitle' : 'fixedTitle';
        v.block = { orange: true, title: tr(K(done)), lines: [tr(K('tapToSend'), { name })] };
        v.list.right = tr(K('doneN'), { i, n });
        v.rows = [[B('redeliver', 'redeliver', { primary: true })], [B('more', 'more')]];
        v.box = { line3: tr(K(kind === 'evidence' ? 'checkedWait' : 'fixedWait')), urgent: true, button: tr(K('go')), progress };
      } else if (unsure > 0) {
        v.kind = 'unsure';
        v.block = { orange: true, title: tr(K('unsureTitle'), { m: n - unsure, n: unsure }), lines: [] };
        v.list.right = tr(K('doneN'), { i, n });
        v.rows = [[B('deliver', 'deliverTo', { primary: true })], [B('more', 'more')]];
        v.box = { line3: tr(K('unsureTitle'), { m: n - unsure, n: unsure }), urgent: true, button: tr(K('go')), progress };
      } else {
        v.kind = 'wait_deliver';
        // If the computer did not bring an item-by-item comparison, do not write "checked item by item"
        v.block = { orange: true, title: tr(K('doneTitle'), { name }), lines: [tr(K(checks.length ? 'doneBody' : 'doneBodyNoCheck'), { n, name }), ...noteOf()] };
        v.list.right = tr(K('doneN'), { i, n });
        v.rows = [[B('deliver', 'deliverTo', { primary: true })], [B('more', 'more')]];
        v.box = { line3: tr(K('doneTitle'), { name }), urgent: true, button: tr(K('go')), progress };
      }
      // What was handed over: the overall note goes in the top block, and what the clone decided for me gets a block of its own
      const d = take.delivery;
      const decisions = (d?.decisions ?? []).map((x) => ({ text: withMeaning(r.self.gloss, s(x.text), tr), ...(s(x.chose) ? { chose: withMeaning(r.self.gloss, s(x.chose), tr) } : {}) })).filter((x) => x.text);
      if (d?.summary && v.block) v.block.did = withMeaning(r.self.gloss, d.summary, tr);
      if (decisions.length) v.sending = { decisions };
      // The clone could have delivered directly but stopped to be safe: write one line why, then which item and which file blocked it
      const why = HELD[take.held ?? ''];
      if (why && v.block) v.block.tail = [...(v.block.tail ?? []), tr(K(why), { name, what: lookedAt(c, tr) })];
      const at = heldWhere(c, tr);
      if (at && v.block) v.block.tail = [...(v.block.tail ?? []), at];
      // Password-like content matters most: lifted into the title, the whole block turns red, and tapping "Deliver" asks one line first (it used to be one plain line in the third paragraph, and a swipe delivered it)
      if (take.held === 'looks_like_secret' && v.block) {
        const was = v.block;
        v.block = { orange: true, alert: true, title: tr(K('secretTitle')), lines: [at ?? '', tr(K('secretBody'), { name })].filter(Boolean), tail: [v.kind === 'wait_deliver' ? '' : was.title, ...was.lines].filter(Boolean), ...(was.did ? { did: was.did } : {}) };
        v.ask = { title: tr(K('secretAsk'), { name }), body: [at, tr(K('secretBody'), { name })].filter(Boolean).join('\n') };
        if (v.box) v.box.line3 = tr(K('secretTitle'));
      }
      return v;
    }

    // The other side asked me to check or sent it back and I have not tapped yet: every tier waits for my tap
    if (kind && !reworking) {
      v.kind = kind === 'evidence' ? 'evidence' : 'rejected';
      v.composer = false;
      const cnt = Math.max(need.length, 1);
      // No computer: the clone cannot check or change; I fix it myself and tick item by item before delivering
      const byHand = pc === 'none' && !take?.delivery;
      if (kind === 'evidence') {
        v.block = { orange: true, title: tr(K('checkTitle'), { name, n: cnt }), lines: [tr(K('checkBody'))] };
        v.list.right = tr(K('checkHead'), { n: cnt });
        v.rows = [[byHand ? B('deliverByHand', 'deliverTo', { primary: true }) : B('goCheck', 'goCheck', { primary: true })]];
        v.box = { line3: tr(K('checkTitle'), { name, n: cnt }), urgent: true, button: tr(K('go')) };
      } else {
        v.block = { orange: true, title: tr(K('backTitle'), { name, n: cnt }), lines: reviewNote ? [tr(K('theySaid'), { name })] : [], ...(reviewNote ? { quote: reviewNote } : {}) };
        v.list.right = tr(K('doneN'), { i, n });
        v.rows = [[byHand ? B('deliverByHand', 'deliverTo', { primary: true }) : B('goFix', 'goFix', { primary: true })]];
        v.box = { line3: tr(K('backTitle'), { name, n: cnt }), urgent: true, button: tr(K('go')) };
      }
      return v;
    }

    // The clone is checking / changing
    if (kind && reworking) {
      v.kind = kind === 'evidence' ? 'checking' : 'fixing';
      const asleep = pc !== 'awake';
      v.block =
        kind === 'evidence'
          ? { orange: false, spin: !asleep, title: asleep ? tr(K('pcAsleepCheck')) : tr(K('checkingTitle')), lines: [tr(K('checkingBody'), { name, what }), tr(K('checkingAfter'), { name })] }
          : { orange: false, spin: !asleep, title: asleep ? tr(K('pcAsleepFix')) : tr(K('fixingTitle')), lines: reviewNote ? [tr(K('fixingBody'), { name })] : [], ...(reviewNote ? { quote: reviewNote } : {}), tail: [tr(K('fixingAfter'), { name })] };
      // The two tiers where the clone receives: after checking and changing, if each item is verified, redeliver directly, and do not write "delivered after you tap"
      if (tier !== 'me') {
        if (kind === 'evidence') v.block.lines.pop();
        else v.block.tail = [];
      }
      // "Stop changing" is only given when the computer is really changing (if I just tapped and the computer has not replied, there is nothing to stop)
      if (tier === 'me' && take?.step === 'reworking') v.block.small = B('stopRework', 'stopRework');
      v.list.right = tr(K('doneN'), { i, n });
      v.box = { line3: tr(K(kind === 'evidence' ? 'checking' : 'fixing')), urgent: false, ...(asleep ? {} : { spinning: true }) };
      return v;
    }

    // The window wants to ask the other side a line and waits for my nod (only look at words.about)
    const held = heldAsk(c, tr, B);
    if (held) return Object.assign(v, held, { composer: false });
    // The window's question to the other side has been answered, waiting for me to let it continue
    if ((take?.step === 'answered' || take?.answered) && tap?.what !== 'continue_in_task') {
      v.kind = 'work_answered';
      v.block = { orange: true, title: tr(K('workAnsweredTitle'), { name }), lines: [tr(K('workAnsweredBody'), { name })] };
      const said = answerWords(r);
      if (said) v.block.quote = said;
      v.rows = [[B('continue', 'continueBtn', { primary: true })]];
      v.composer = false;
      v.box = { line3: tr(K('answeredTitle'), { name }), urgent: true, button: tr(K('go')), progress };
      return v;
    }

    // Normally working. "Started without waiting for your tap" is only written when the accept was done by the clone (look at the by of ask.accept)
    const acceptBy = [...f.steps].reverse().find((x) => x.type === 'ask.accept' && !x.skipped)?.by;
    v.kind = take?.untapped || acceptBy === 'clone' ? 'untapped' : 'working';
    // Accepted, the computer is asleep and has not started (incoming spec section 7)
    const notYet = !take || ['new', 'reading', 'asking', 'ask_held', 'wait_accept', 'discussing', 'discuss', 'discussed', 'answered', 'starting'].includes(take.step);
    if (pc === 'asleep' && notYet && i === 0) v.block = { orange: false, title: tr(K('pcAsleepStart')), lines: [] };
    if (v.kind === 'untapped') v.block = { orange: false, title: tr(K('untappedTitle')), lines: [tr(K('untappedBody'), { name })], small: B('giveup', 'giveupBtn') };
    // Say the reason for not starting as the computer gave it (take.error; during the two-person device test only "did not start" was written for a read-only folder)
    if (take?.step === 'start_failed') v.trouble = { text: tr(K(START_FAILED[take.error ?? ''] ?? 'startFailed')), retry: take.error !== 'not_trusted' };
    else if (pc === 'none') v.trouble = { text: tr(K('noPcDo'), { name }), retry: false };
    // A person without a computer delivers themselves; if the computer prepared the copy to deliver, never go down this path
    if (pc === 'none' && !take?.delivery) v.rows = [[B('deliverByHand', 'deliverTo', { primary: true })]];
    v.box = { line3: pc === 'asleep' ? tr(K('pcAsleepDoing')) : undefined, urgent: false, progress };
    v.boxLine1 = tr(K('doingLine'), { name });
    return v;
  }

  // ---------------------------------------------------------------- not started yet
  v.glance = true;
  v.list = { right: tr(K('countN'), { n: f.items.length }), items: itemViews(c, tr, { numbered: true }) };
  // I tapped and the computer has not replied: first lay it out as I tapped (a result right away); once the computer has replied to my tap it is cleared
  // "Sent" is noted separately (said_base): after sending, tapping "Say a line" to replace it still waits for the other side's reply
  const said = tap?.what === 'sent' || (r.self.said_base !== undefined && !['answered'].includes(take?.step ?? ''));
  const step = tap?.what === 'discuss' ? 'discussing' : said && ['new', 'discuss', 'discussing', 'discussed', undefined].includes(take?.step) ? 'discussed' : take?.step;
  const mm = take?.mismatches ?? [];
  const ignored = isIgnored(r, c.heardAt);
  const projectLine = { name: project, canChange: true };
  if (trouble) v.trouble = trouble;

  if (!ignored && paused(true)) return v;
  if (!ignored && starting()) return v;
  // Not sure which project to start in (third tier, or unsure when accepting)
  if (!ignored && where(true)) return v;

  // Third tier: after reading, finds a mismatch, the clone goes to ask itself and does not start yet
  if (tier === 'receive_work' && (step === 'asking' || step === 'ask_held') && mm.length && take?.words?.about !== 'question') {
    v.kind = 'asking3';
    v.block = { orange: false, title: tr(K('askingTitle'), { n: mm.length, name }), lines: [tr(K('askingBody'), { name })], small: B('giveup', 'giveupBtn') };
    v.places = { head: tr(K('askedHead'), { n: mm.length }), right: '', list: mm, withMine: true };
    const asked = mm.find((x) => x.question)?.question;
    if (asked) v.asked = withMeaning(r.self.gloss, asked, tr);
    v.aiNote = true;
    v.composer = true;
    v.menu = ['profile'];
    v.box = { line3: tr(K('askingThem'), { name }), urgent: false, spinning: true };
    return v;
  }

  // The clone (or window) has written a line to ask the other side and waits for my nod
  const held = heldAsk(c, tr, B);
  if (held && !ignored) return Object.assign(v, held, { project: projectLine });

  // "Clone receives": the clone is checking with the other side (also written when the quota is used up or reading failed)
  if (tier !== 'me' && !ignored && (step === 'reading' || step === 'asking' || step === 'ask_held')) {
    v.kind = 'talking';
    v.block = { orange: false, title: tr(K('talkingTitle'), { name }), lines: [tr(K('talkingBody'))] };
    if (mm.length) v.places = { head: tr(K('askedHead'), { n: mm.length }), right: '', list: mm, withMine: false };
    const asked = mm.find((x) => x.question)?.question;
    if (asked) v.asked = withMeaning(r.self.gloss, asked, tr);
    v.aiNote = !!v.asked;
    v.rows = four();
    v.project = projectLine;
    v.box = { line3: trouble?.text ?? tr(K('clarifying')), urgent: false, ...(trouble ? {} : { spinning: true }) };
    return v;
  }

  // Discuss the request: the clone is reading
  if (step === 'discussing') {
    v.kind = 'reading';
    const t = pc === 'asleep' ? tr(K('pcAsleepRead')) : pc === 'none' ? tr(K('noPcRead')) : tr(K('readingTitle'));
    const spin = pc === 'awake' && !trouble;
    v.block = { orange: false, spin, title: t, lines: [] };
    v.rows = four();
    v.project = projectLine;
    v.box = { line3: trouble?.text ?? t, urgent: false, ...(spin ? { spinning: true } : {}) };
    return v;
  }

  // Discuss the request: done reading
  if (step === 'discuss') {
    // The drafted message: keep the last one (drafting the "say a line" one does not replace it); if I tapped "Change it" and the computer has not drafted yet, spin
    const w = wordsIn(take, 'discuss');
    const busy = (tap?.what === 'words' && tap.about === 'discuss') || (!!w && w.text === undefined);
    const text = r.self.take_words?.discuss ?? w?.text ?? null;
    v.project = projectLine;
    if (mm.length) {
      v.kind = 'differ';
      v.block = { orange: true, title: tr(K('differTitle'), { n: mm.length }), lines: [tr(K('differBody'))] };
      v.places = { head: tr(K('differHead')), right: tr(K('placesN'), { n: mm.length }), list: mm, withMine: true };
      v.words = { head: tr(K('draftHead'), { name }), text: busy ? null : text, ...meant(r, busy ? null : text), note: tr(K('draftNote')), busy };
      v.rows = [[B('sendWords', 'sendTo', { primary: true })], [B('acceptDirect', 'acceptDirect'), B('decline', 'decline')]];
      v.glance = false;
      v.list.items = [];
      v.box = { line3: tr(K('differTitle'), { n: mm.length }), urgent: true, button: tr(K('go')) };
    } else {
      v.kind = 'all_fit';
      v.block = { orange: true, title: tr(K('allFitTitle')), lines: [tr(K('allFitBody'), { name })] };
      v.composer = true;
      v.rows = [[B('decline', 'decline'), B('accept', 'accept', { primary: true })]];
      v.box = { line3: tr(K('allFitTitle')), urgent: true, button: tr(K('go')) };
    }
    return v;
  }

  // My words were sent, waiting for the other side to reply
  if (step === 'discussed') {
    v.kind = 'discussed';
    v.block = { orange: false, title: tr(K('sentTitle'), { name }), lines: [tr(K('sentBody'), { name })], small: B('acceptDirect', 'notWait') };
    if (mm.length) v.places = { head: tr(K('saidHead'), { n: mm.length }), right: '', list: mm, withMine: true };
    v.composer = true;
    v.project = projectLine;
    v.box = { line3: tr(K('waitAnswer'), { name }), urgent: false };
    return v;
  }

  // The other side replied: always this screen (the computer has already cleared the old mismatch and the draft); the original words are taken by answer_msg_id
  if (step === 'answered') {
    v.kind = 'answered';
    const said = answerWords(r);
    v.block = { orange: true, title: tr(K('answeredTitle'), { name }), lines: [], ...(said ? { quote: said } : {}), ...(f.version > 1 ? { tail: [tr(K('revisedTo'), { n: f.version })] } : {}) };
    v.banner = undefined;
    v.list.items = itemViews(c, tr, { numbered: true }).map((x) => withChange(x, f, tr));
    v.rows = four();
    v.project = projectLine;
    v.box = { line3: tr(K('answeredTitle'), { name }), urgent: true, button: tr(K('go')) };
    return v;
  }

  // Ignored, opened from "Ignored"
  if (ignored) {
    v.kind = 'ignored_open';
    const at = r.self.ignored_at ?? f.last_event_at ?? c.now;
    v.block = { orange: false, title: tr(K('ignoredTitle')), lines: [tr(K('ignoredBody'), { t: whenWord(at, c.now, tr), name })] };
    v.rows = [[B('accept', 'accept', { primary: true })], [B('discuss', 'discuss'), B('decline', 'decline')]];
    v.project = projectLine;
    v.trouble = undefined;
    v.box = null;
    return v;
  }

  // The item arrived (first look at "Do it myself"; for "Clone receives", only when the two clones really checked and the computer says it matched, write "Checked, below is the matched version")
  const cloneDone = tier !== 'me' && take?.step === 'wait_accept' && aiTalkCount(f) > 0 && !mm.length;
  v.kind = cloneDone ? 'new_clone' : 'new';
  v.block = { orange: true, title: tr(K('newTitle'), { name }), lines: [tr(K(cloneDone ? 'newBodyClone' : 'newBody'), { name }), ...noteOf()] };
  v.rows = four();
  v.project = projectLine;
  // No computer: write a line at every tier (technical plan 4.6: a person with only a phone can also accept and deliver manually); the clone should have read but did not, the computer is asleep
  if (!v.trouble) {
    if (pc === 'none') v.trouble = { text: tr(K('noPcRead')), retry: false };
    else if (tier !== 'me' && !cloneDone && pc === 'asleep') v.trouble = { text: tr(K('pcAsleepRead')), retry: false };
  }
  if (step === 'read_failed') v.trouble = { text: tr(K('failed')), retry: true };
  v.box = { line3: tr(K('waitAccept')), urgent: true, button: tr(K('go')) };
  return v;
}

/** A path written into a sentence: do not break the line after "~/"; when several are written together, a long one omits the middle levels keeping the beginning and the file name, otherwise three would fill a screen. With only one, write it in full */
function pathIn(path: string, several: boolean): string {
  let x = path;
  const at = path.split('/');
  if (several && path.length > 56 && at.length > 3) {
    const last = at[at.length - 1]!;
    const name = last.length > 36 ? `${last.slice(0, 20)}…${last.slice(-12)}` : last;
    let n = 1;
    while (n < at.length - 2 && `${at.slice(0, n + 1).join('/')}/…/${name}`.length <= 56) n++;
    x = `${at.slice(0, n).join('/')}/…/${name}`;
  }
  return x.replace(/^~\//, '~/\u2060');
}
/** For an item that started without waiting for my tap, which ones outside the project the window looked at: write the first three, and a count for more */
function lookedAt(c: InCtx, tr: Tr): string {
  const names = (c.r.self.take?.held_at ?? []).filter((x) => x.where === 'outside' && x.name).map((x) => x.name!);
  const what = names.slice(0, 3).map((x) => pathIn(x, names.length > 1)).join(tr(K('listSep')));
  return names.length > 3 ? tr(K('heldLookedMore'), { what, n: names.length }) : what;
}

/** Where the outbound check blocked (item 8): "Blocked: item 2, file a.ts"; the password text itself is not carried */
function heldWhere(c: InCtx, tr: Tr): string | null {
  const at = (c.r.self.take?.held_at ?? []).filter((x) => x.where !== 'outside');
  if (!at.length) return null;
  const items = c.r.f.items;
  const parts = at.map((x) => {
    if (x.where === 'item') {
      const n = items.findIndex((it) => it.item_id === x.item_id);
      // The list is no longer ordered by the original number; write the text of which item it is
      return n >= 0 ? tr('ask.quote', { x: String(items[n].text ?? '') }) : tr(K('heldSomeItem'));
    }
    if (x.where === 'file') return tr(K('heldFile'), { name: x.name ?? '' });
    if (x.where === 'decision') return tr(K('heldDecision'));
    return tr(K('heldSummary'));
  });
  return tr(K('heldWhere'), { what: [...new Set(parts)].join(tr(K('listSep'))) });
}

/** Why it was not delivered directly (held in protocol-people section 6): person_delivers (I do it myself) and not_all_done (the unsure screen) are not written separately */
const HELD: Record<string, string> = {
  clone_may_not_send: 'heldOff',
  evidence_outside_workspace: 'heldOutside',
  looks_like_secret: 'heldSecret',
  old_version: 'heldOld',
  not_contact: 'heldNotContact',
  too_big: 'heldBig',
  absolute_path: 'heldPath',
  looked_outside: 'heldLooked',
  not_their_language: 'heldTongue',
  // With a screenshot attached (batch 5, section 3): the text in an image cannot be checked for passwords, so the two tiers where the clone would deliver directly also stop first and wait for me to look
  has_pictures: 'heldPictures',
};

/** The meaning line below the drafted message; none if it is already in my language */
const meant = (r: AskRec, text: string | null | undefined): { meaning?: string } => {
  const m = meaningOf(r.self.gloss, text);
  return m ? { meaning: m } : {};
};

/** The line to ask the other side is written and waits for my nod (look only at words.about=question, not step): orange, that line, "Send to {name}",
 * with a light "Do not ask" in the block (the window wanted to ask, I think it need not); once I tap "Send to" or "Do not ask" and the computer has not replied, it no longer hangs */
function heldAsk(c: InCtx, tr: Tr, B: (act: Act, key: string, o?: { primary?: boolean }) => Btn): Partial<InView> | null {
  const take = c.r.self.take;
  const tap = c.r.self.tap;
  // The question in the computer's copy; the one kept when I have the clone draft something else (item 14)
  const q = take?.words?.about === 'question' ? take.words : c.r.self.take_q;
  if (!q || tap?.what === 'send_question' || tap?.what === 'drop_question') return null;
  const busy = (tap?.what === 'words' && tap.about === 'question') || q.text === undefined;
  return {
    kind: 'ask_held',
    block: { orange: true, title: tr(K('askHeldTitle'), { name: c.name }), lines: [tr(K('askHeldBody'))], small: B('dropQuestion', 'dropQuestion') },
    words: { head: tr(K('askHeldHead'), { name: c.name }), text: busy ? null : (q.text ?? null), ...meant(c.r, busy ? null : q.text), note: tr(K('draftNote')), busy },
    rows: [[B('sendQuestion', 'sendTo', { primary: true })]],
    box: { line3: tr(K('askHeldTitle'), { name: c.name }), urgent: true, button: tr(K('go')) },
  };
}

/** The other side's reply line (item 2): taken by answer_msg_id; if not found, look for the last line they said themselves about this item */
export function answerWords(r: AskRec): string | null {
  const id = r.self.take?.answer_msg_id;
  const textOf = (b: Record<string, any>) => s(b.text) || s(b.answer) || s(b.note);
  const hit = id ? r.events.find((e) => e.msg_id === id) : undefined;
  if (hit && textOf(hit.body)) return textOf(hit.body);
  const ans = [...r.f.questions].reverse().find((q) => q.answer && q.answer.who === 'sender' && q.answer.by !== 'clone');
  if (ans?.answer?.text) return ans.answer.text;
  const last = [...r.events].reverse().find((e) => e.from_account === r.peer && e.body.by !== 'clone' && textOf(e.body) && e.body.type !== 'ask.brief');
  return last ? textOf(last.body) : null;
}

/** The orange line under a changed item: "Changed in version N: it used to say ..." */
function withChange(x: ItemView, f: Folded, tr: Tr): ItemView {
  const last = f.versions[f.versions.length - 1];
  const ch = last?.changes.find((c) => c.item_id === x.item_id && c.to !== null);
  if (!ch || f.version < 2) return x;
  return { ...x, note: { text: ch.from === null ? tr(K('addedIn'), { n: f.version }) : tr(K('changedWas'), { n: f.version, was: ch.from }), orange: true } };
}

// ================================================================ the row in the box at the top of the conversation (contact-chat spec 2.2, which writes the project)
export function boxRowOf(c: InCtx, v: InView, tr: Tr): AskBoxRow | null {
  if (!v.box || isIgnored(c.r, c.heardAt)) return null;
  const f = c.r.f;
  const project = c.r.self.take?.project ?? (s(f.accept?.project) || c.r.self.project) ?? null;
  const base = v.boxLine1 ?? glanceLine(f, c.name, c.now, tr, false);
  return {
    ask_id: c.r.ask_id,
    line1: project ? tr(K('withProject'), { project, line: base }) : base,
    title: s(f.fields.title),
    ...(v.box.line3 ? { line3: v.box.line3 } : {}),
    urgent: v.box.urgent,
    ...(v.box.button ? { button: v.box.button } : {}),
    ...(v.box.progress ? { progress: v.box.progress } : {}),
    ...(v.box.spinning ? { spinning: true } : {}),
    at: f.last_event_at ?? 0,
  };
}

/** What needs me to decide and should go in home "Needs you" (used by M3c): the kinds that turn the top box orange */
export const needsMe = (v: InView) => !!v.box?.urgent;

/** On the right of the row "The task on the computer for this item": which project it is opened in */
export const projectOf = (r: AskRec): string | null => r.self.take?.project ?? (s(r.f.accept?.project) || r.self.project) ?? null;

/** On the right of "All exchanges", "Clones matched {N} lines": questions, answers, restatements */
export const aiTalkCount = (f: Folded) => f.steps.filter((x) => !x.skipped && ['ask.question', 'ask.answer', 'ask.ack', 'ask.escalate'].includes(x.type) && x.by === 'clone').length;

/** State of not started yet */
export const beforeWork = (s0: AskState | null) => !s0 || BEFORE.includes(s0);
