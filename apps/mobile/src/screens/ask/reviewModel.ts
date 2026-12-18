// Review of work handed off to someone else (screen spec ask-review): a thing's folded state -> what to show on this page. Pure functions, tested in Node (reviewModel.test.ts).
// Sections (spec sections 2-5): waiting for my review (incl. 'waiting for you to decide', handed back again, two rounds), after the four buttons are tapped (accept, accept what is done, ask to check, send back,
// decided to change), clone still checking / computer asleep / clone in trouble. What a button tap sends (the ask.review events) is also assembled here; the page only calls AskBook.
// The UI never shows 'evidence', 'unverified', 'cannot tell'; it says 'your clone'.
import { coreSaid } from '../../people/ask/coreSaid.ts';
import type { AskRec } from '../../people/ask/book.ts';
import type { CheckDecision } from '../../people/ask/types.ts';
import type { Version } from '../../people/ask/fold.ts';
import { addMeaning, meaningOf } from '../../people/ask/gloss.ts';
import { langOf, type Lang } from '../../i18n/lang.ts';
import { changedField, saidHow } from '../../people/ask/view.ts';
import type { FileRef } from '../../people/repo.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

/** What is drawn in front of an item: green check, orange question mark, empty circle, moved-away arrow, grey number while still checking */
export type Mark = 'ok' | 'doubt' | 'missing' | 'moved' | 'num';
export type ReviewLine = {
  item_id: string;
  text: string;
  /** The 'nice to have' kind (grey text 'nice to have') */
  nice: boolean;
  mark: Mark;
  /** The small line underneath; tone is orange (needs you) or grey (already handled) */
  note?: string;
  tone: 'orange' | 'gray';
  /** Items touched this round ('added this time', 'changed this time'): small orange text */
  fresh?: boolean;
  /** Can be opened to view (moved-away ones cannot) */
  tap: boolean;
};
/** One point waiting for you to decide */
export type DecideLine = { decision_id: string; text: string; kind: 'clone_decided' | 'differs'; kindLine: string; chose: string; options: string[]; why?: string; picked?: Pick1; /** Decided differently from the other side, waiting for them to change: empty circle, with 'waiting for {name} to change: {chosen}' underneath (2.3) */ waitFix?: string };
export type Pick1 = { chose: string; own?: boolean };
export type Picks = Record<string, Pick1>;

export type Phase =
  | 'checking' // my clone is still checking
  | 'asleep' // delivered, computer is asleep
  | 'trouble' // background clone ran into trouble
  | 'wait' // waiting for my review
  | 'accepted'
  | 'partial'
  | 'evidence' // asked the other side to check, waiting for their reply
  | 'rejected' // sent back, waiting for them to fix
  | 'told' // decided differently from what the other side did, waiting for them to change
  | 'other'; // nothing to review right now
export type Bottom = 'four' | 'two' | 'decideFirst' | 'composer' | 'continue' | 'none';

export type ReviewView = {
  phase: Phase;
  /** Topmost block: orange (waiting for you) or white (already handled) */
  banner: { tone: 'orange' | 'white'; head: string; lines: string[]; spin?: boolean; retry?: boolean; /** Waiting for my review: progress ring on the left, how many items are done */ progress?: { done: number; total: number } };
  /** The 'waiting for you to decide' / 'you decided' group; empty if none */
  decide: { title: string; open: number; lines: DecideLine[] };
  lines: ReviewLine[];
  /** Top right of the list */
  right: string;
  /** The card 'this item has gone back and forth twice' */
  twice: { n: number; diff: string } | null;
  bottom: Bottom;
  /** My clone is still checking: the four buttons are greyed out (spec section 5) */
  locked?: boolean;
  /** 'Ask {name} to check' is tappable (some items are still unknown) */
  canEvidence: boolean;
  /** 'Accept what is done' is usable (some done, some not done / unknown) */
  canPartial: boolean;
  /** After accepting, an extra line under the cost line: 'finished work can be found under ...' */
  doneNote: boolean;
  /** Accept what is done: the newly opened thing */
  spinoff: { ask_id: string; title: string; n: number } | null;
  ok: number;
  /** Counts of not-done and unknown items (whether to ask once more before accepting) */
  missing: number;
  doubt: number;
  total: number;
  /** My clone has not checked this delivery (computer asleep, check failed): 'ask to check' and 'accept what is done' need the person to tick which items */
  manual: boolean;
  /** A new version agreed in chat after delivery: 'Version {N} · changed by you in chat: ...' (end of section 4) */
  chatVer?: string;
};

/** What the other side wrote for each item at delivery (one item of ask.deliver items) */
export type Delivered = { item_id: string; result?: string; where?: string; how_verified?: string; evidence: FileRef[]; files: string[]; tests: string[]; note?: string };

const s = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const list = (v: unknown): string[] => (Array.isArray(v) ? v.flatMap((x) => (typeof x === 'string' ? [x] : x && typeof x === 'object' && typeof (x as any).path === 'string' ? [(x as any).path] : x && typeof (x as any).name === 'string' ? [(x as any).name] : [])) : []);

/** What the other side wrote for this item at delivery */
export function deliveredOf(r: Pick<AskRec, 'f'>, itemId: string): Delivered | null {
  const items = r.f.deliver?.body?.items;
  const x = Array.isArray(items) ? items.find((i: any) => i?.item_id === itemId) : null;
  if (!x) return null;
  return {
    item_id: itemId,
    result: s(x.result),
    where: s(x.where),
    how_verified: s(x.how_verified),
    evidence: Array.isArray(x.evidence) ? x.evidence.filter((e: any) => e && typeof e === 'object') : [],
    files: list(x.files_changed),
    tests: list(x.tests ?? x.tests_run),
    note: s(x.note),
  };
}

/** Whether my clone checked this delivery (an old check does not count; wait for the new one) */
export function checkFresh(r: Pick<AskRec, 'f' | 'self'>): boolean {
  const c = r.self.check;
  const d = r.f.deliver;
  if (!c || !d) return false;
  if (c.delivery_event_id) return c.delivery_event_id === d.event_id;
  return c.at >= d.at_ms;
}

/** Decisions awaiting you left at delivery: use the version the computer checked if it has one, otherwise list them as delivered (the first option is what the other side does now) */
export function decisionsOf(r: Pick<AskRec, 'f' | 'self'>): CheckDecision[] {
  const pend = new Set(r.f.pending_decisions);
  if (checkFresh(r) && r.self.check?.decisions?.length) return r.self.check.decisions.filter((d) => pend.has(d.decision_id));
  const raw = r.f.deliver?.body?.decisions;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((d: any) => {
    if (!d || typeof d.decision_id !== 'string' || typeof d.chose !== 'string' || !pend.has(d.decision_id)) return [];
    const options = [d.chose, ...(Array.isArray(d.options) ? d.options : []).filter((x: unknown): x is string => typeof x === 'string' && x !== d.chose)];
    return [{ decision_id: d.decision_id, text: s(d.text) ?? '', chose: d.chose, options, kind: d.by === 'clone' ? 'clone_decided' : 'differs', ...(s(d.why) ? { why: s(d.why) } : {}) }];
  });
}

/** What my clone said about this item: ok / doubt / missing; if not checked, guess from what the other side wrote (a person can review by themselves while the computer is asleep) */
function verdictOf(r: Pick<AskRec, 'f' | 'self'>, itemId: string, fresh: boolean): { v: 'ok' | 'doubt' | 'missing'; note?: string; say?: string; rounds: number } | null {
  if (fresh) {
    const c = r.self.check!.items.find((i) => i.item_id === itemId);
    if (c) return { v: c.verdict === 'ok' ? 'ok' : c.verdict === 'missing' ? 'missing' : 'doubt', note: s(c.note), ...(s(c.say) ? { say: s(c.say) } : {}), rounds: c.rounds ?? 0 };
  }
  return null;
}

/** The sentence '3 done, 1 not known yet.' (zero parts are omitted); if all done: 'All 4 done.' */
export function summary(ok: number, missing: number, doubt: number, tr: Tr): string {
  if (!missing && !doubt) return tr('ask.review.allOk', { n: ok });
  const parts = [ok ? tr('ask.review.partOk', { n: ok }) : null, missing ? tr('ask.review.partMissing', { n: missing }) : null, doubt ? tr('ask.review.partDoubt', { n: doubt }) : null].filter(Boolean);
  return parts.join(tr('ask.review.comma')) + tr('ask.review.stop');
}

export type ViewOpts = { name: string; pcOnline: boolean; picks?: Picks; tr: Tr; spinoff?: Pick<AskRec, 'ask_id' | 'f'> | null };

export function reviewView(r: AskRec, o: ViewOpts): ReviewView {
  const { tr, name } = o;
  const f = r.f;
  const items = f.items;
  const total = items.length;
  const fresh = checkFresh(r);
  const lastReview = f.review && f.deliver && f.review.at_ms < f.deliver.at_ms ? f.review : null; // previous review round (when handed back again)
  const nowReview = f.review && (!f.deliver || f.review.at_ms >= f.deliver.at_ms) ? f.review : null; // already tapped in this round
  const verdictsOf = (rv: { body: Record<string, any> } | null) => new Map<string, { verdict: string; note?: string }>((Array.isArray(rv?.body?.items) ? rv!.body.items : []).filter((i: any) => i && typeof i.item_id === 'string').map((i: any) => [i.item_id, { verdict: String(i.verdict), note: meaningOf(r.self.gloss, s(i.note)) ?? s(i.note) }]));
  const empty: ReviewView = { phase: 'other', banner: { tone: 'white', head: tr('ask.review.notNow'), lines: [] }, decide: { title: '', open: 0, lines: [] }, lines: [], right: '', twice: null, bottom: 'none', canEvidence: false, canPartial: false, doneNote: false, spinoff: null, ok: 0, missing: 0, doubt: 0, total, manual: false };

  // fixed phrases that the computer only has in Chinese are switched to the UI language
  const said = (x: string | undefined): string => coreSaid(x, tr) ?? '';

  // ---- each item
  let ok = 0, doubt = 0, missing = 0;
  const v = new Map(items.map((i) => [i.item_id, verdictOf(r, i.item_id, fresh)]));
  for (const x of v.values()) {
    if (x?.v === 'ok') ok += 1;
    else if (x?.v === 'doubt') doubt += 1;
    else if (x?.v === 'missing') missing += 1;
  }
  const prev = verdictsOf(lastReview);
  const line = (i: (typeof items)[number], patch: Partial<ReviewLine>): ReviewLine => ({ item_id: i.item_id, text: i.text, nice: i.level === 'nice', mark: 'num', tone: 'orange', tap: true, ...patch });
  // whether this item was touched this time when handed back again: ones asked to check last round, sent back ones
  const freshNote = (id: string): string | undefined => {
    const p = prev.get(id);
    if (!p || p.verdict === 'ok') return undefined;
    const d = deliveredOf(r, id);
    const what = d?.note ?? saidHow(d?.how_verified) ?? d?.where ?? '';
    return p.verdict === 'need_proof' ? tr('ask.review.filled', { what }) : tr('ask.review.changed', { what });
  };
  // items that need my attention go first: not done, unknown, added/changed this time; done ones go after
  const rank = (l: ReviewLine) => (l.mark === 'missing' ? 0 : l.mark === 'doubt' ? 1 : l.fresh ? 2 : 3);
  const waitLines = (): ReviewLine[] =>
    items.map((i) => {
      const x = v.get(i.item_id);
      if (!x) return line(i, { mark: 'num' });
      if (x.v === 'ok') {
        const fn = freshNote(i.item_id);
        return line(i, { mark: 'ok', ...(fn ? { note: fn, fresh: true } : {}) });
      }
      if (x.v === 'doubt') return line(i, { mark: 'doubt', note: tr('ask.review.doubtNote', { why: said(x.note) }) });
      return line(i, { mark: 'missing', note: x.rounds >= 2 ? tr('ask.review.stillOff', { why: said(x.note) }) : tr('ask.review.missingNote', { why: said(x.note) }) });
    }).sort((a, b) => rank(a) - rank(b));

  // ---- decisions awaiting you
  const decs = f.state === 'delivered' ? decisionsOf(r) : [];
  const picks = o.picks ?? {};
  const decLines: DecideLine[] = decs.map((d) => ({ decision_id: d.decision_id, text: d.text, kind: d.kind === 'clone_decided' ? 'clone_decided' : 'differs', kindLine: d.kind === 'clone_decided' ? tr('ask.review.kindClone', { what: d.chose }) : tr('ask.review.kindDiffers', { name }), chose: d.chose, options: d.options, ...(d.why ? { why: d.why } : {}), ...(picks[d.decision_id] ? { picked: picks[d.decision_id] } : {}) }));
  const open = decLines.filter((d) => !d.picked).length;

  // ---- outcome and after tapping
  if (f.state === 'accepted' || f.state === 'accepted_partial') {
    const rv = verdictsOf(f.review);
    const partial = f.state === 'accepted_partial';
    const lines = items.map((i) => {
      const x = rv.get(i.item_id)?.verdict;
      if (x === 'moved') return line(i, { mark: 'moved', note: tr('ask.review.movedNote'), tone: 'gray', tap: false });
      const mine = v.get(i.item_id);
      if (mine?.v === 'doubt' || x === 'need_proof') return line(i, { mark: 'doubt', note: tr('ask.review.takenDoubt'), tone: 'gray' });
      if (mine?.v === 'missing' || x === 'not_done') return line(i, { mark: 'missing', tone: 'gray' });
      return line(i, { mark: 'ok' });
    });
    const kept = lines.filter((x) => x.mark !== 'moved').length;
    const moved = total - kept;
    const sp = o.spinoff;
    return {
      ...empty,
      phase: partial ? 'partial' : 'accepted',
      banner: partial ? { tone: 'white', head: tr('ask.review.partHead', { n: kept }), lines: [tr('ask.review.partBody', { m: moved, name })] } : { tone: 'white', head: tr('ask.review.takenHead'), lines: [tr('ask.review.takenBody', { name })] },
      lines,
      right: partial ? tr('ask.review.keptN', { n: kept }) : tr('ask.review.doneOf', { i: lines.filter((x) => x.mark === 'ok').length, n: total }),
      bottom: 'continue',
      doneNote: true,
      spinoff: partial && f.spinoff_ask_id ? { ask_id: f.spinoff_ask_id, title: String(sp?.f.fields.title ?? ''), n: sp ? sp.f.items.length : moved } : null,
      ok: kept,
    };
  }
  if (f.state === 'working' && nowReview && (f.mark === 'awaiting_evidence' || f.mark === 'rejected')) {
    const rv = verdictsOf(nowReview);
    const told = f.mark === 'rejected' && Array.isArray(nowReview.body.decisions) && nowReview.body.decisions.length > 0 && ![...rv.values()].some((x) => x.verdict === 'not_done');
    const backed = nowReview.body.outcome === 'reject';
    const lines = items.map((i) => {
      const x = rv.get(i.item_id);
      if (x?.verdict === 'need_proof') return line(i, { mark: 'doubt', note: tr('ask.review.waitProof', { name, why: said(x.note) }), tone: 'gray' });
      // only a real send-back says 'you sent back'; when asked to check, items not done are still written as 'not done: ...'
      if (x?.verdict === 'not_done') return line(i, { mark: 'missing', note: backed ? tr('ask.review.backNote', { said: nowReview.body.note ?? x.note ?? '' }) : tr('ask.review.missingNote', { why: said(x.note) }), tone: 'gray' });
      if (x?.verdict === 'ok') return line(i, { mark: 'ok' });
      // this review did not mention this item (decide only sent the decisions awaiting you): draw by the comparison from this delivery; unchecked ones do not count as done
      const c = v.get(i.item_id);
      if (c?.v === 'ok') return line(i, { mark: 'ok' });
      if (c?.v === 'doubt') return line(i, { mark: 'doubt', note: tr('ask.review.doubtNote', { why: said(c.note) }), tone: 'gray' });
      if (c?.v === 'missing') return line(i, { mark: 'missing', note: tr('ask.review.missingNote', { why: said(c.note) }), tone: 'gray' });
      return line(i, { mark: 'num', tone: 'gray' });
    });
    const okN = lines.filter((x) => x.mark === 'ok').length;
    if (f.mark === 'awaiting_evidence') {
      const n = [...rv.values()].filter((x) => x.verdict === 'need_proof').length;
      return { ...empty, phase: 'evidence', banner: { tone: 'white', head: tr('ask.review.proofHead', { name, n }), lines: [tr('ask.review.proofBody', { name })] }, lines, right: tr('ask.review.doneOf', { i: okN, n: total }), bottom: 'composer', ok: okN };
    }
    if (told) {
      const chosen = new Map<string, string>(nowReview.body.decisions.map((d: any) => [String(d.decision_id), String(d.chose)]));
      const all = decisionsFromDeliver(r);
      const dl: DecideLine[] = all.filter((d) => chosen.has(d.decision_id)).map((d) => {
        const c = chosen.get(d.decision_id)!;
        return { decision_id: d.decision_id, text: d.text, kind: d.kind === 'clone_decided' ? 'clone_decided' : 'differs', kindLine: c === d.chose ? c : tr('ask.review.toldLine', { name }), chose: d.chose, options: d.options, picked: { chose: c }, ...(c === d.chose ? {} : { waitFix: tr('ask.review.waitFix', { name, what: c }) }) };
      });
      const m = dl.filter((d) => d.picked!.chose !== d.chose).length;
      return { ...empty, phase: 'told', banner: { tone: 'white', head: tr('ask.review.toldHead', { name, m }), lines: [tr('ask.review.toldBody')] }, decide: { title: tr('ask.review.decidedTitle'), open: 0, lines: dl }, lines, right: tr('ask.review.doneOf', { i: okN, n: total }), bottom: 'composer', ok: okN };
    }
    return { ...empty, phase: 'rejected', banner: { tone: 'white', head: tr('ask.review.backHead', { name }), lines: [tr('ask.review.backBody')] }, lines, right: tr('ask.review.fixing', { name, i: okN, n: total }), bottom: 'composer', ok: okN };
  }
  if (f.state !== 'delivered') return empty;

  // ---- delivered, waiting for my review
  const byClone = f.delivered_by_clone ? [f.taker_seen_ok ? tr('ask.review.seenOk', { name }) : tr('ask.review.byClone', { name })] : [];
  const says = s(f.deliver?.body?.summary) && lastReview ? [tr('ask.review.theySaid', { name, said: s(f.deliver!.body.summary) })] : [];
  const trouble = r.self.ai && (!r.self.ai.purpose || r.self.ai.purpose === 'review') && !fresh ? r.self.ai : null;
  if (!fresh) {
    const lines = items.map((i) => line(i, { mark: 'num' }));
    const base = { ...empty, lines, decide: { title: tr('ask.review.decideTitle'), open, lines: decLines }, right: tr('ask.nItems', { n: total }), canEvidence: total > 0, canPartial: total > 1, total, manual: true };
    if (trouble) {
      const head = trouble.outcome === 'quota' ? tr('ask.review.quota') : trouble.outcome === 'later' ? tr('ask.review.busy') : tr('ask.review.failed');
      return { ...base, phase: 'trouble', banner: { tone: 'white', head, lines: byClone, retry: trouble.outcome === 'failed' }, bottom: open ? 'decideFirst' : 'four' };
    }
    if (!o.pcOnline) return { ...base, phase: 'asleep', banner: { tone: 'white', head: tr('ask.review.asleep', { name }), lines: byClone }, bottom: open ? 'decideFirst' : 'four' };
    return { ...base, phase: 'checking', banner: { tone: 'white', head: tr('ask.review.checking', { name }), lines: [tr('ask.review.checkingNote'), ...byClone], spin: true }, bottom: 'none', locked: true };
  }
  const lines = waitLines();
  // still not matching after two rounds: only suggest, do not block
  const twiceAt = items.find((i) => (v.get(i.item_id)?.rounds ?? 0) >= 2 && v.get(i.item_id)?.v !== 'ok');
  const twice = twiceAt ? { n: v.get(twiceAt.item_id)!.rounds, diff: said(v.get(twiceAt.item_id)!.note) } : null;
  // a new version came out of chat after delivery: one extra line 'Version N · changed by you in chat', and the 'back and forth twice' card is removed
  const ver = f.versions[f.versions.length - 1];
  const chatVer = ver && f.deliver && ver.at_ms > f.deliver.at_ms && ver.source_msg_id ? tr('ask.review.chatVer', { n: ver.n, what: whatChanged(ver, f.versions[f.versions.length - 2], tr) }) : undefined;
  // after asking them to check, they say it really cannot be done (end of section 4)
  const cant = lastReview?.body?.outcome === 'needs_evidence' ? items.filter((i) => prev.get(i.item_id)?.verdict === 'need_proof' && v.get(i.item_id)?.v === 'missing').length : 0;
  const head = cant
    ? tr('ask.review.checkedCant', { name, n: cant })
    : twice && !chatVer
    ? tr('ask.review.againOff', { name, n: items.filter((i) => (v.get(i.item_id)?.rounds ?? 0) >= 2 && v.get(i.item_id)?.v !== 'ok').length })
    : lastReview?.body?.outcome === 'needs_evidence'
      ? tr('ask.review.againProof', { name })
      : lastReview?.body?.outcome === 'reject'
        ? tr('ask.review.againFixed', { name })
        : tr('ask.review.waitHead', { name });
  const sum = summary(ok, missing, doubt, tr);
  const bannerLines = [lastReview ? tr('ask.review.checkedAgain', { sum }) : tr('ask.review.checked', { sum }), ...(open ? [tr('ask.review.leftN', { name, n: open })] : []), ...byClone, ...says];
  const allOk = ok === total && total > 0;
  return {
    phase: 'wait',
    banner: { tone: 'orange', head, lines: bannerLines, progress: { done: ok, total } },
    decide: { title: open ? tr('ask.review.decideTitle') : tr('ask.review.decidedTitle'), open, lines: decLines },
    lines,
    right: tr('ask.nItems', { n: total }),
    twice: chatVer ? null : twice,
    bottom: open ? 'decideFirst' : allOk ? 'two' : 'four',
    canEvidence: doubt > 0,
    canPartial: ok > 0 && ok < total,
    doneNote: false,
    spinoff: null,
    ok,
    missing,
    doubt,
    total,
    manual: false,
    ...(chatVer ? { chatVer } : {}),
  };
}

/** Whether to ask once more before accepting: no question if all done; ask if some are not done or unknown, or my clone has not checked yet (a slip of the finger would accept unfinished work) */
export function takeAsk(v: Pick<ReviewView, 'missing' | 'doubt' | 'manual'>, tr: Tr): { title: string; body: string } | null {
  if (v.manual) return { title: tr('ask.review.takeUnchecked'), body: tr('ask.review.takeAskBody') };
  if (!v.missing && !v.doubt) return null;
  const what = [v.missing ? tr('ask.review.partMissing', { n: v.missing }) : '', v.doubt ? tr('ask.review.takeDoubt', { n: v.doubt }) : ''].filter(Boolean).join(tr('ask.review.comma'));
  return { title: tr('ask.review.takeAsk', { what }), body: tr('ask.review.takeAskBody') };
}
/** 'Ask {name} to check' does not fit in a half-width button (it would be cut to 'Ask the marketing team to handle the new site docu...'): rewrite as 'Ask them to check' */
export function evidenceLabel(name: string, tr: Tr): string {
  const full = tr('ask.review.evidence', { name });
  const width = [...full].reduce((n, c) => n + (/[\u2e80-\uffef]/.test(c) ? 17 : 9), 0);
  return width > (/\s/.test(full.trim()) ? 270 : 140) ? tr('ask.review.evidencePlain') : full;
}
/** 'What changed': the first change, with 'and N more' added when there are several */
function whatChanged(v: Version, prev: Version | undefined, tr: Tr): string {
  const c = v.changes[0];
  const first = c ? (c.to ?? c.from ?? '') : v.changed_fields[0] ? changedField(v.changed_fields[0], v, prev, { tr }) : '';
  return v.changes.length > 1 ? `${first} …` : first;
}

/** Decisions awaiting you as delivered (after tapping, the 'you decided' group must list all of them, not only the ones left undecided) */
function decisionsFromDeliver(r: Pick<AskRec, 'f' | 'self'>): CheckDecision[] {
  const c = r.self.check?.decisions;
  if (c?.length) return c;
  const raw = r.f.deliver?.body?.decisions;
  return Array.isArray(raw) ? raw.flatMap((d: any) => (d && typeof d.decision_id === 'string' && typeof d.chose === 'string' ? [{ decision_id: d.decision_id, text: s(d.text) ?? '', chose: d.chose, options: [d.chose, ...(Array.isArray(d.options) ? d.options : []).filter((x: unknown) => typeof x === 'string' && x !== d.chose)], kind: d.by === 'clone' ? 'clone_decided' : 'differs' }] : [])) : [];
}

// ================================================================ what a tap sends (ask.review)

export type ReviewItemOut = { item_id: string; verdict: 'ok' | 'not_done' | 'need_proof' | 'moved'; note?: string };
export type ReviewOut = { outcome: 'accept' | 'accept_partial' | 'needs_evidence' | 'reject'; items: ReviewItemOut[]; note?: string; decisions?: { decision_id: string; chose: string }[] };

const decisionsOut = (picks: Picks, decs: CheckDecision[]) => decs.filter((d) => picks[d.decision_id]).map((d) => ({ decision_id: d.decision_id, chose: picks[d.decision_id].chose }));
/** Each item is written as my clone checked it; ones not checked (computer asleep, check failed) are not written, each button decides for itself */
function checked(r: AskRec): (ReviewItemOut | null)[] {
  const fresh = checkFresh(r);
  return r.f.items.map((i) => {
    const x = verdictOf(r, i.item_id, fresh);
    if (!x) return null;
    // what goes to them uses their language (say); if both sides are the same there is no say, only note
    const note = x.say ?? x.note;
    return x.v === 'doubt' ? { item_id: i.item_id, verdict: 'need_proof', ...(note ? { note } : {}) } : x.v === 'missing' ? { item_id: i.item_id, verdict: 'not_done', ...(note ? { note } : {}) } : { item_id: i.item_id, verdict: 'ok' };
  });
}
const delivered = (r: AskRec) => new Set((Array.isArray(r.f.deliver?.body?.items) ? r.f.deliver!.body.items : []).map((x: any) => x?.item_id));
const withDecisions = (o: ReviewOut, r: AskRec, picks: Picks): ReviewOut => {
  const d = decisionsOut(picks, decisionsOf(r));
  return d.length ? { ...o, decisions: d } : o;
};

/** Accept: accepting means accepting everything; for unchecked ones, items the other side wrote as done at delivery count as done, items added after delivery do not */
export const acceptOut = (r: AskRec, picks: Picks = {}): ReviewOut => {
  const got = delivered(r);
  return withDecisions({ outcome: 'accept', items: checked(r).map((x, k) => x ?? { item_id: r.f.items[k].item_id, verdict: got.has(r.f.items[k].item_id) ? ('ok' as const) : ('need_proof' as const) }) }, r, picks);
};
/** Accept what is done: done items are accepted, the rest move into the newly opened thing.
 * okIds If okIds is given (the popup was opened in the 'unchecked, person ticks' state): send as ticked, and do not change even if the clone finishes checking while the popup is open; the confirm box uses this same split (partSplit) */
export function partialOut(r: AskRec, picks: Picks = {}, okIds?: string[]): ReviewOut {
  const c = checked(r);
  const items = r.f.items.map((i, k): ReviewItemOut => {
    const ok = okIds ? okIds.includes(i.item_id) : c[k]?.verdict === 'ok';
    return ok ? { item_id: i.item_id, verdict: 'ok' } : { item_id: i.item_id, verdict: 'moved' };
  });
  return withDecisions({ outcome: 'accept_partial', items }, r, picks);
}
/** The 'Accept N?' block: which items are accepted and which move away (same split as what is sent) */
export function partSplit(r: AskRec, okIds?: string[]): { keep: string[]; move: string[] } {
  const out = partialOut(r, {}, okIds).items;
  return { keep: out.filter((i) => i.verdict === 'ok').map((i) => i.item_id), move: out.filter((i) => i.verdict === 'moved').map((i) => i.item_id) };
}
/** Ask the other side to check: items not known to work yet, with what is missing written as my clone found.
 * askIds If askIds is given (ticked by the person): write only the ticked ones, and even if the clone finishes checking while the popup is open go by the ticks; unchecked, unticked ones are not written (not counted as done) */
export function evidenceOut(r: AskRec, picks: Picks = {}, askIds?: string[]): ReviewOut {
  if (askIds) return withDecisions({ outcome: 'needs_evidence', items: r.f.items.filter((i) => askIds.includes(i.item_id)).map((i) => ({ item_id: i.item_id, verdict: 'need_proof' as const })) }, r, picks);
  return withDecisions({ outcome: 'needs_evidence', items: checked(r).filter((x): x is ReviewItemOut => !!x) }, r, picks);
}
/** Send back: the ticked items are not OK, the reason is the sentence I wrote. Unchecked, unticked ones are not written (not counted as done);
 * manualmanual (the popup was opened in the unchecked state): write only the ticked ones, and what the clone later finds is not mixed in */
export function rejectOut(r: AskRec, ids: string[], said: string, picks: Picks = {}, manual = false): ReviewOut {
  const pick = new Set(ids);
  const c = manual ? r.f.items.map(() => null) : checked(r);
  const items = r.f.items.flatMap((i, k): ReviewItemOut[] => {
    if (pick.has(i.item_id)) return [{ item_id: i.item_id, verdict: 'not_done', note: said.trim() }];
    const x = c[k];
    if (!x) return [];
    return [x.verdict === 'not_done' ? { ...x, verdict: 'need_proof' } : x];
  });
  return withDecisions({ outcome: 'reject', items, note: said.trim() }, r, picks);
}
/** 'Decided': the points where I chose something different from what the other side did (spec 2.3; same as the desktop core ask_send.rs review_plains: recorded as 'decided, no change', a new version comes out, sent back for them to fix) */
export function differsOf(r: AskRec, picks: Picks): { text: string; chose: string }[] {
  return decisionsOf(r).flatMap((d) => (picks[d.decision_id] && picks[d.decision_id].chose !== d.chose ? [{ text: d.text, chose: picks[d.decision_id].chose }] : []));
}
/** Which language the other side reads: what came with their latest message about this thing (lang); unknown if never sent */
export function theirLang(r: Pick<AskRec, 'events' | 'peer'>): Lang | undefined {
  const at = r.events.filter((e) => e.from_account === r.peer && s(e.body.lang)).reduce<AskRec['events'][number] | null>((a, e) => (a && a.server_ms > e.server_ms ? a : e), null);
  return at ? langOf(s(at.body.lang)) : undefined;
}
/** The 'decided' sentence sent to them and the lines recorded as 'decided, no change': in their language, including the punctuation; if their language is unknown, use mine */
const inTheirs = (r: Pick<AskRec, 'events' | 'peer'>) => {
  const lng = theirLang(r);
  return lng ? { lng } : {};
};
const toldOne = (r: AskRec, d: { text: string; chose: string }, tr: Tr) => tr('ask.review.toldOne', { what: d.text, chose: d.chose, ...inTheirs(r) });
export const toldNote = (r: AskRec, diffs: { text: string; chose: string }[], tr: Tr) => tr('ask.review.toldNote', { n: diffs.length, list: diffs.map((d) => toldOne(r, d, tr)).join(tr('ask.review.toldSep', inTheirs(r))), ...inTheirs(r) });
export const toldFixed = (r: AskRec, diffs: { text: string; chose: string }[], tr: Tr): string[] => {
  const was = Array.isArray(r.f.fields.fixed) ? (r.f.fields.fixed as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  return [...was, ...diffs.map((d) => toldOne(r, d, tr)).filter((x) => !was.includes(x))];
};
/** Opening one item: the sentence sent to them when sending back or asking them to check (in their language, spec 2.4 item 4); only when not yet tapped and the two sides' languages differ.
 * If it does not mean the same as the explanation above (replaced by a fixed phrase), one more line with its meaning follows */
export function sayLine(r: AskRec, l: Pick<ReviewLine, 'item_id' | 'mark' | 'tone'>, name: string, tr: Tr): string | null {
  if ((l.mark !== 'doubt' && l.mark !== 'missing') || l.tone !== 'orange' || !checkFresh(r)) return null;
  const c = r.self.check!.items.find((x) => x.item_id === l.item_id);
  const say = s(c?.say);
  if (!say) return null;
  const line = tr('ask.review.willSay', { name, x: say });
  const means = meaningOf(r.self.gloss, say);
  return means && !(s(c!.note) ?? '').startsWith(means) ? addMeaning(line, means, tr) : line;
}
/** 'Follow what {name} does now': pick the first option for every point (only a selection, still changeable) */
export const pickAllFirst = (lines: DecideLine[], picks: Picks): Picks => Object.fromEntries([...Object.entries(picks), ...lines.map((d) => [d.decision_id, { chose: d.options[0] ?? d.chose }] as const)]);
/** 'Decided' is tappable: every point is decided (a self-written one must not be empty) */
export const allPicked = (lines: DecideLine[], picks: Picks): boolean => lines.length > 0 && lines.every((d) => !!picks[d.decision_id]?.chose.trim());

/** Selections for 'waiting for you to decide' are stored per delivery (the other side renumbers from dc_1 each delivery, so one delivery's choice must not leak into the next): get this delivery's */
export const picksFor = (store: Record<string, Picks>, r: Pick<AskRec, 'f'>): Picks => store[r.f.deliver?.event_id ?? ''] ?? {};
/** Record this one; other rounds are left alone */
export const withPicks = (store: Record<string, Picks>, r: Pick<AskRec, 'f'>, p: Picks): Record<string, Picks> => ({ ...store, [r.f.deliver?.event_id ?? '']: p });

/** The send-back block has nothing ticked by default (requirement: send-back item 6) */
export const rejectDefault = (_lines: ReviewLine[]): string[] => [];

/** The sentence I said in chat when I sent back, the line above the bubble '{title} · you sent back {N}'. Returns null if it was not said when sending back */
/** namename: when they sent mine back (the taker side) write '{title} · {name} sent back' */
export function rejectSource(r: Pick<AskRec, 'ask_id' | 'events' | 'f' | 'mine'>, m: { dir: string; text?: string | null; context?: { ask_id?: string } }, tr: Tr, name = ''): string | null {
  if (m.dir !== (r.mine ? 'out' : 'in') || m.context?.ask_id !== r.ask_id || !m.text?.trim()) return null;
  for (let k = r.events.length - 1; k >= 0; k--) {
    const b = r.events[k].body as Record<string, any>;
    if (b.type !== 'ask.review' || b.outcome !== 'reject' || typeof b.note !== 'string' || b.note.trim() !== m.text.trim()) continue;
    const n = (Array.isArray(b.items) ? b.items : []).filter((i: any) => i?.verdict === 'not_done').length;
    if (!n) return null;
    if (!r.mine) return `${String(r.f.fields.title ?? '')} · ${tr('ask.lBack', { name })}`;
    return tr('ask.review.backSource', { title: String(r.f.fields.title ?? ''), n });
  }
  return null;
}
