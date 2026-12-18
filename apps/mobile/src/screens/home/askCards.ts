// Contacts' things in the home page 'Needs you' (fourteen kinds; the phone's copy).
// A thing, a draft, or an add-contact request -> one card (one per thing, ordered by time, in the same list as the window cards); once finished (wherever it was finished) it can no longer be derived, so the card closes by itself.
// A card does not say how long it has waited, only the clock time. The clone kinds (visitors, follow-up questions...) are derived in people/cloneCards.ts and passed in. Pure functions, tested in Node.
import { coreSaid } from '../../people/ask/coreSaid.ts';
import type { AskRec } from '../../people/ask/book.ts';
import type { Draft, TakeInfo } from '../../people/ask/types.ts';
import { checkFresh, summary } from '../ask/reviewModel.ts';
import { dueLabel, restateOff } from '../../people/ask/view.ts';
import { tierNow, type CloneLook } from '../../people/clone.ts';
import type { ContactView } from '../../people/model.ts';
import { isWeb } from '../../people/repo.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

export type AskKind =
  | 'accept' // the other side hands off a thing, waiting for me to accept
  | 'mismatch' // I tapped 'discuss the requirements', and after reading, the clone does not match
  | 'answered' // I said something while discussing the requirements, and the other side replied
  | 'escalated' // the other side's clone asked something my clone could not answer
  | 'deliver' // my side is done, waiting for me to deliver
  | 'questions' // before I hand off, the clone asks me first
  | 'draft' // the clone has written it, waiting for me to send
  | 'review' // the other side delivered, waiting for me to review
  | 'contact' // someone requests to add me
  | 'evidence' // the other side asks me to check properly (I am the one doing the work)
  | 'redeliver' // the clone finished checking / fixing, waiting for me to deliver again
  | 'rework' // the other side sent it back (I am the one doing the work)
  | 'pickProject' // the clone is not sure which project to open it in
  | 'declined' // the other side did not accept what I handed off (one that was accepted and then stopped is the same kind)
  | 'asked' // the other side asked me in person directly (to=human)
  | 'paused' // after starting (or before accepting) the clone stopped, waiting for my tap
  | 'askHeld' // the clone wrote a question for the other side, waiting for my nod
  | 'workAnswered' // the question the window asked the other side has been answered, waiting for me to let Claude carry on
  | 'other' // the box at the top of the chat says it needs my decision and there is no matching kind here: follow that row (nothing is missed)
  | 'person'; // one card per person: their messages I have not seen or answered and the things from them are combined into one card (personCards)
/** The clone kinds: how they are derived is in people/cloneCards.ts. 'Make one more' (the allowed count is used up but I want more) is added when the computer has such a reminder */
export type CloneKind = 'visitorAsk' | 'fillIn' | 'intro' | 'draftSay' | 'meet' | 'quote' | 'buildMore';

export type HomeAsk = {
  /** Card id: `ask:{kind}:{thing}`, `draft:{draft}`, `req:{request}` */
  id: string;
  /** Which round this is (tapping 'Later' records it): changes only when something new comes from the other side (a new question, delivered once more); the computer resending a step does not change it */
  round: string;
  kind: AskKind | CloneKind;
  /** Clone kinds: which reminder card, which sentence */
  clone_id?: string;
  /** When opening the chat, stop on this item (recap: the card the clone made) */
  focus?: string;
  ask_id?: string;
  draft_id?: string;
  request_id?: string;
  /** The other side (used for avatar and name) */
  peer: string;
  /** A person from the web (the first line says '{name} · web') */
  web?: boolean;
  project?: string;
  /** Second line: the thing's name; for add-contact '{name} wants to add you as a contact' */
  title: string;
  /** The two words after 'Needs you' */
  need: string;
  /** The grey text after 'Needs you  {what to do}' when collapsed */
  gray: string;
  /** When expanded: one bolder sentence, one or two grey lines below, a numbered list one question per line */
  head: string;
  lines: string[];
  list?: string[];
  /** The solid orange button */
  go: string;
  /** When it started waiting for me (for ordering, and the clock time on the right) */
  since: number;
};

export type Inputs = {
  asks: AskRec[];
  drafts: Draft[];
  requests: { request_id: string; from_account: string; from_email: string | null; via: string; note?: string; created_ms: number }[];
  /** What the other side is called (nickname, name, email) */
  nameOf: (account: string) => string;
  /** The reception tier set for this person (me / receive / receive_work); if not given treated as 'I handle it myself' */
  tierOf?: (account: string) => string;
  now: number;
  tr: Tr;
  /** The row of the box at the top of the chat (askRow and draftRow in people/ask/view.ts): whether the card shows and the text on the button follow it */
  rowOf?: (r: AskRec) => RowText | null;
  draftRowOf?: (d: Draft) => RowText | null;
  /** The clone kinds (people/cloneCards.ts); empty when the clone is not awakened */
  clone?: HomeAsk[];
};
export type RowText = { line3?: string; button?: string; urgent: boolean };
/** The button text follows that row. The grey text uses the home page's own: it already says 'Accept' and 'Review' in front, so copying that row's 'waiting for you to accept' / 'waiting for you to review' over would say it twice (as in the HomeKinds mockup);
 * both say the same thing, and askConsistency.test.ts checks them one kind at a time */
const withRow = (c: HomeAsk, row: RowText | null | undefined): HomeAsk => (row?.urgent && row.button ? { ...c, go: row.button } : c);

const PRE = new Set(['sent', 'clarifying', 'awaiting_accept']);

const titleOf = (r: AskRec) => String(r.f.fields.title ?? '');
const projectOf = (r: AskRec) => r.self.project ?? r.f.accept?.project ?? r.self.take?.project ?? (typeof r.f.fields.project_hint === 'string' ? r.f.fields.project_hint : undefined);
const sinceOf = (r: AskRec, take = false) => (take && r.self.take?.at) || r.f.state_since || r.f.last_event_at || 0;

/** Which tier applies to this person now (people/clone.ts tierNow: not awakened or offline both mean 'I handle it myself', and never chosen means 'clone receives') */
export const tierOf = (contacts: readonly ContactView[], account: string, look: CloneLook): string => tierNow(contacts.find((x) => x.account_id === account), look);

/** The id of the latest interaction of some kind on this thing (used for 'this round') */
const lastId = (r: AskRec, type: string): string => {
  for (let k = r.events.length - 1; k >= 0; k--) if (r.events[k].body.type === type) return r.events[k].msg_id;
  return '';
};
/** The tap I made on the taker page that the computer has not answered yet (self.tap; absent when not merged in) */
const tapOf = (r: AskRec): string | undefined => (r.self as { tap?: { what?: string } }).tap?.what;
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
/** The sentence the other side replied with: taken by the answer_msg_id the computer gave; if not found, use the last thing they said themselves about this */
function answerText(r: AskRec, take: TakeInfo | undefined): string {
  const textOf = (b: Record<string, any>) => str(b.text) || str(b.answer) || str(b.note);
  const id = take?.answer_msg_id;
  const hit = typeof id === 'string' ? r.events.find((e) => e.msg_id === id) : undefined;
  if (hit && textOf(hit.body)) return textOf(hit.body);
  const last = [...r.events].reverse().find((e) => e.from_account === r.peer && e.body.by !== 'clone' && e.body.type !== 'ask.brief' && textOf(e.body));
  return last ? textOf(last.body) : '';
}
const ENDED = ['accepted', 'accepted_partial', 'declined', 'cancelled', 'given_up'];

/** Whether a thing needs me now and which kind (one card per thing). Matches one for one when the box at the top of the chat turns orange (the taker side matches needsMe in incomingView).
 * Each card carries 'this round' (round, recorded by 'Later'): taken by card kind: a reply takes the sentences waiting for my answer, a review takes this delivery, a change or check takes that review,
 * and the other side reporting progress once or the computer resending a step does not count as a new round */
export function askCard(r: AskRec, o: Omit<Inputs, 'asks' | 'drafts' | 'requests'>): HomeAsk | null {
  const { tr, now } = o;
  const f = r.f;
  if (r.self.ignored || !f.state) return null;
  const name = o.nameOf(r.peer);
  // handed off by a web visitor: the first line says '{name} · web'
  const base = { ask_id: r.ask_id, peer: r.peer, project: projectOf(r), title: titleOf(r), ...(isWeb(r.peer) ? { web: true } : {}) };
  const card = (kind: AskKind, x: Omit<HomeAsk, 'id' | 'kind' | 'peer' | 'title' | 'ask_id' | 'since' | 'round'> & { since?: number; round?: string }): HomeAsk => ({ ...base, id: `ask:${kind}:${r.ask_id}`, kind, since: x.since ?? sinceOf(r), ...x, round: x.round ?? `${kind}:${f.version}`, project: x.project ?? base.project });
  const myRole = r.mine ? 'sender' : 'taker';
  // how far the computer reports the taker side has got: after being sent back or asked to check, if the computer has not caught up (the reported step is earlier than the review), that step does not count
  const take = r.self.take && (!f.review || (r.self.take.at ?? 0) >= f.review.at_ms) ? r.self.take : undefined;
  const tap = tapOf(r);
  const step = take?.step;
  const nItems = f.items.length;
  const tier = o.tierOf?.(r.peer) ?? 'me';
  const goSee = tr('home.ask.goSee');

  // needs me in person: the other side's clone asked something my clone could not answer, or the other side asked me directly (to=human)
  const waiting = f.questions.filter((q) => q.who !== myRole && !q.answer && (q.escalated || q.to === 'human'));
  if (waiting.length && !ENDED.includes(f.state)) {
    const round = `q:${waiting.map((q) => q.question_id).join(',')}`;
    const esc = waiting.filter((q) => q.escalated);
    if (esc.length) return card('escalated', { need: tr('home.ask.needReply'), gray: tr('home.ask.cloneAsked', { name, n: esc.length }), head: tr('home.ask.cloneAsks', { name }), lines: [esc[0].text, tr('home.ask.cloneCant')], go: tr('home.ask.goReply'), since: esc[0].escalated!.at_ms, round });
    return card('asked', { need: tr('home.ask.needReply'), gray: tr('home.ask.humanAsked', { name, n: waiting.length }), head: tr('home.ask.humanAsks', { name }), lines: [waiting[0].text], go: tr('home.ask.goReply'), since: waiting[0].at_ms, round });
  }

  if (r.mine) {
    if (f.state === 'delivered') {
      // delivered directly by the other side's clone and the other side has not looked yet: does not wait for me (end of 2.2)
      if (f.delivered_by_clone && !f.taker_seen_ok) return null;
      const prev = f.review && f.deliver && f.review.at_ms < f.deliver.at_ms ? f.review.body?.outcome : null;
      let gray: string;
      let head: string;
      if (checkFresh(r)) {
        const v = r.self.check!.items;
        const s = summary(v.filter((x) => x.verdict === 'ok').length, v.filter((x) => x.verdict === 'missing').length, v.filter((x) => x.verdict !== 'ok' && x.verdict !== 'missing').length, tr);
        gray = prev === 'needs_evidence' ? tr('home.ask.redoProof') : prev === 'reject' ? tr('home.ask.redoFixed') : s.replace(/[。.]$/, '');
        head = tr('home.ask.deliveredSum', { name, sum: s });
      } else {
        gray = prev === 'needs_evidence' ? tr('home.ask.redoProof') : prev === 'reject' ? tr('home.ask.redoFixed') : tr('home.ask.deliveredWait');
        head = tr('home.ask.delivered', { name });
      }
      return card('review', { need: tr('home.ask.needReview'), gray, head, lines: [], go: tr('home.ask.goReview'), since: f.deliver?.at_ms, round: `deliver:${f.deliver?.event_id ?? ''}` });
    }
    if (f.state === 'declined' && !r.self.known && !r.self.replaced_by) {
      const why = f.decline?.reason;
      return card('declined', { need: tr('home.ask.needDecide'), gray: tr('home.ask.declined', { name }), head: tr('home.ask.declinedHead', { name }), lines: [why ? tr('home.ask.said', { name, said: why }) : tr('home.ask.noReason', { name })], go: goSee, round: `decline:${lastId(r, 'ask.decline')}` });
    }
    // the other side accepted then stopped (the box at the top also turns orange, '{name} stopped'): same kind as not accepted, tapping goes in to switch person or just acknowledge
    if (f.state === 'given_up' && !r.self.known && !r.self.replaced_by) {
      const why = f.giveup?.note;
      return card('declined', { need: tr('home.ask.needDecide'), gray: tr('ask.stopped', { name }), head: tr('ask.stopped', { name }), lines: [why ? tr('home.ask.said', { name, said: why }) : tr('home.ask.noReason', { name })], go: goSee, round: `giveup:${lastId(r, 'ask.giveup')}` });
    }
    // the understanding restated by the other side's clone, which my clone checked and found not matching (self.ask.restate; if it matches no disturbance, only a mismatch shows this card)
    // a new version of the requirements (later than this restatement) closes it; a new restatement recomputes it (the same judgement as the box at the top, view.ts restateOff)
    const rs = r.self.restate;
    if (rs && restateOff(r)) {
      return card('mismatch', { need: tr('home.ask.needDecide'), gray: tr('home.ask.restateOff', { name }), head: tr('home.ask.restateHead', { name }), lines: rs.note ? [rs.note] : [], go: goSee, since: rs.at, round: `restate:${rs.event_id}` });
    }
    return null;
  }

  // ---- // ---- things handed to me (in the order of incomingView: stopped > starting work > pick project > want to ask the other side > others)
  if (ENDED.includes(f.state)) return null;
  const pick = () => card('pickProject', { need: tr('home.ask.needProject'), gray: tr('home.ask.pickGray'), head: tr('home.ask.pickHead'), lines: [tr('home.ask.pickNote')], go: tr('home.ask.goPick'), since: sinceOf(r, true), round: `pick:${f.version}` });
  // stopped waiting for my tap (possible before or after accepting; one before accepting is not written as 'waiting for you to accept')
  if (step === 'paused' && tap !== 'continue_in_task') {
    const note = str(take?.note);
    const said = coreSaid(note, tr); // the computer's sentences that exist only in Chinese are replaced with the UI language
    return card('paused', { need: tr('home.ask.needGoOn'), gray: said || tr('home.ask.pausedGray'), head: tr('home.ask.pausedHead'), lines: said ? [said] : [], go: goSee, since: sinceOf(r, true), round: `paused:${f.version}:${note}` });
  }
  if (tap === 'start_in') return null;
  if (step === 'wait_project' && tap !== 'put_off') return pick();
  // the clone (or window) wrote a question for the other side, waiting for my nod (only looks at words.about)
  const words = take?.words;
  const askHeld = words?.about === 'question' && tap !== 'send_question';
  const heldCard = () => {
    const said = str(words?.text);
    return card('askHeld', { need: tr('home.ask.needNod'), gray: tr('home.ask.askHeldGray', { name }), head: tr('home.ask.askHeldHead', { name }), lines: [...(said ? [said] : []), tr('home.ask.askHeldNote')], go: goSee, since: sinceOf(r, true), round: `held:${said}` });
  };

  if (PRE.has(f.state)) {
    if (askHeld) return heldCard();
    // the two clone-receiving tiers: the clone is checking with the other side, not waiting for me
    if (tier !== 'me' && step && ['reading', 'asking', 'ask_held'].includes(step)) return null;
    const st = tap === 'discuss' ? 'discussing' : tap === 'sent' ? 'discussed' : step;
    if (st === 'discussing' || st === 'discussed') return null;
    if (st === 'discuss') {
      const ms = take?.mismatches ?? [];
      const m = ms[0];
      if (ms.length) return card('mismatch', { need: tr('home.ask.needDecide'), gray: tr('home.ask.mismatchN', { n: ms.length }), head: tr('home.ask.mismatchHead', { n: ms.length }), lines: m ? [tr('home.ask.theyWrote', { name, what: m.theirs }), ...(m.mine ? [tr('home.ask.cloneSaw', { what: m.mine })] : [])] : [], go: goSee, since: sinceOf(r, true), round: `discuss:${f.version}:${ms.map((x) => x.theirs).join('|')}` });
    }
    if (st === 'answered') {
      const said = answerText(r, take);
      return card('answered', { need: tr('home.ask.needAccept'), gray: f.version > 1 ? tr('home.ask.answered', { name, v: f.version }) : tr('home.ask.workAnswered', { name }), head: tr('home.ask.answeredHead', { name }), lines: [...(said ? [said] : []), ...(f.version > 1 ? [tr('home.ask.answeredNote', { v: f.version })] : [])], go: goSee, since: sinceOf(r, true), round: `answered:${take?.answer_msg_id ?? f.version}` });
    }
    const due = dueLabel(f.fields.due_at, { tr, now });
    const est = typeof f.fields.estimate === 'string' && f.fields.estimate.trim() ? f.fields.estimate.trim() : null;
    const fit = st === 'discuss';
    return card('accept', {
      need: tr('home.ask.needAccept'),
      gray: fit ? tr('home.ask.allFit') : due ? tr('home.ask.fromDue', { name, due }) : tr('home.ask.from', { name }),
      head: String(f.fields.one_line ?? ''),
      lines: [[est ? tr('home.ask.est', { est }) : null, due ?? null, nItems ? tr('home.ask.items', { n: nItems }) : null].filter(Boolean).join(' · ')].filter(Boolean),
      go: goSee,
      round: `accept:${f.version}`,
    });
  }
  if (f.state === 'working') {
    if (tap === 'deliver') return null;
    const sum = (n: number, total: number) => (n === total ? tr('home.ask.allOk', { n: total }) : tr('home.ask.someOk', { i: n, n: total }));
    const reviewRound = `review:${lastId(r, 'ask.review')}`;
    if (step === 'wait_deliver') {
      const checks = take?.checks ?? [];
      const ok = checks.filter((c) => c.verdict === 'ok').length;
      // the two clone-receiving tiers: all done and not blocked, the clone delivers directly, not waiting for me
      if (tier !== 'me' && !base.web && ok === checks.length && !take?.held) return null;
      // the computer did not bring a comparison result: do not write 'all done', only say finished
      const s = checks.length ? sum(ok, nItems) : tr('home.ask.notChecked');
      if (f.mark) {
        // after being asked to check / sent back, the clone has fixed it and waits for me to deliver again
        const gray = f.mark === 'awaiting_evidence' ? tr('home.ask.proofDone') : tr('home.ask.fixDone');
        // drop the full stop at the end of the sentence (one is added later); after a send-back that was fixed, write 'changed this time', not 'checked'
        const what = str(take?.delivery?.summary).replace(/[。.！!\s]+$/, '');
        return card('redeliver', { need: tr('home.ask.needDeliver'), gray, head: what ? tr(f.mark === 'awaiting_evidence' ? 'home.ask.proofWhat' : 'ask.in.thisTime', { what }) : gray, lines: [`${s} · ${tr('home.ask.youSend', { name })}`], go: goSee, since: sinceOf(r, true), round: `re:${reviewRound}` });
      }
      const done = checks.length ? { gray: tr('home.ask.doneSum', { sum: s }), head: tr('home.ask.doneHead', { sum: s }) } : { gray: tr('home.ask.doneNoCheck'), head: tr('home.ask.doneNoCheck') };
      // a person from the web cannot see deliveries: I have to go and say it myself
      return card('deliver', { need: tr(base.web ? 'home.ask.needTell' : 'home.ask.needDeliver'), ...done, lines: [tr(base.web ? 'home.ask.webDone' : 'home.ask.youSend', { name })], go: goSee, since: sinceOf(r, true), round: `deliver:${f.version}` });
    }
    // the other side asked me to check / sent back, and the clone is not yet checking or fixing: waiting for my tap
    const reworking = (step === 'reworking' && tap !== 'stop_rework') || tap === 'rework';
    if (f.mark && f.review && !reworking) {
      const items = (Array.isArray(f.review.body?.items) ? f.review.body.items : []) as { item_id: string; verdict: string; note?: string }[];
      const textOf = (id: string) => f.items.find((x) => x.item_id === id)?.text ?? '';
      if (f.mark === 'awaiting_evidence') {
        const need = items.filter((x) => x.verdict === 'need_proof');
        const first = need[0];
        return card('evidence', { need: tr('home.ask.needProof'), gray: tr('home.ask.cantTell', { name, n: need.length }), head: tr('home.ask.cantTellHead', { name, what: first?.note ?? '' }), lines: [...(first ? [tr('home.ask.thisOne', { text: textOf(first.item_id) })] : []), tr('home.ask.notBack')], go: goSee, since: f.review.at_ms, round: reviewRound });
      }
      const back = items.filter((x) => x.verdict === 'not_done');
      const said = typeof f.review.body?.note === 'string' ? f.review.body.note : '';
      return card('rework', { need: tr('home.ask.needFix'), gray: tr('home.ask.backN', { name, n: Math.max(1, back.length) }), head: said ? tr('home.ask.said', { name, said }) : tr('home.ask.backN', { name, n: Math.max(1, back.length) }), lines: back[0] ? [tr('home.ask.backOne', { text: textOf(back[0].item_id) })] : [], go: goSee, since: f.review.at_ms, round: reviewRound });
    }
    if (f.mark && reworking) return null;
    if (askHeld) return heldCard();
    // the question the window asked the other side has been answered, waiting for me to let Claude carry on
    if ((step === 'answered' || take?.answered) && tap !== 'continue_in_task') {
      const said = answerText(r, take);
      return card('workAnswered', { need: tr('home.ask.needGoOn'), gray: tr('home.ask.workAnswered', { name }), head: tr('home.ask.answeredHead', { name }), lines: [...(said ? [said] : []), tr('home.ask.workAnsweredNote')], go: goSee, since: sinceOf(r, true), round: `wanswer:${take?.answer_msg_id ?? ''}` });
    }
  }
  return null;
}

/** A draft before hand-off: the clone asks me first, or has written it and waits for me to send */
export function draftCard(d: Draft, o: Omit<Inputs, 'asks' | 'drafts' | 'requests'>): HomeAsk | null {
  const { tr, now } = o;
  const name = o.nameOf(d.to);
  const base = { draft_id: d.draft_id, peer: d.to, project: d.project_name ?? d.project, since: d.updated_ms };
  if (d.stage === 'asking' && d.questions.length) {
    return { ...base, id: `draft:${d.draft_id}`, round: `q:${d.questions.map((q) => q.text).join('|')}`, kind: 'questions', title: d.early_title ?? d.said, need: tr('home.ask.needAnswer', { n: d.questions.length }), gray: tr('home.ask.askFirst'), head: tr('home.ask.askFirstHead'), lines: [], list: d.questions.map((q) => q.text), go: tr('home.ask.goAnswer') };
  }
  if (d.stage === 'ready' && d.brief && !d.revise_of) {
    const b = d.brief;
    const due = dueLabel(b.due_at, { tr, now });
    const meta = [tr('home.ask.toWho', { name }), b.estimate ? tr('home.ask.est', { est: b.estimate }) : null, due ?? null, b.items.length ? tr('home.ask.items', { n: b.items.length }) : null].filter(Boolean).join(' · ');
    return { ...base, id: `draft:${d.draft_id}`, round: `ready:${b.title}:${b.items.length}`, kind: 'draft', title: b.title, need: tr('home.ask.needSend'), gray: tr(d.edit && d.changes ? 'home.ask.rewritten' : 'home.ask.written'), head: b.one_line, lines: [meta], go: tr('home.ask.goSee') };
  }
  return null;
}

/** Add a card by that row (when that row has turned orange and it cannot be derived which kind it is) */
function boxCard(r: AskRec, o: Pick<Inputs, 'tr'>, row: RowText): HomeAsk {
  return { id: `ask:other:${r.ask_id}`, round: `other:${r.f.version}:${row.line3 ?? ''}`, kind: 'other', ask_id: r.ask_id, peer: r.peer, project: projectOf(r), title: titleOf(r), need: o.tr('home.ask.needDecide'), gray: row.line3 ?? '', head: row.line3 ?? '', lines: [], go: row.button ?? o.tr('home.ask.goSee'), since: sinceOf(r, true) };
}
/** Whether a thing shows a card depends only on the row of the box at the top of the chat (what I handed off: askRow; what was handed to me: the taker row, which is needsMe): shown if orange, not shown if not,
 * and the home page does not run a separate judgement; this decides which kind, the grey text, the extra lines when expanded, and 'this round'. If that row is not given (tests, not yet hooked up) it derives by itself here */
export function cardOf(r: AskRec, o: Omit<Inputs, 'asks' | 'drafts' | 'requests'>, row?: RowText | null): HomeAsk | null {
  if (row === undefined) return askCard(r, o);
  if (!row?.urgent) return null;
  return withRow(askCard(r, o) ?? boxCard(r, o, row), row);
}
export function draftCardOf(d: Draft, o: Omit<Inputs, 'asks' | 'drafts' | 'requests'>, row?: RowText | null): HomeAsk | null {
  if (row === undefined) return draftCard(d, o);
  if (!row?.urgent) return null;
  const c = draftCard(d, o);
  return c ? withRow(c, row) : null;
}

/** The contact cards in the home page 'Needs you', ordered by time (newest on top, the same ordering as window cards) */
export function homeAsks(x: Inputs): HomeAsk[] {
  const o = { nameOf: x.nameOf, tierOf: x.tierOf, now: x.now, tr: x.tr };
  const out: HomeAsk[] = [...(x.clone ?? [])];
  for (const r of x.asks) {
    const c = cardOf(r, o, x.rowOf ? x.rowOf(r) : undefined);
    if (c) out.push(c);
  }
  for (const d of x.drafts) {
    const c = draftCardOf(d, o, x.draftRowOf ? x.draftRowOf(d) : undefined);
    if (c) out.push(c);
  }
  for (const q of x.requests) {
    const web = q.via === 'public_link' || q.via === 'public_name';
    const name = x.nameOf(q.from_account);
    out.push({ id: `req:${q.request_id}`, round: q.request_id, kind: 'contact', request_id: q.request_id, peer: q.from_account, web, title: x.tr('home.ask.wantsAdd', { name }), need: x.tr('home.ask.needAgree'), gray: web ? (q.note ?? '') : (q.from_email ?? ''), head: web ? (q.note ?? '') : (q.from_email ?? ''), lines: web && q.from_email ? [x.tr('home.ask.fromLink', { email: q.from_email })] : [], go: x.tr('home.ask.agree'), since: q.created_ms });
  }
  return out.sort((a, b) => b.since - a.since);
}

/** Sorted into the same list as the window cards: all by time, newest on top */
export function mixAsks<R extends { since: number }>(rows: R[], asks: HomeAsk[]): (R & { ask?: HomeAsk })[] {
  return [...rows, ...asks.map((ask) => ({ ask, since: ask.since }) as unknown as R & { ask: HomeAsk })].sort((a, b) => b.since - a.since);
}

/** The kinds sent by others and waiting for me (home page shows new messages from others, all types, one card per person, closed once seen or replied).
 * The others (the clone wrote it and waits for me to send, asked me before handing off, done and waiting for me to deliver, not sure where to open...) are my own clone waiting for my tap and stay one card per thing.
 * An add-contact request also comes from others, but 'agree' is tapped on the card, so it stays a separate card (counted within one per person, at most three cards together) */
export const FROM_THEM: ReadonlySet<HomeAsk['kind']> = new Set<HomeAsk['kind']>(['accept', 'answered', 'escalated', 'review', 'evidence', 'rework', 'declined', 'asked', 'workAnswered', 'visitorAsk', 'intro', 'buildMore']);

/** At most how many people the home page shows (if more, it says how many more, and tapping goes to contacts) */
export const PEOPLE_MAX = 3;

/** One person: how many of their messages were not seen, what the last one says, and when */
export type PersonIn = { peer: string; unread: number; text: string; at: number };

/** One card per person: their messages I have not seen or answered (ones the clone replied to are already cleared, store.ts), plus things from them that arrived after I saw the chat (seenAt).
 * The bold text is the newest of them; the words after 'Needs you' follow that one; if there are more it writes 'N more'. Tapping goes to the chat with them */
export function personCards(people: readonly PersonIn[], theirs: readonly HomeAsk[], seenAt: (peer: string) => number, tr: Tr): (HomeAsk & { count: number })[] {
  const peers = new Set([...people.filter((p) => p.unread > 0).map((p) => p.peer), ...theirs.map((c) => c.peer)]);
  const out: (HomeAsk & { count: number })[] = [];
  for (const peer of peers) {
    const p = people.find((x) => x.peer === peer && x.unread > 0);
    const items = theirs.filter((c) => c.peer === peer && c.since > seenAt(peer)).sort((a, b) => b.since - a.since);
    if (!p && !items.length) continue;
    const count = (p?.unread ?? 0) + items.length;
    const top = items[0];
    const msgFirst = !!p && (!top || p.at >= top.since);
    const more = count > 1 ? tr('home.ask.moreFrom', { n: count - 1 }) : '';
    const lines = [...(p ? [msgFirst ? '' : p.text] : []), ...items.slice(msgFirst ? 0 : 1).map((c) => `${c.need.split(' · ').pop()} · ${c.title}`)].filter(Boolean).slice(0, 3);
    out.push({
      id: `who:${peer}`,
      // the round recorded by 'Later': if they say something more or send another thing, it returns to 'Needs you'
      round: `${p?.unread ?? 0}:${p?.at ?? 0}:${items.map((c) => c.round).join(',')}`,
      kind: 'person',
      peer,
      ...(isWeb(peer) ? { web: true } : {}),
      title: msgFirst ? p!.text : top.title,
      need: msgFirst ? tr('home.ask.needReply') : top.need,
      gray: more || (msgFirst ? '' : top.gray),
      head: '',
      lines,
      go: msgFirst || !top ? tr('home.ask.goReply') : top.go,
      since: Math.max(p?.at ?? 0, top?.since ?? 0),
      count,
      // only one thing and no message: tapping follows that thing (goes to that thing's page)
      ...(!p && items.length === 1 ? { ask_id: top.ask_id, draft_id: top.draft_id, clone_id: top.clone_id, focus: top.focus, kind: top.kind, id: top.id, round: top.round } : {}),
    });
  }
  return out.sort((a, b) => b.since - a.since);
}

/** What goes in the home page 'Needs you' and 'Handle later': one card per person for things from others (an add-contact request also counts as a person), newest on top, at most PEOPLE_MAX people,
 * and for the ones that do not fit it counts how many more items there are; my own side stays one card per thing. Ones tapped 'Later' go to 'Handle later' (add-contact requests do not) */
export function splitHome(all: readonly HomeAsk[], said: readonly PersonIn[], seenAt: (peer: string) => number, isLater: (c: HomeAsk) => boolean, tr: Tr): { now: HomeAsk[]; later: HomeAsk[]; more: { items: number; people: number } } {
  const persons = [...personCards(said, all.filter((c) => FROM_THEM.has(c.kind)), seenAt, tr), ...all.filter((c) => c.kind === 'contact').map((c) => ({ ...c, count: 1 }))].sort((a, b) => b.since - a.since);
  const shown = persons.filter((c) => c.kind === 'contact' || !isLater(c));
  const rest = shown.slice(PEOPLE_MAX);
  const mine = all.filter((c) => c.kind !== 'contact' && !FROM_THEM.has(c.kind));
  const bySince = (a: HomeAsk, b: HomeAsk) => b.since - a.since;
  return {
    now: [...shown.slice(0, PEOPLE_MAX), ...mine.filter((c) => !isLater(c))].sort(bySince),
    later: [...persons.filter((c) => c.kind !== 'contact' && isLater(c)), ...mine.filter((c) => isLater(c))].sort(bySince),
    more: { items: rest.reduce((n, c) => n + c.count, 0), people: rest.length },
  };
}
