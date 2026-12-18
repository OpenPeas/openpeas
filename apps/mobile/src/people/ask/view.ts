// What text a matter shows in each place: the row in the box at the top of the chat, each block of the opened page,
// the full brief, all exchanges, and the small text under that sentence. Pure functions, no UI, tested in Node (view.test.ts); the UI only lays it out.
// Always called "your clone" and "{name}'s clone"; never says how long it has been waiting; never shows "evidence", "not tested" or "can't tell".
import { shortProject } from '../../ui/fmt.ts';
import type { QuestionPart } from '../../sync/ledger.ts';
import type { AskBoxRow } from '../askBox.ts';
import type { ChatMsg } from '../repo.ts';
import type { AskRec } from './book.ts';
import { meaningOf, withMeaning } from './gloss.ts';
import { coreSaid } from './coreSaid.ts';
import { draftTitle, fixOf, leftOf } from './drafts.ts';
import { isFinal, speakerOf, type Folded, type Item, type Question, type Version } from './fold.ts';
import type { Brief, Change, Draft, DraftAnswer, DraftQuestion, SaidRead, Trouble } from './types.ts';

export type Tr = (key: string, opts?: Record<string, unknown>) => string;
export type ViewOpts = {
  tr: Tr;
  now: number;
  /** What an account is called (nickname first) */
  nameOf: (account: string) => string;
  /** The other side cannot receive my messages now */
  unreachable?: (account: string) => boolean;
  /** Whether that computer is awake; when it is unknown which one, whether any is awake */
  awake?: (pc?: string) => boolean;
};

// ---------------------------------------------------------------- days and times
const pad = (n: number) => String(n).padStart(2, '0');
export const clockOf = (ms: number) => `${pad(new Date(ms).getHours())}:${pad(new Date(ms).getMinutes())}`;
const dayStart = (ms: number) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
const daysBetween = (a: number, b: number) => Math.round((dayStart(b) - dayStart(a)) / 86_400_000);
/** Monday is 0 */
const weekday = (ms: number) => (new Date(ms).getDay() + 6) % 7;

/** "due Friday", "due next Monday", "due today"; empty when no deadline is written */
export function dueLabel(iso: unknown, o: Pick<ViewOpts, 'tr' | 'now'>): string | undefined {
  const at = typeof iso === 'string' ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return undefined;
  const n = daysBetween(o.now, at);
  const left = 6 - weekday(o.now);
  const wd = () => o.tr(`ask.wd${weekday(at)}`);
  const d = new Date(at);
  if (n === 0 || n === 1) return o.tr(n ? 'ask.dueOnTomorrow' : 'ask.dueOnToday');
  const day = n > 1 && n <= left ? wd() : n > left && n <= left + 7 ? o.tr('ask.dNext', { d: wd() }) : o.tr('ask.dDate', { m: d.getMonth() + 1, d: d.getDate() });
  return o.tr('ask.dueOn', { d: day });
}
/** "today 14:04", "yesterday 21:10", "Dec 3 09:15" */
export function whenLabel(ms: number, o: Pick<ViewOpts, 'tr' | 'now'>): string {
  const n = daysBetween(ms, o.now);
  const t = clockOf(ms);
  const d = new Date(ms);
  return n <= 0 ? o.tr('contactChat.today', { t }) : n === 1 ? o.tr('contactChat.yesterday', { t }) : o.tr('contactChat.onDate', { m: d.getMonth() + 1, d: d.getDate(), t });
}
const dot = (xs: (string | undefined | false)[]) => xs.filter(Boolean).join(' · ');
const str = (x: unknown) => (typeof x === 'string' && x.trim() ? x : undefined);
const list = (x: unknown): string[] => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string' && !!v.trim()) : []);

// ---------------------------------------------------------------- the background clone has a problem (CC-229): grey text, not counted as needing my decision
/** look: the problem from "look in the project". If it looked and failed it just stopped and will not look again later: write the computer's own words as is */
export function troubleLine(t: Trouble, o: ViewOpts, look = false): string {
  if (look && t.outcome !== 'unsupported' && t.card_text) return coreSaid(t.card_text, o.tr);
  const at = Date.parse(t.resets_at ?? '');
  if (t.outcome === 'quota') return Number.isFinite(at) && at > o.now ? o.tr(look ? 'ask.quotaLookAt' : 'ask.quotaAt', { t: daysBetween(o.now, at) === 0 ? clockOf(at) : dot([whenOn(at, o), clockOf(at)]).replace(' · ', ' ') }) : o.tr(look ? 'ask.quotaLook' : 'ask.quota');
  // Not done, cannot be done now: if the computer gave its own words, write them as is
  if (canRetry(t) && t.card_text) return coreSaid(t.card_text, o.tr);
  return o.tr(t.outcome === 'failed' || t.outcome === 'refused' ? 'ask.readFailed' : t.outcome === 'unsupported' ? 'ask.pcOld' : 'ask.pcLater');
}
const whenOn = (ms: number, o: ViewOpts) => {
  const d = new Date(ms);
  return daysBetween(o.now, ms) === 1 ? o.tr('ask.dTomorrow') : o.tr('ask.dDate', { m: d.getMonth() + 1, d: d.getDate() });
};

// ---------------------------------------------------------------- the row in the box at the top of the chat
/** Not done, tap to try again */
export const canRetry = (t?: Trouble): boolean => t?.outcome === 'failed' || t?.outcome === 'refused';
/** Not yet dispatched to the computer, or that computer is asleep */
const asleep = (d: Draft, o: ViewOpts) => (!!d.job && !d.job.sent) || (!!o.awake && !o.awake(d.pc));
/** Draft (clone looking, asking me, written, revising). A requirements change after sending does not take its own row and merges into that matter's row */
export function draftRow(d: Draft, o: ViewOpts): AskBoxRow | null {
  if (d.stage === 'sent' || d.stage === 'dropped' || d.revise_of) return null;
  const step = draftStep(d, o);
  const project = shortProject(d.project_name);
  return { ask_id: d.draft_id, line1: dot([project, o.tr('ask.to', { name: o.nameOf(d.to) })]), title: draftTitle(d), at: d.updated_ms, ...step };
}
function draftStep(d: Draft, o: ViewOpts): Pick<AskBoxRow, 'line3' | 'urgent' | 'button' | 'spinning'> {
  if (d.stage === 'asking') return { line3: o.tr('ask.nQuestions', { n: d.questions.length }), urgent: true, button: o.tr('ask.goAnswer') };
  if (d.stage === 'ready') return { line3: o.tr(d.edit && d.changes ? 'ask.changedWait' : 'ask.writtenWait'), urgent: true, button: o.tr('ask.goSee') };
  if (d.trouble) return { line3: troubleLine(d.trouble, o), urgent: false };
  if (asleep(d, o)) return { line3: o.tr(d.stage === 'revising' ? 'ask.pcAsleepChange' : 'ask.pcAsleep'), urgent: false };
  return { line3: o.tr(d.stage === 'looking' ? 'ask.looking' : d.stage === 'writing' ? 'ask.writing' : 'ask.changing'), urgent: false, spinning: true };
}

/** The sentences waiting for me personally: asked by the other side (or his clone), ones my clone cannot answer and passed to me, ones that name me personally; ones the clone is looking up do not count */
export const waitingMe = (r: Pick<AskRec, 'f' | 'self' | 'mine'>): Question[] =>
  askingMe(r).filter((q) => r.self.look?.[q.question_id] !== 'looking');
/** On the reply card: even while the clone is looking it up I can still answer first myself */
export const askingMe = (r: Pick<AskRec, 'f' | 'mine'>): Question[] => r.f.questions.filter((q) => q.who === (r.mine ? 'taker' : 'sender') && !q.answer && (q.escalated || q.to === 'human'));
const lookingUp = (r: Pick<AskRec, 'self' | 'f'>) => r.f.questions.some((q) => !q.answer && r.self.look?.[q.question_id] === 'looking');

/** How many items of the list are done: while in progress go by what he reports; once delivered go by the delivery and what my clone checked */
export function doneCount(r: Pick<AskRec, 'f' | 'self' | 'mine'> & Partial<Pick<AskRec, 'events'>>): { done: number; total: number } {
  return { done: r.f.items.filter((i) => resultOf(r, i.item_id).mark === 'done').length, total: r.f.items.length };
}
export const working = (s: Folded['state']) => s === 'working';
export const beforeWork = (s: Folded['state']) => s === 'sent' || s === 'clarifying' || s === 'awaiting_accept';

/** He delivered again: at the last acceptance did I have him check it properly (cleared) or send it back (redone) */
export function againOf(f: Folded): 'cleared' | 'redone' | null {
  if (f.state !== 'delivered' || !f.review || !f.deliver || f.review.at_ms > f.deliver.at_ms) return null;
  return f.review.body.outcome === 'needs_evidence' ? 'cleared' : f.review.body.outcome === 'reject' ? 'redone' : null;
}
export const deliveredKey = (f: Folded) => ({ cleared: 'ask.clearedWait', redone: 'ask.redoneWait' })[againOf(f) as string] ?? 'ask.deliveredWait';

/** The other side's clone restated an understanding that does not match, and it is not yet dismissed: in the brief or after work started, a new version of the requirements (later than this restatement) dismisses it, and a new restatement counts again. Added in M3c (shared by the home page and the top box) */
export function restateOff(r: Pick<AskRec, 'f' | 'self' | 'mine'>): boolean {
  const rs = r.self.restate;
  const f = r.f;
  const lastV = f.versions[f.versions.length - 1];
  return !!r.mine && rs?.verdict === 'mismatch' && (beforeWork(f.state) || f.state === 'working') && !r.self.known && !(lastV && lastV.at_ms > rs.at);
}
/** A matter I delegated out. No row for: finished ones, ones where "got it" was tapped */
export function askRow(r: AskRec, o: ViewOpts & { waiting?: boolean; revision?: Draft }): AskBoxRow | null {
  const { f, self } = r;
  if (!r.mine || !f.state || self.known || self.ignored) return null;
  if (f.state === 'cancelled') return null;
  const name = o.nameOf(r.peer);
  const project = shortProject(str(self.project) ?? str(f.fields.project_hint));
  const base = { ask_id: r.ask_id, title: str(f.fields.title) ?? '', line1: dot([project, o.tr('ask.youTo', { name })]), at: f.last_event_at ?? 0 };
  // Finished: one line marked at the top of the chat, dismissed once seen, same as the receiving side
  if (f.state === 'accepted' || f.state === 'accepted_partial') return self.done_seen ? null : { ...base, line3: o.tr('ask.boxDoneMine', { name }), urgent: false, done: true, at: f.state_since ?? base.at };
  const go = (line3: string, button: string): AskBoxRow => ({ ...base, line3, urgent: true, button: o.tr(button) });
  const quiet = (line3: string, x: Partial<AskBoxRow> = {}): AskBoxRow => ({ ...base, line3, urgent: false, ...x });
  if (f.state === 'declined') return go(o.tr('ask.notTaken', { name }), 'ask.goSee');
  if (f.state === 'given_up') return go(o.tr('ask.stopped', { name }), 'ask.goSee');
  // Added in M3c: the other side's clone delivers directly and he has not looked himself, so it does not wait on me (also not shown on the home page, end of ask-home-rows 2.2)
  if (f.state === 'delivered') return f.delivered_by_clone && !f.taker_seen_ok ? quiet(o.tr('ask.review.byClone', { name })) : go(o.tr(deliveredKey(f), { name }), 'ask.goCheck');
  const qs = waitingMe(r);
  if (qs.length) return go(askedLine(qs, name, o), 'ask.goReply');
  // Added in M3c: the other side's clone restated an understanding that my clone checked and found mismatching (requirement 17.30 item 30): needs my decision, and the home page shows a card too
  if (restateOff(r)) return go(o.tr('home.ask.restateOff', { name }), 'ask.goSee');
  // Requirements change half done: written in this matter's own row, not taking another row
  if (o.revision) {
    const s = draftStep(o.revision, o);
    return { ...base, ...s };
  }
  if (o.unreachable?.(r.peer)) return quiet(o.tr('contactChat.cantReach', { name }));
  if (self.unsent) return quiet(o.tr('contactChat.failed'));
  if (self.ai) return quiet(troubleLine(self.ai, o));
  if (lookingUp(r)) return quiet(o.tr('ask.lookingUp'));
  if (f.state === 'working') return { ...quiet(stoppedLine(r, o) ?? o.tr('ask.doing', { name })), line1: dot([project, dueLabel(f.fields.due_at, o) ?? (project ? undefined : o.tr('ask.youTo', { name }))]), progress: doneCount(r) };
  if (o.waiting) return quiet(o.tr('contactChat.waiting'));
  return quiet(o.tr(f.state === 'clarifying' ? 'ask.cloneAsking' : 'ask.sentWait', { name }));
}
/**
 * A sentence for when the other side has stopped (CC-411): "Li has stopped and is waiting for Li to decide" "... take a look" "Li is stuck"; none for ones in progress or that never reported.
 * Used by the top box, the matter card in the window, and the matter page. Does not count after I sent it back or took in a new version and he has not reported again (that sentence is about the previous round).
 */
export function stoppedLine(r: Pick<AskRec, 'f' | 'mine' | 'peer'>, o: ViewOpts): string | undefined {
  const { progress: p, review } = r.f;
  if (!r.mine || r.f.state !== 'working' || !p || (review && review.at_ms > p.at_ms)) return undefined;
  return progressWord(p, o.nameOf(r.peer), o);
}
/** Turn the fixed phrases the computer reports into UI text; anything else (a sentence his clone wrote itself, "in progress") returns undefined. Older computers carry no doing, so those two original sentences are recognised. you: the report is about my side (the matter I took in the exchange), and the one waited on is me */
function progressWord(p: { text?: string; doing?: string }, name: string, o: ViewOpts, you = false): string | undefined {
  const k = p.doing ?? { '停下来了，在等本人拍板': 'waits', '停下来了，在等本人看一眼': 'idle', 卡住了: 'stuck', '做完了，本人看过就交': 'ready' }[p.text ?? '']; // zh-ok
  const key = { waits: 'ask.stopWaits', idle: 'ask.stopIdle', stuck: 'ask.stopStuck', ready: 'ask.stopReady' }[k ?? ''];
  return key ? o.tr(you ? `${key}You` : key, { name }) : undefined;
}
/** How the "how it was verified" written by the other side at delivery is shown in the UI (shared by the sending and taking sides, CC-352, CC-235):
 *  if nothing is written or only "not verified" is written, write "don't know yet if it works"; otherwise as written, with "not verified" inside replaced by "not tried" */
export const howChecked = (how: unknown, tr: ViewOpts['tr']): string => saidHow(how) ?? tr('ask.in.unknownHow');
/** The two sentences "not verified" and "not written" the computer fills in for missing text, one per language in six languages (core clone/words_ask.rs) */
const NOT_TESTED = new Set(['not tested', '未確認', '확인 안 함', 'non testé', 'sin probar', '没写', 'not stated', '記載なし', '적지 않음', 'non précisé', 'sin indicar']); // zh-ok
/** The original words he wrote; none if nothing was written or only "not verified" */
export function saidHow(how: unknown): string | undefined {
  const x = str(how)?.trim() ?? '';
  if (!x || /^没有?验(过|证)?[。.]?$/.test(x) || NOT_TESTED.has(x.replace(/[。.]$/, '').toLowerCase())) return undefined; // zh-ok
  return x.replace(/没有?验(过|证)?/g, (_, b) => (b === '过' ? '没试过' : '没试')); // zh-ok
}

const askedLine = (qs: Question[], name: string, o: ViewOpts) => o.tr(qs.every((q) => q.by === 'human') ? 'ask.theyAsked' : 'ask.cloneAsked', { name, n: qs.length });

// ---------------------------------------------------------------- cover the indecent first
/**
 * The sentences on the other side in this matter that must be covered first. Whose a sentence is: whoever's message had it first (when he changes requirements he brings the whole list, and the entries I wrote in it are still mine).
 * said: the chat attached to this matter, where the chat page has already judged whether to cover. bad: the word list + whether this phone has opened it to look (app.ts)
 */
export function coveredWords(r: Pick<AskRec, 'events' | 'peer'> | undefined, bad: (s: string) => boolean, said: Pick<ChatMsg, 'dir' | 'text' | 'masked' | 'revealed'>[] = []): string[] {
  const first = new Map<string, boolean>();
  const walk = (x: unknown, theirs: boolean): void => {
    if (typeof x === 'string') {
      const t = x.trim();
      if (t && !first.has(t)) first.set(t, theirs);
    } else if (x && typeof x === 'object') for (const v of Object.values(x)) walk(v, theirs);
  };
  for (const e of r?.events ?? []) walk(e.body, e.from_account === r!.peer);
  for (const m of said) if (m.dir === 'in' && m.masked && !m.revealed && m.text) first.set(m.text.trim(), true);
  return [...first].flatMap(([t, theirs]) => (theirs && bad(t) ? [t] : []));
}

// ---------------------------------------------------------------- opening a matter: the first block
/** "You delegated to Li · about half a day · due Friday"; before sending "Delegate to Li · ..."; on the taking side "Li delegated to you · ..." */
export function headLine(b: { estimate?: unknown; due_at?: unknown }, name: string, how: 'draft' | 'sent' | 'taken', o: Pick<ViewOpts, 'tr' | 'now'>): string {
  const est = str(b.estimate);
  return dot([o.tr(how === 'draft' ? 'ask.to' : how === 'sent' ? 'ask.youTo' : 'ask.toYou', { name }), est ? o.tr('ask.est', { x: est }) : undefined, dueLabel(b.due_at, o) ?? o.tr('ask.noDue')]);
}

export type Top = { tone: 'plain' | 'warm'; title: string; body: string[]; spin?: boolean; resend?: boolean; /** In progress: the progress ring on the left */ progress?: { done: number; total: number } };
/** The top block, which in every case first says where it has got to (arrived, in progress, not accepted, cancelled, delivered ...) */
export function topOf(r: AskRec, o: ViewOpts & { waiting?: boolean }): Top | null {
  const { f, self } = r;
  const name = o.nameOf(r.peer);
  const from = self.swapped_from ? [o.tr('ask.swapHidden', { old: o.nameOf(self.swapped_from.peer), name })] : [];
  // The other side's clone understood differently from the brief (restateOff, the line at the top and the home page both call me to look): first write where it differs
  if (restateOff(r)) return { tone: 'warm', title: o.tr('home.ask.restateOff', { name }), body: [self.restate?.note ?? o.tr('home.ask.restateHead', { name })] };
  switch (f.state) {
    case 'sent':
    case 'clarifying':
    case 'awaiting_accept':
      if (self.unsent?.type === 'ask.brief') return { tone: 'plain', title: o.tr('ask.notSent'), body: [o.tr('contactChat.cantReach', { name })], resend: true };
      return { tone: 'plain', title: o.waiting ? o.tr('contactChat.waiting') : o.tr(f.state === 'clarifying' ? 'ask.clonesTalking' : 'ask.sentWait', { name }), body: [o.tr(f.state === 'clarifying' && !waitingMe(r).length ? 'ask.clonesTalkingNote' : 'ask.startsWhenTaken', { name }), ...from] };
    case 'declined':
      return {
        tone: self.known ? 'plain' : 'warm',
        title: o.tr('ask.notTakenThis', { name }),
        body: [f.decline?.reason ? o.tr('ask.theySaid', { name, text: f.decline.reason }) : o.tr('ask.noReason', { name }), ...(self.replaced_by ? [o.tr('ask.swappedTo', { name: o.nameOf(self.replaced_by.peer) })] : [])],
      };
    case 'given_up':
      return { tone: self.known ? 'plain' : 'warm', title: o.tr('ask.stoppedThis', { name }), body: [f.giveup?.note ? o.tr('ask.theySaid', { name, text: f.giveup.note }) : o.tr('ask.noReason', { name })] };
    case 'cancelled': {
      const unsent = self.unsent?.type === 'ask.cancel';
      return { tone: 'plain', title: o.tr('ask.youCancelled'), body: [unsent ? o.tr('contactChat.cantReach', { name }) : o.tr('ask.theyWillSee', { name })], ...(unsent ? { resend: true } : {}) };
    }
    case 'delivered':
      return { tone: 'warm', title: o.tr(deliveredKey(f), { name }), body: [checkLine(r, o)].filter((x): x is string => !!x) };
    case 'accepted':
      return { tone: 'plain', title: o.tr('ask.youTook'), body: [] };
    case 'accepted_partial':
      return { tone: 'plain', title: o.tr('ask.youTookPart'), body: [] };
    case 'working': {
      // Stopped or stuck are also said here (CC-411)
      const { done, total } = doneCount(r);
      const stop = stoppedLine(r, o);
      const own = f.progress?.doing === 'stuck' && f.progress.text && f.progress.text !== '卡住了' && !f.progress.fixed ? f.progress.text : undefined; // zh-ok
      const progress = total ? { progress: { done, total } } : {};
      return { tone: 'plain', title: stop ?? o.tr('ask.doing', { name }), body: stop ? (own ? [o.tr('ask.quote', { x: own })] : []) : total ? [o.tr(done >= total ? 'ask.doneAllSoon' : 'ask.doneSoFar', { n: done, left: total - done, name })] : [], ...progress };
    }
    default:
      return null;
  }
}
/** Whether my clone checked this delivery: one carrying a delivery id is matched by id, one without must be later than this delivery. The previous one does not count (a second delivery not yet fully checked) */
export function checkNow(r: Pick<AskRec, 'f' | 'self'>): AskRec['self']['check'] {
  const { check } = r.self;
  const d = r.f.deliver;
  if (!check || !d) return undefined;
  return (check.delivery_event_id ? check.delivery_event_id === d.event_id : check.at >= d.at_ms) ? check : undefined;
}
/** Whether to insert the acceptance block (M3c): when waiting for my acceptance; also shown while this acceptance still counts (after asking him to check properly or sending it back, until he delivers again, and after accepting) */
export const reviewing = (f: Folded): boolean => f.state === 'delivered' || f.state === 'accepted' || f.state === 'accepted_partial' || sentBack(f);
/** Asked him to check properly or sent back, and he has not delivered again */
const sentBack = (f: Folded): boolean => f.state === 'working' && !!f.review && (f.mark === 'awaiting_evidence' || f.mark === 'rejected');
/** "Your clone checked item by item: 3 done, 1 not known yet." Not written if not checked */
export function checkLine(r: AskRec, o: ViewOpts): string | undefined {
  const check = checkNow(r);
  if (!check) return r.self.ai ? troubleLine(r.self.ai, o) : undefined;
  // Count only the ones it really checked
  const marks = r.f.items.filter((i) => check.items.some((x) => x.item_id === i.item_id)).map((i) => resultOf(r, i.item_id).mark);
  if (!marks.length) return undefined;
  const n = (m: Mark) => marks.filter((x) => x === m).length;
  const [done, ask, no] = [n('done'), n('ask'), n('no')];
  const parts = [done || !(ask || no) ? o.tr('ask.cDone', { n: done }) : '', ask ? o.tr('ask.cAsk', { n: ask }) : '', no ? o.tr('ask.cNo', { n: no }) : ''].filter(Boolean);
  return o.tr('ask.checked', { x: parts.join(o.tr('ask.comma')) });
}

/** "Version 2 · changed by Li: ...": only when the other side changed it and I have not seen it; once seen it is dismissed, to look again tap "full brief" */
export function versionLine(r: AskRec, o: ViewOpts): { text: string; n: number } | null {
  const v = r.f.versions[r.f.versions.length - 1];
  if (!v || v.n < 2 || !(r.f.state === 'working' || beforeWork(r.f.state))) return null;
  if (speakerOf(v) !== r.peer || (r.self.seen_version ?? 1) >= v.n) return null;
  return { n: v.n, text: o.tr('ask.verByThem', { n: v.n, name: o.nameOf(r.peer), what: whatChanged(v, r.f.versions[r.f.versions.length - 2], o) }) };
}
const FIELD: Record<string, string> = { one_line: 'secWant', want: 'secWant', why: 'secWhy', know_first: 'secKnow', fixed: 'secFixed', your_choices: 'secChoices', open: 'secOpen', unsure: 'secUnsure', careful: 'careful', estimate: 'fEstimate', due_at: 'fDue', title: 'fTitle' };
export const fieldName = (k: string, o: Pick<ViewOpts, 'tr'>) => (FIELD[k] ? o.tr(`ask.${FIELD[k]}`) : k);
export const changeCount = (v: Pick<Version, 'changes' | 'changed_fields'>) => v.changes.length + v.changed_fields.filter((k) => k !== 'want' || !v.changed_fields.includes('one_line')).length;
/** A field other than the list was changed: for fields listed sentence by sentence (decided, don't change, what you decided ...) write which sentence was added or removed; just writing the field name, "you changed: decided, don't change", would read as unchanged; other fields write the field name */
export function changedField(k: string, v: Pick<Version, 'fields'>, prev: Pick<Version, 'fields'> | undefined, o: Pick<ViewOpts, 'tr'>): string {
  const [now, was] = [list(v.fields[k]), list(prev?.fields[k])];
  const plus = now.find((x) => !was.includes(x));
  const gone = was.find((x) => !now.includes(x));
  // There is already a layer of 「」 outside, inside it use 『』
  const inner = (x: string) => x.replace(/「/g, '『').replace(/」/g, '』');
  return plus ? o.tr('ask.added', { x: inner(plus) }) : gone ? o.tr('ask.removed', { x: inner(gone) }) : fieldName(k, o);
}
function whatChanged(v: Version, prev: Version | undefined, o: ViewOpts): string {
  const c = v.changes[0];
  const first = c ? (c.from && c.to ? `${c.from} → ${c.to}` : c.to ? o.tr('ask.added', { x: c.to }) : o.tr('ask.removed', { x: c.from ?? '' })) : v.changed_fields[0] ? changedField(v.changed_fields[0], v, prev, o) : '';
  const n = changeCount(v);
  return n > 1 ? o.tr('ask.andMore', { x: first, n }) : first;
}

// ---------------------------------------------------------------- "what counts as done"
export type Mark = 'num' | 'todo' | 'done' | 'ask' | 'no' | /** Moved to the matter that was split off */ 'moved';
export type ItemRow = { item_id: string; n: number; text: string; nice: boolean; mark: Mark; note?: string; /** Orange text */ warm?: boolean; /** Can be opened to see where and how it was verified */ open?: boolean };

/** What an entry counts as now. Delivered: what my clone checked counts; if not checked go by what he wrote at delivery */
function resultOf(r: Pick<AskRec, 'f' | 'self'> & Partial<Pick<AskRec, 'events'>>, itemId: string): { mark: Mark; why?: string } {
  const { f } = r;
  const d = f.deliver && ['delivered', 'accepted', 'accepted_partial'].includes(f.state ?? '') ? (Array.isArray(f.deliver.body.items) ? f.deliver.body.items : []).find((x: any) => x?.item_id === itemId) : undefined;
  if (d) {
    const c = checkNow(r)?.items.find((x) => x.item_id === itemId);
    // The computer's three comparison results (protocol-people section 6): ok, doubt, missing; unknown ones count as not known yet, no green tick
    const mark: Mark = c ? (c.verdict === 'ok' ? 'done' : c.verdict === 'missing' ? 'no' : 'ask') : d.result === 'done' ? 'done' : d.result === 'not_done' ? 'no' : d.result === 'moved' ? 'todo' : 'ask';
    return { mark, why: c?.note ?? (mark === 'done' ? undefined : saidHow(d.how_verified)) };
  }
  if (beforeWork(f.state) || f.state === 'declined') return { mark: 'num' };
  if (sentBack(f)) {
    // Entries sent back or asked to be checked properly: write as I said at acceptance, do not tick them for the "done" reported before delivery; they count only if he later reports done again
    const x = (Array.isArray(f.review!.body.items) ? f.review!.body.items : []).find((i: any) => i?.item_id === itemId);
    const again = r.events?.some((e) => e.server_ms > f.review!.at_ms && e.body.type === 'ask.progress' && e.body.item_states?.[itemId] === 'done');
    if (x && !again && (x.verdict === 'not_done' || x.verdict === 'need_proof')) return { mark: x.verdict === 'not_done' ? 'no' : 'ask', why: meaningOf(r.self.gloss, str(x.note)) ?? str(x.note) ?? str(f.review!.body.note) };
    if (x?.verdict === 'ok') return { mark: 'done' };
  }
  return { mark: f.item_states[itemId] === 'done' ? 'done' : 'todo' };
}
export function itemRows(r: AskRec, o: ViewOpts): ItemRow[] {
  const v = r.f.versions[r.f.versions.length - 1];
  const answeredOn = new Set(r.f.questions.filter((q) => q.answer?.by === 'human').map((q) => q.about_item_id));
  return r.f.items.map((i, k) => {
    const x = resultOf(r, i.item_id);
    const changed = v && v.n > 1 && r.f.state === 'working' && answeredOn.has(i.item_id) && v.changes.some((c) => c.item_id === i.item_id && c.to !== null);
    const note = x.mark === 'ask' ? (x.why ? o.tr('ask.unknownWhy', { x: coreSaid(x.why, o.tr) }) : o.tr('ask.unknownOnly')) : x.mark === 'no' ? (x.why ? o.tr('ask.notDoneWhy', { x: coreSaid(x.why, o.tr) }) : o.tr('ask.notDoneOnly')) : changed ? o.tr('ask.verChanged', { n: v.n }) : undefined;
    return { item_id: i.item_id, n: k + 1, text: i.text, nice: i.level === 'nice', mark: x.mark, ...(note ? { note, warm: true } : {}), ...(x.mark === 'done' || x.mark === 'ask' || x.mark === 'no' ? { open: true } : {}) };
  });
}
/** To the right of "what counts as done": 4 entries / done 3/4. How many are done while in progress is written in the top block, not repeated here */
export function itemsHead(r: AskRec, o: ViewOpts): string {
  const { done, total } = doneCount(r);
  if (r.f.state === 'working' && reviewing(r.f)) return o.tr('ask.doingN', { name: o.nameOf(r.peer), n: done, m: total });
  if (['delivered', 'accepted', 'accepted_partial'].includes(r.f.state ?? '')) return o.tr('ask.doneN', { n: done, m: total });
  return o.tr('ask.nItems', { n: total });
}

// ---------------------------------------------------------------- "waiting for you", "you decided", "your clone answered"
export type QRow = { question_id: string; text: string; sub: string; tone: 'warm' | 'plain'; spin?: boolean; tag?: string };
export type QGroup = { title: string; count: string; rows: QRow[]; waiting: boolean };
export function questionGroups(r: AskRec, o: ViewOpts): QGroup[] {
  const name = o.nameOf(r.peer);
  const of = (q: Question) => q.who === (r.mine ? 'taker' : 'sender') && (q.escalated || q.to === 'human');
  const all = r.f.questions.filter(of);
  const look = r.self.look ?? {};
  const open = isFinal(r.f.state) ? [] : all.filter((q) => !q.answer);
  const byMe = all.filter((q) => q.answer && q.answer.by !== 'clone');
  const byClone = all.filter((q) => q.answer?.by === 'clone');
  const group = (title: string, rows: QRow[], waiting = false): QGroup[] => (rows.length ? [{ title: o.tr(title), count: o.tr('ask.nPlaces', { n: rows.length }), rows, waiting }] : []);
  return [
    ...group('ask.waitYou', open.map((q) => {
      const on = look[q.question_id] === 'looking';
      return { question_id: q.question_id, text: q.text, sub: on ? o.tr('ask.lookingUp') : o.tr(q.by === 'human' ? 'ask.theyAskedYou' : 'ask.cantAnswer', { name }), tone: on ? 'plain' : 'warm', ...(on ? { spin: true } : {}) } as QRow;
    }), true),
    ...group('ask.youDecided', byMe.map((q) => ({ question_id: q.question_id, text: q.text, sub: q.answer!.text, tone: 'plain' }))),
    ...group('ask.cloneAnswered', byClone.map((q) => ({ question_id: q.question_id, text: q.text, sub: withSource(q, o, meaningOf(r.self.gloss, q.answer!.text)), tone: 'plain', tag: o.tr('ask.tentative') }))),
  ];
}
/** "No. Found in the project: the usage page only writes the amount elsewhere." said: write this sentence instead (answered in the other side's language, the grey note shows only the meaning, the original is shown only when opened) */
export function withSource(q: Question, o: ViewOpts, said = q.answer?.text ?? ''): string {
  const s = q.answer?.sources?.[0];
  return s ? o.tr('ask.foundIn', { x: said, from: s.part ?? s.name }).replace(/([。？！]) /, '$1').trim() : said;
}

/** The sentences asked of me -> the shape the current card wants. Option numbers use the position (multiple choices in a card are joined with commas, and the text may contain commas) */
export const partsOf = (qs: (DraftQuestion | Question)[]): QuestionPart[] =>
  qs.map((q) => ({ question: q.text, options: (q.options ?? []).map((x, i) => ({ id: `o${i}`, label: x.label, ...(x.description ? { description: x.description } : {}) })), ...('multi' in q && q.multi ? { multi: true } : {}) }));
/** The string the card hands back -> what was picked and written for each question */
export function answersOf(qs: (DraftQuestion | Question)[], choice: string): DraftAnswer[] {
  let each: string[] = [choice];
  if (qs.length > 1 && choice.startsWith('parts:')) {
    try {
      each = JSON.parse(choice.slice(6)) as string[];
    } catch {
      each = [];
    }
  }
  return qs.map((q, i) => {
    const c = each[i] ?? '';
    if (c.startsWith('text:')) return { question_id: q.question_id, picks: [], text: c.slice(5) };
    const picks = c.split(',').map((id) => q.options?.[Number(id.slice(1))]?.label).filter((x): x is string => !!x);
    return { question_id: q.question_id, picks };
  });
}
/** The sentence sent back to the other side: what was picked and written */
export const answerText = (a: DraftAnswer) => a.text ?? a.picks.join(a.picks.some((x) => /[\u3040-\u30ff\u4e00-\u9fff]/.test(x)) ? '；' : '; ');

// ---------------------------------------------------------------- look once more before sending (draft)
export type DraftView = {
  title: string;
  body: string;
  tone: 'warm' | 'plain';
  spin?: boolean;
};
/** nothing: after revising the result is identical to now, so there is nothing to send */
/** Written by Claude in the window and he is not yet in that window: wherever send is tapped it is stated first (CC-345) */
const addsLine = (d: Draft, o: ViewOpts) => (d.adds_to_window && d.origin_task_id && !d.revise_of && d.stage === 'ready' ? o.tr('task.people.addsHere', { name: o.nameOf(d.to) }) : '');
export function draftTop(d: Draft, o: ViewOpts, nothing = false): DraftView {
  const x = draftHead(d, o, nothing);
  const adds = addsLine(d, o);
  return adds ? { ...x, body: [x.body, adds].filter(Boolean).join('\n') } : x;
}
function draftHead(d: Draft, o: ViewOpts, nothing: boolean): DraftView {
  const name = o.nameOf(d.to);
  const off = asleep(d, o);
  if (d.stage === 'revising') return { tone: 'plain', spin: !d.trouble && !off, title: d.trouble ? troubleLine(d.trouble, o) : o.tr(off ? 'ask.pcAsleepChange' : 'ask.changing'), body: d.edit?.said ? `${o.tr('ask.youSaidColon')}\n${o.tr('ask.quote', { x: d.edit.said })}` : '' };
  if (nothing) return { tone: 'plain', title: o.tr('ask.sameNow'), body: o.tr('ask.sameNowBody') };
  if (d.clash?.length) return { tone: 'warm', title: o.tr(d.clash.every((c) => c.by_me) ? 'ask.clashLookMe' : 'ask.clashLook', { name }), body: o.tr('ask.clashBody', { name }) };
  const left = leftOf(d);
  const still = left ? o.tr('ask.stillDiff', { n: left }) : '';
  if (d.changes) return { tone: 'warm', title: o.tr('ask.changedLook'), body: [d.changes.length ? o.tr(d.edit && !d.edit.said ? 'ask.changedOnly' : 'ask.changedN', { n: d.changes.length }) : o.tr('ask.changedNone'), still].filter(Boolean).join('\n') };
  if (d.swap) return { tone: 'warm', title: o.tr('ask.swapLook', { name }), body: o.tr(d.swap.revised ? 'ask.swapSameLast' : 'ask.swapSame', { name: o.nameOf(d.swap.peer) }) };
  if (left) return { tone: 'warm', title: o.tr('ask.writtenDiff', { n: left }), body: '' };
  return { tone: 'warm', title: o.tr('ask.writtenLook'), body: d.answered ? o.tr('ask.writtenFrom', { n: d.answered }) : o.tr('ask.writtenFromSaid') };
}
export type Note = { text: string; warm: boolean; /** The place not handled: which one, what the button says */ fix?: { index: number; label: string } };
/** The small text under an entry (or a field): just changed, and not matching the original words */
export function draftNotes(d: Draft, o: ViewOpts): { items: Record<string, Note[]>; fields: Record<string, Note[]>; rest: Note[] } {
  const items: Record<string, Note[]> = {};
  const fields: Record<string, Note[]> = {};
  const rest: Note[] = [];
  const alive = new Set(d.brief?.items.map((i) => i.item_id));
  for (const c of d.changes ?? []) {
    const n: Note = { warm: true, text: c.from === null ? o.tr('ask.justAdded') : c.to === null ? o.tr('ask.justRemoved', { x: shown(c, c.from, o) }) : o.tr('ask.justWas', { x: shown(c, c.from, o) }) };
    if (c.item_id && alive.has(c.item_id)) (items[c.item_id] ??= []).push(n);
    else if (c.field && ['due_at', 'estimate', 'one_line', 'want', 'careful'].includes(c.field)) (fields[c.field] ??= []).push(n);
    else rest.push(c.field ? { ...n, text: o.tr('ask.colon', { a: fieldName(c.field, o), b: n.text }) } : n);
  }
  for (const c of d.stage === 'revising' ? [] : (d.clash ?? [])) {
    const x = c.field === 'due_at' ? (dueLabel(c.now, o) ?? o.tr('ask.noDue')) : c.now;
    const n: Note = { warm: true, text: o.tr(`ask.${x === null ? 'nowGone' : 'nowIs'}${c.by_me ? 'Me' : ''}`, { name: o.nameOf(d.to), x: x ?? '' }) };
    if (c.item_id && alive.has(c.item_id)) (items[c.item_id] ??= []).push(n);
    else rest.push(c.field ? { ...n, text: o.tr('ask.colon', { a: fieldName(c.field, o), b: n.text }) } : n);
  }
  // Entries changed by a revision are also marked as before: an unhandled one stays under that entry until tapped or until that entry is changed
  if (d.stage !== 'revising') d.mismatches.forEach((m, index) => {
    const done = d.fixed.includes(index);
    const fix = fixOf(d, m);
    const last = fix?.op === 'drop' && (d.brief?.items.length ?? 0) < 2;
    const n: Note = done ? { warm: false, text: o.tr('ask.fixedBack') } : { warm: true, text: mismatchLine(m, o), ...(fix && !last ? { fix: { index, label: o.tr(fix.op === 'drop' ? 'ask.drop' : 'ask.asISaid') } } : {}) };
    if (m.item_id && alive.has(m.item_id)) (items[m.item_id] ??= []).push(n);
    else rest.push(n);
  });
  return { items, fields, rest };
}
const shown = (c: Change, x: string | null, o: ViewOpts) => (c.field === 'due_at' ? (dueLabel(x, o) ?? o.tr('ask.noDue')) : (x ?? ''));
/** What differs: two fixed phrasings, others as the computer wrote */
function mismatchLine(m: { kind: string; text: string }, o: ViewOpts): string {
  if (m.kind === 'made_required') return o.tr('ask.madeMust');
  if (m.kind === 'invented' && !/「[^」]+」.*「[^」]+」/.test(m.text)) return o.tr('ask.invented');
  return m.text;
}

// ---------------------------------------------------------------- the full brief
export type Line = { text: string; nice?: boolean; n?: number; note?: string };
export type Section = { key: string; title: string; lines: Line[]; list: 'plain' | 'num' | 'dot' };
export type FullView = { banner: { title: string; by?: string; said?: string } | null; sections: Section[] };
export type FullIn = { b: Brief | (Record<string, unknown> & { items: Item[] }); name: string; how: 'draft' | 'sent' | 'taken'; /** The previous version (only if present is what changed marked) */ v?: Version; prev?: Version; said?: string; byMe?: boolean };
export function fullView(x: FullIn, o: ViewOpts): FullView {
  const b = x.b as Record<string, unknown> & { items: Item[] };
  const v = x.v && x.v.n > 1 ? x.v : undefined;
  const taken = x.how === 'taken';
  const decider = b.decider === 'taker' ? (taken ? o.tr('ask.youDecide') : o.tr('ask.theyDecide', { name: x.name })) : taken ? o.tr('ask.theyDecide', { name: x.name }) : o.tr('ask.youDecide');
  const was = (k: string): string | undefined => {
    if (!v || !v.changed_fields.includes(k)) return undefined;
    const from = x.prev?.fields[k];
    const t = k === 'due_at' ? dueLabel(from, o) : str(from);
    return t ? o.tr('ask.verWas', { n: v.n, x: t }) : o.tr('ask.verAdded', { n: v.n });
  };
  const one = (key: string, title: string, k: string): Section[] => (str(b[k]) ? [{ key, title: o.tr(title), list: 'plain', lines: [{ text: str(b[k])!, ...(was(k) ? { note: was(k) } : {}) }] }] : []);
  const many = (key: string, title: string, k: string): Section[] => {
    const xs = list(b[k]);
    if (!xs.length) return [];
    const before = v?.changed_fields.includes(k) ? list(x.prev?.fields[k]) : null;
    return [{ key, title: o.tr(title, { name: x.name }), list: 'dot', lines: xs.map((text) => ({ text, ...(before && !before.includes(text) ? { note: o.tr('ask.verAdded', { n: v!.n }) } : {}) })) }];
  };
  const items: Line[] = b.items.map((i, k) => {
    const c = v?.changes.find((y) => y.item_id === i.item_id);
    return { text: i.text, n: k + 1, nice: i.level === 'nice', ...(c ? { note: c.from === null ? o.tr('ask.verAdded', { n: v!.n }) : o.tr('ask.verWas', { n: v!.n, x: c.from }) } : {}) };
  });
  const gone = (v?.changes ?? []).filter((c) => c.to === null && c.from).map((c): Line => ({ text: '', note: o.tr('ask.verGone', { n: v!.n, x: c.from }) }));
  const head: Line = { text: dot([headLine({ estimate: b.estimate, due_at: b.due_at }, x.name, x.how, o), decider]), ...(was('due_at') ?? was('estimate') ? { note: was('due_at') ?? was('estimate') } : {}) };
  const want = str(b.want) ?? str(b.one_line);
  return {
    banner: v ? { title: `${verTitle(v, o)} · ${whenLabel(v.at_ms, o)}`, ...(v.undo_of ? { by: o.tr(x.byMe ? 'ask.undoneByYou' : 'ask.undoneByThem', { name: x.name }) } : x.said ? { by: o.tr(x.byMe ? 'ask.fromYourWords' : 'ask.fromTheirWords', { name: x.name }), said: o.tr('ask.quote', { x: x.said }) } : {}) } : null,
    sections: [
      { key: 'who', title: o.tr('ask.secWho'), list: 'plain', lines: [head] },
      ...(want ? [{ key: 'want', title: o.tr('ask.secWant'), list: 'plain' as const, lines: [{ text: want, ...(was('want') ?? was('one_line') ? { note: was('want') ?? was('one_line') } : {}) }] }] : []),
      ...one('why', 'ask.secWhy', 'why'),
      ...one('know', 'ask.secKnow', 'know_first'),
      ...one('careful', 'ask.careful', 'careful'),
      { key: 'items', title: o.tr('ask.howDone'), list: 'num', lines: [...items, ...gone] },
      ...many('fixed', 'ask.secFixed', 'fixed'),
      ...many('choices', taken ? 'ask.secTheirChoices' : 'ask.secChoices', 'your_choices'),
      ...many('open', 'ask.secOpen', 'open'),
      ...many('unsure', 'ask.secUnsure', 'unsure'),
    ],
  };
}
/** "Version 2 added 2 places", "Version 2 changed 1 place" */
function verTitle(v: Version, o: ViewOpts): string {
  const onlyAdd = v.changes.length > 0 && !v.changed_fields.length && v.changes.every((c) => c.from === null);
  return o.tr(onlyAdd ? 'ask.verAddedN' : 'ask.verChangedN', { n: v.n, m: changeCount(v) });
}
/** "Copy all": pasted elsewhere or into another AI, it is still understandable */
export function fullText(title: string, project: string | undefined, f: FullView, o: ViewOpts): string {
  const body = f.sections.map((s) => [o.tr('ask.secHead', { x: s.title }), ...s.lines.filter((l) => l.text).map((l) => `${s.list === 'num' ? `${l.n}. ` : s.list === 'dot' ? '- ' : ''}${l.nice ? o.tr('ask.nicePar', { x: l.text }) : l.text}`)].join('\n'));
  return [project ? `${title}\n${project}` : title, ...body].join('\n\n');
}

// ---------------------------------------------------------------- all exchanges
export type LogRow = {
  key: string;
  at: number;
  kind: 'step' | 'human' | 'clone';
  /** The small text says who */
  who: string;
  /** What a person said: a small avatar of whose in front */
  face?: 'me' | 'peer';
  text: string;
  sub?: string;
  warmSub?: boolean;
  tag?: string;
  /** Clone Q&A: tap to see the full text */
  question_id?: string;
  /** What the other side said: can be long-pressed to copy or report (CC-439) */
  theirs?: { msg_id: string; text: string; at: number; clone?: boolean };
};
/** How many sentences the two clones said ("the clones checked 9 sentences with each other") */
export const cloneTalk = (f: Folded) => f.steps.filter((s) => s.by === 'clone' && ['ask.ack', 'ask.question', 'ask.answer'].includes(s.type)).length;

/** said: what people said attached to this matter (picked from the local message table) */
export function logRows(r: AskRec, said: Pick<ChatMsg, 'msg_id' | 'dir' | 'text' | 'server_ms' | 'created_ms' | 'by'>[], o: ViewOpts): LogRow[] {
  const name = o.nameOf(r.peer);
  const { f } = r;
  const rows: LogRow[] = [];
  const step = (key: string, at: number, text: string, sub?: string) => rows.push({ key, at, kind: 'step', who: o.tr('ask.stepWhere'), text, ...(sub ? { sub } : {}) });
  const theirs = (msg_id: string, at: number, text: string, clone = false) => ({ theirs: { msg_id, text, at, ...(clone ? { clone } : {}) } });
  const human = (key: string, at: number, mine: boolean, text: string, v?: number) => rows.push({ ...(mine ? {} : theirs(key.replace(/-say$/, ''), at, text)), key, at, kind: 'human', who: mine ? o.tr('ask.youSay') : o.tr('ask.theySay', { name }), face: mine ? 'me' : 'peer', text: o.tr('ask.quote', { x: text }), ...(v ? { sub: o.tr('ask.intoVer', { n: v }), warmSub: true } : {}) });
  const bySaid = new Set(said.map((m) => m.msg_id));
  for (const s of f.steps) {
    if (s.skipped) continue;
    const e = r.events.find((x) => x.msg_id === s.event_id);
    const b = e?.body ?? {};
    const mine = s.who === (r.mine ? 'sender' : 'taker');
    const at = s.at_ms;
    const k = s.event_id;
    switch (s.type) {
      case 'ask.brief':
        step(k, at, o.tr(mine ? 'ask.lSent' : 'ask.lGot', { name, n: 1 }));
        break;
      case 'ask.ack':
        rows.push({ ...(mine ? {} : theirs(k, at, str(b.restated) ?? '', true)), key: k, at, kind: 'clone', who: mine ? o.tr('contactChat.yourClone') : o.tr('contactChat.theirClone', { name }), text: o.tr('ask.lAck', { x: mine ? withMeaning(r.self.gloss, str(b.restated) ?? '', o.tr) : (str(b.restated) ?? '') }), ...(r.mine && r.self.restate?.verdict === 'match' && r.self.restate.event_id === k ? { sub: o.tr('ask.lAckOk') } : {}) });
        break;
      case 'ask.question': {
        const q = f.questions.find((x) => x.event_id === s.event_id);
        if (!q) break;
        const clone = q.by === 'clone';
        const a = q.answer;
        const who = clone ? (mine ? o.tr('ask.yourCloneAsks') : o.tr('ask.theirCloneAsks', { name })) : mine ? o.tr('ask.youAsk') : o.tr('ask.theyAsk', { name });
        const aMine = a && a.who === (r.mine ? 'sender' : 'taker');
        const sub = a ? o.tr(a.by === 'clone' ? (aMine ? 'ask.yourCloneAnswers' : 'ask.theirCloneAnswers') : aMine ? 'ask.youAnswer' : 'ask.theyAnswer', { name, x: aMine && a.by === 'clone' ? withMeaning(r.self.gloss, a.text, o.tr) : a.text }) : q.escalated || q.to === 'human' ? o.tr(q.who === (r.mine ? 'sender' : 'taker') ? 'ask.askingThem' : 'ask.askingYou', { name }) : undefined;
        rows.push({ ...(mine ? {} : theirs(k, at, q.text, clone)), key: k, at, kind: clone ? 'clone' : 'human', who, ...(clone ? {} : { face: mine ? ('me' as const) : ('peer' as const) }), text: mine && clone ? withMeaning(r.self.gloss, q.text, o.tr) : q.text, ...(sub ? { sub } : {}), ...(a && tentative(q) ? { tag: o.tr('ask.tentative') } : {}), question_id: q.question_id });
        break;
      }
      case 'ask.revise': {
        const v = f.versions.find((x) => x.event_id === s.event_id);
        // Revised from a sentence: written under that sentence ("recorded in version 2"), not repeated here
        if (!v || (v.source_msg_id && bySaid.has(v.source_msg_id))) break;
        step(k, at, o.tr(v.undo_of ? (mine ? 'ask.lUndoYou' : 'ask.lUndoThem') : mine ? 'ask.lReviseYou' : 'ask.lReviseThem', { name, n: v.n }), v.undo_of ? undefined : whatChanged(v, f.versions[f.versions.indexOf(v) - 1], o));
        break;
      }
      case 'ask.accept':
        step(k, at, o.tr(mine ? 'ask.lTakenYou' : 'ask.lTaken', { name }));
        break;
      case 'ask.progress': {
        const n = Object.values((b.item_states ?? {}) as Record<string, string>).filter((x) => x === 'done').length;
        const said = str(b.text);
        const word = progressWord({ text: said, doing: str(b.doing) }, name, o, mine) ?? (b.fixed === true || said === '在做' ? o.tr('ask.progressOn') : said && mine ? withMeaning(r.self.gloss, said, o.tr) : said); // zh-ok
        step(k, at, n ? o.tr('ask.doneN', { n: f.items.filter((i) => doneBy(r, at, i.item_id)).length, m: f.items.length }) : (word ?? ''), n ? word : undefined);
        break;
      }
      case 'ask.deliver':
        // The clone's reception tier is delivered by the clone itself: write "your clone delivered", not as if I delivered it
        step(k, at, o.tr(b.by === 'clone' ? (mine ? 'ask.lDeliveredYourClone' : 'ask.lDeliveredTheirClone') : mine ? 'ask.lDeliveredYou' : 'ask.lDelivered', { name }), str(b.summary) && mine ? withMeaning(r.self.gloss, str(b.summary)!, o.tr) : str(b.summary));
        break;
      case 'ask.decline':
        step(k, at, o.tr(mine ? 'ask.lDeclinedYou' : 'ask.notTaken', { name }));
        if (str(b.reason)) human(`${k}-say`, at, mine, str(b.reason)!);
        break;
      case 'ask.giveup':
        step(k, at, o.tr(mine ? 'ask.lStoppedYou' : 'ask.stopped', { name }));
        if (str(b.note)) human(`${k}-say`, at, mine, str(b.note)!);
        break;
      case 'ask.cancel':
        step(k, at, o.tr(mine ? 'ask.youCancelled' : 'ask.lCancelled', { name }));
        break;
      case 'ask.review': {
        const how = { accept: 'Took', accept_partial: 'TookPart', needs_evidence: 'Clear', reject: 'Back' }[String(b.outcome)];
        if (how) step(k, at, o.tr(`ask.l${how}${mine ? 'You' : ''}`, { name }));
        if (str(b.note)) human(`${k}-say`, at, mine, str(b.note)!);
        break;
      }
    }
  }
  for (const m of said) if (m.text && m.by === 'human') human(m.msg_id, m.server_ms ?? m.created_ms, m.dir === 'out', m.text, f.said_into[m.msg_id]);
  return rows.filter((x) => x.text).sort((a, b) => a.at - b.at);
}
const doneBy = (r: AskRec, at: number, itemId: string): boolean => {
  let s = '';
  for (const e of r.events) if (e.server_ms <= at && e.body.type === 'ask.progress') s = e.body.item_states?.[itemId] ?? s;
  return s === 'done';
};
/** Decided by the clone itself: not sourced in the brief, found by looking in the project */
export const tentative = (q: Question) => q.answer?.by === 'clone' && (!!q.escalated || !q.answer.sources?.length);
/** Spanning several days: one section per day. The section for today gets an extra explanatory line at its head */
export function byDays(rows: LogRow[], o: ViewOpts): { key: number; title: string; rows: LogRow[] }[] {
  const out: { key: number; title: string; rows: LogRow[] }[] = [];
  for (const r of rows) {
    const k = dayStart(r.at);
    if (out[out.length - 1]?.key !== k) {
      const n = daysBetween(r.at, o.now);
      const d = new Date(r.at);
      out.push({ key: k, title: n <= 0 ? o.tr('ask.dToday') : n === 1 ? o.tr('ask.dYesterday') : o.tr('ask.dDate', { m: d.getMonth() + 1, d: d.getDate() }), rows: [] });
    }
    out[out.length - 1].rows.push(r);
  }
  return out;
}

// ---------------------------------------------------------------- the small text under that sentence in the mainline
export type SaidNote = {
  text: string;
  /** What happens on tap: menu is what I said (change back, see this version); full goes to the full brief and stays at that version; retry reads once more; ask is followed by "yes" "no" */
  act?: 'menu' | 'full' | 'retry' | 'ask';
  ask_id?: string;
  version?: number;
  event_id?: string;
};
export function saidNote(m: Pick<ChatMsg, 'msg_id' | 'dir' | 'by' | 'context' | 'state' | 'type' | 'peer' | 'text'> & Partial<Pick<ChatMsg, 'server_ms' | 'created_ms'>>, rec: { asks: Iterable<AskRec>; read?: SaidRead }, o: ViewOpts): SaidNote | null {
  if (m.by !== 'human' || m.type !== 'chat.say') return null;
  const mine = m.dir === 'out';
  for (const r of rec.asks) {
    const n = r.f.said_into[m.msg_id];
    const v = n ? r.f.versions[n - 1] : undefined;
    if (!v) continue;
    if (v.undone_by) return { text: o.tr('ask.notInBrief'), ask_id: r.ask_id };
    const title = str(r.f.fields.title) ?? '';
    const clash = mine && r.f.conflicts.some((c) => c.a === v.event_id || c.b === v.event_id) ? ` · ${o.tr('ask.clash', { name: o.nameOf(r.peer) })}` : '';
    const into = m.context?.ask_id === r.ask_id ? o.tr(mine ? 'ask.saidInto' : 'ask.theirsInto', { n }) : o.tr(mine ? 'ask.saidIntoAsk' : 'ask.theirsIntoAsk', { title, n });
    // Two people changed at about the same time: tapping stays at the last version
    return { text: into + clash, act: mine && !clash && !isFinal(r.f.state) && r.f.state !== 'delivered' ? 'menu' : 'full', ask_id: r.ask_id, version: clash ? r.f.version : n, event_id: v.event_id };
  }
  const read = rec.read;
  const of = (id?: string) => [...rec.asks].find((r) => r.ask_id === id);
  if (read) {
    const r = of(read.ask_id);
    const title = str(r?.f.fields.title) ?? '';
    if (read.result === 'unsure') return { text: read.question ?? o.tr('ask.isItAbout', { title }), act: 'ask', ask_id: read.ask_id };
    if (read.result === 'failed') return { text: o.tr('ask.readFailed'), act: 'retry', ask_id: read.ask_id };
    if (read.result === 'outside') return { text: title ? o.tr('ask.outside', { title }) : (read.note ?? ''), ask_id: read.ask_id };
    if (read.result === 'capped') return { text: o.tr('ask.capped', { name: o.nameOf(m.peer) }), ask_id: read.ask_id };
    if (read.result === 'none' && read.note) return { text: title ? o.tr('ask.ended', { title }) : read.note, ask_id: read.ask_id };
    return null;
  }
  // Not yet read: while the computer sleeps, say so first. Only for what I said that is attached to an unfinished matter; for what is said directly in the chat (not attached to a matter), it is read only when exactly one matter is in progress between the two people
  // (protocol-people "whose clone reads which sentence"), and that one counts as it (CC-213)
  if (!mine || m.state !== 'sent') return null;
  const live = (x: AskRec) => !!x.f.state && !isFinal(x.f.state) && x.f.state !== 'delivered';
  const open = m.context?.ask_id ? [] : [...rec.asks].filter(live);
  const since = open[0]?.f.versions[0]?.at_ms ?? 0;
  const r = m.context?.ask_id ? of(m.context.ask_id) : open.length === 1 && (m.server_ms ?? m.created_ms ?? 0) > since ? open[0] : undefined;
  if (r && live(r) && o.awake && !o.awake(r.self.pc)) return { text: o.tr('ask.laterIn'), ask_id: r.ask_id };
  return null;
}

/**
 * Added in the mainline: the sentence said in person when not accepting or stopping (whoever said it is whose bubble, with the line above "{matter} · {name} did not accept" "... · you stopped");
 * the centred grey text when not accepted and nothing was said ("{name} did not accept '...'" "you did not accept '...'"). Placed in by time.
 */
export function declineLines(r: AskRec, o: ViewOpts): { msg: ChatMsg; source?: string } | null {
  const { f } = r;
  const stopped = f.state === 'given_up';
  const x = stopped ? f.giveup && { text: f.giveup.note, at_ms: f.giveup.at_ms, event_id: f.steps.find((s) => s.type === 'ask.giveup' && !s.skipped)?.event_id } : f.state === 'declined' ? f.decline && { text: f.decline.reason, at_ms: f.decline.at_ms, event_id: f.decline.event_id } : null;
  if (!x?.event_id) return null;
  const name = o.nameOf(r.peer);
  const title = str(f.fields.title) ?? '';
  const mine = !r.mine; // the side I took: I am the one who did not accept or who stopped
  const base = { msg_id: x.event_id, peer: r.peer, dir: mine ? 'out' : 'in', state: 'sent', created_ms: x.at_ms, server_ms: x.at_ms, sent_at: null, from_device: null, by: 'human', retracted: false, revealed: false, masked: false, unknown: false } as const;
  if (x.text) return { msg: { ...base, type: 'chat.say', text: x.text, context: { ask_id: r.ask_id } }, source: o.tr(`ask.src${stopped ? 'Stopped' : 'Declined'}${mine ? 'You' : ''}`, { title, name }) };
  // Stopped without saying anything: the line at the top of the chat already says it, not added to the mainline
  return stopped ? null : { msg: { ...base, type: 'x.note', text: o.tr(mine ? 'ask.quietDeclinedYou' : 'ask.quietDeclined', { name, title }) } };
}

/** The sentence he said when sending back: his bubble, with the line above "{matter} · {name} sent it back" (ask-deliver.md section 2 item 6). When his app sends back it also says it again in the chat,
 *  so if the mainline has that sentence only swap the line above (the place that calls it is right), otherwise add it. As many sentences as times sent back; ones with no words, just "decided", do not count. What I send back is handled by reviewModel's rejectSource */
export function backLines(r: AskRec, o: ViewOpts): { msg: ChatMsg; source: string }[] {
  if (r.mine) return [];
  const title = str(r.f.fields.title) ?? '';
  return r.f.steps.flatMap((s) => {
    const b = s.type === 'ask.review' && !s.skipped ? (r.events.find((e) => e.msg_id === s.event_id)?.body as Record<string, any> | undefined) : undefined;
    const back = b?.outcome === 'reject' && Array.isArray(b.items) && b.items.some((x: any) => x?.verdict === 'not_done');
    // The sentence he said when accepting also goes into the chat: that page only handles this matter, and what people said is all in the chat
    const taken = b?.outcome === 'accept' || b?.outcome === 'accept_partial';
    const text = back || taken ? str(b?.note) : undefined;
    if (!text) return [];
    const source = o.tr(back ? 'ask.srcBack' : 'ask.srcTaken', { title, name: o.nameOf(r.peer) });
    const msg: ChatMsg = { msg_id: s.event_id, peer: r.peer, dir: 'in', state: 'sent', type: 'chat.say', text, context: { ask_id: r.ask_id }, created_ms: s.at_ms, server_ms: s.at_ms, sent_at: null, from_device: null, by: 'human', retracted: false, revealed: false, masked: false, unknown: false };
    return [{ msg, source }];
  });
}

/** This matter's clone on your side spent $0.42 (equivalent API cost); not written if nothing was spent */
export const costLine = (r: AskRec, o: ViewOpts): string | undefined => (r.self.cost && r.self.cost.cost_usd > 0 ? o.tr('ask.cost', { x: `$${r.self.cost.cost_usd < 0.01 ? '0.01' : r.self.cost.cost_usd.toFixed(2)}` }) : undefined);

/** Matters delegated to me that became tasks: task id (with computer prefix) -> who delegated (CC-409). After removal the task keeps running and is still his delegation */
export function entrustedTasks(asks: Iterable<Pick<AskRec, 'mine' | 'peer' | 'self'>>, nameOf: (account: string) => string, qid: (pc: string, id: string) => string): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of asks) {
    const pc = r.self.take_pc ?? r.self.pc;
    if (!r.mine && r.self.task_id && pc) out.set(qid(pc, r.self.task_id), nameOf(r.peer));
  }
  return out;
}

/** Stopped at this step: write only when it started, not how long it has waited (CC-228) */
export function sinceLine(r: Pick<AskRec, 'f'>, o: Pick<ViewOpts, 'tr' | 'now'>): string | undefined {
  const { f } = r; // the taking page uses it too (written only after work starts and after delivery)
  const t = (ms: number | null | undefined) => (ms ? { t: whenLabel(ms, o) } : undefined);
  const x = f.state === 'working' ? t(f.accept?.at_ms ?? f.state_since) : f.state === 'delivered' ? t(f.deliver?.at_ms) : beforeWork(f.state) ? t(f.versions[0]?.at_ms) : undefined;
  return x && o.tr(f.state === 'working' ? 'ask.sinceWork' : f.state === 'delivered' ? 'ask.sinceDelivered' : 'ask.sinceSent', x);
}
