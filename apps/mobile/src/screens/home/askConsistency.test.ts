// The same thing is described consistently in three places (needed when the dispatcher merged): the taker page 'needs me' (needsMe), the row of the box at the top of the chat (the taker row / askRow),
// and the home page 'Needs you' card (cardOf in askCards.ts). Run dozens of states together: turns orange <=> needs me <=> the home page has a card; when there is a card the button text is the same, and the grey text means the same as that row
// but does not repeat the word at the front of the home page (the front says 'Accept', so the back does not say 'waiting for you to accept' again): what each of the two places says is listed kind by kind in SAID, and either side changing must be re-checked here;
// here it is recognised which kind it is (it does not fall to the card added by that row). Uses the real English language file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foldAsk, type AskEvent } from '../../people/ask/fold.ts';
import type { AskRec } from '../../people/ask/book.ts';
import type { AskSelf, TakeMsg } from '../../people/ask/types.ts';
import { askRow } from '../../people/ask/view.ts';
import { trEn as tr } from '../../people/testTr.test-helper.ts';
import { boxRowOf, incomingView, needsMe, type InCtx, type Tier } from '../ask/incomingView.ts';
import { cardOf, homeAsks } from './askCards.ts';

const S = 'a_sender';
const ME = 'a_me';
const ASK = 'ask_1';
const NOW = new Date(2026, 11, 11, 15, 0).getTime();
let n = 0;
const ev = (from: string, body: Record<string, unknown>): AskEvent => {
  n += 1;
  return { msg_id: `m_${String(n).padStart(4, '0')}`, server_ms: NOW - 3_600_000 + n * 1000, from_account: from, body: { schema: 1, ask_id: ASK, role: from === S ? 'sender' : 'taker', by: 'human', ...body } };
};
const ITEMS = [
  { item_id: 'it_1', text: 'Export button is visible in iPad two-column', level: 'must' },
  { item_id: 'it_2', text: 'Exported file name includes date', level: 'must' },
];
const brief = () => ev(S, { type: 'ask.brief', title: 'Change the export', one_line: 'fix the export', want: 'w', items: ITEMS });
const accept = () => ev(ME, { type: 'ask.accept' });
const deliver = (o: Record<string, unknown> = {}) => ev(ME, { type: 'ask.deliver', summary: 'all done', items: ITEMS.map((x) => ({ item_id: x.item_id, result: 'done', where: 'a', how_verified: 'b' })), ...o });
const review = (outcome: string, items: Record<string, unknown>[] = [], o: Record<string, unknown> = {}) => ev(S, { type: 'ask.review', outcome, items, ...o });
const take = (step: string, o: Partial<TakeMsg> = {}): TakeMsg => ({ step, read_version: 1, at: NOW, ...o });
const ok = ITEMS.map((x) => ({ item_id: x.item_id, verdict: 'ok' }));

function rec(mine: boolean, events: AskEvent[], self: AskSelf = {}): AskRec {
  return { ask_id: ASK, peer: S, mine, events, f: foldAsk(events, mine ? { sender: ME, taker: S } : { sender: S, taker: ME }), self };
}
const o = { nameOf: () => 'Li', now: NOW, tr };

/** The same thing: [the word at the front of the home page, the box at the top, the home page grey text] */
const SAID: Record<string, [string, string, string]> = {
  'handed to me/just arrived, I handle it': ['accept', 'Waiting for you to accept', 'From Li'],
  'handed to me/just arrived, clone reading (I handle it)': ['accept', 'Waiting for you to accept', 'From Li'],
  'handed to me/discussing requirements, mismatch': ['decide', 'Your clone read it. 1 thing doesn’t match', '1 thing doesn’t match'],
  'handed to me/discussing requirements, all match': ['accept', 'Your clone read it. Everything matches', 'Your clone read it. Everything matches'],
  'handed to me/other side replied during discussion': ['accept', 'Li replied', 'Li replied'],
  'handed to me/stopped before accepting': ['continue', 'Your clone stopped and is waiting for you', 'the quota for today is used up'],
  'handed to me/before accepting wants to ask the other side': ['approve', 'Your clone wants to ask Li something. Waiting for your OK', 'Your clone wants to ask Li something'],
  'handed to me/not sure which project to open in': ['pick project', 'Your clone isn’t sure which project to open this in', 'Your clone isn’t sure where to start it'],
  'handed to me/working, wants to ask the other side': ['approve', 'Your clone wants to ask Li something. Waiting for your OK', 'Your clone wants to ask Li something'],
  'handed to me/the question asked by the window was answered': ['continue', 'Li replied', 'Li replied'],
  'handed to me/stopped after starting': ['continue', 'Your clone stopped and is waiting for you', 'Your clone stopped and is waiting for you'],
  'handed to me/done, waiting for me to deliver (I handle it)': ['deliver', 'Done. Ready for you to deliver', 'Done: all 2 done'],
  'handed to me/done with some not met': ['deliver', '1 done, 1 not sure yet. Take a look', 'Done: 1 of 2 done'],
  'handed to me/other side asks me to check': ['check', 'Li asked you to check 1 item', 'Li isn’t sure about 1 item'],
  'handed to me/other side sent it back': ['fix', 'Li sent back 1 item', 'Li sent back 1 item'],
  'handed to me/other side asks me directly': ['reply', 'Li asked you a question', 'Li asked you 1 question'],
  'handed by me/the other side clone restatement mismatch': ['decide', 'Li’s clone understood it differently', 'Li’s clone understood it differently'],
  'handed by me/other side asks me directly': ['reply', 'Li asked you a question', 'Li asked you 1 question'],
  'handed by me/the other side clone asks, my clone cannot answer': ['reply', 'Li’s clone asked a question', 'Li’s clone asked 1 question'],
  'handed by me/other side delivered': ['review', 'Li delivered. Take a look', 'Delivered. Your clone is checking it'],
  'handed by me/the other side clone delivered directly, they have looked': ['review', 'Li delivered. Take a look', 'Delivered. Your clone is checking it'],
  'handed by me/checked and delivered again': ['review', 'Li checked. Take a look', 'Checked'],
  'handed by me/other side did not accept': ['decide', 'Li didn’t accept', 'Li didn’t accept'],
  'handed by me/other side stopped working': ['decide', 'Li stopped', 'Li stopped'],
};
function same(side: string, what: string, card: { need: string; gray: string }, line3?: string) {
  const word = card.need.split(' · ')[1];
  assert.deepEqual([word, line3, card.gray], SAID[`${side}/${what}`], `${what}: what each of the two places says (if it does not match what SAID lists, check together that the meaning is still the same)`);
  assert.ok(!card.gray.includes(word), `${what}: grey text does not repeat the leading word ${word}`);
}

// ---------------------------------------------------------------- // ---------------------------------------------------------------- handed to me by others: [description, events, what the computer reported, reception tier]
const TAKER: [string, () => AskEvent[], AskSelf, Tier?][] = [
  ['just arrived, I handle it', () => [brief()], {}],
  ['just arrived, clone reading (clone receives)', () => [brief()], { take: take('reading') }, 'receive'],
  ['just arrived, clone reading (I handle it)', () => [brief()], { take: take('reading') }],
  ['clone asking the other side (clone receives)', () => [brief()], { take: take('asking') }, 'receive_work'],
  ['discussing requirements, mismatch', () => [brief()], { take: take('discuss', { mismatches: [{ theirs: 'include the time zone', question: 'With the time zone or not?' }] }) }],
  ['discussing requirements, all match', () => [brief()], { take: take('discuss') }],
  ['discussion message sent, waiting for the other side', () => [brief()], { take: take('discussed') }],
  ['other side replied during discussion', () => [brief()], { take: take('answered', { answered: true }) }],
  ['stopped before accepting', () => [brief()], { take: take('paused', { note: 'the quota for today is used up' }) }],
  ['before accepting wants to ask the other side', () => [brief()], { take: take('ask_held', { words: { about: 'question', text: 'Should the export include the time zone?' } }) }],
  ['not sure which project to open in', () => [brief(), accept()], { take: take('wait_project', { projects: [{ name: 'a', device_id: 'd1' }, { name: 'b', device_id: 'd1' }] }) }],
  ['working', () => [brief(), accept()], { take: take('working') }],
  ['working, wants to ask the other side', () => [brief(), accept()], { take: take('working', { words: { about: 'question', text: 'Include the time zone?' } }) }],
  ['working, wants to ask, I tapped send', () => [brief(), accept()], { take: take('working', { words: { about: 'question', text: 'x' } }), tap: { what: 'send_question', at: NOW, base: NOW, sent: true } }],
  ['the question asked by the window was answered', () => [brief(), accept()], { take: take('answered', { answered: true }) }],
  ['stopped after starting', () => [brief(), accept()], { take: take('paused') }],
  ['stopped after starting, I tapped continue', () => [brief(), accept()], { take: take('paused'), tap: { what: 'continue_in_task', at: NOW, base: NOW, sent: true } }],
  ['clone comparing', () => [brief(), accept()], { take: take('checking') }],
  ['done, waiting for me to deliver (I handle it)', () => [brief(), accept()], { take: take('wait_deliver', { checks: ok, delivery: { items: [], delivery_id: 'dl_1' } }) }],
  ['done and all met (clone receives, delivers directly)', () => [brief(), accept()], { take: take('wait_deliver', { checks: ok, delivery: { items: [], delivery_id: 'dl_1' } }) }, 'receive_work'],
  ['done with some not met', () => [brief(), accept()], { take: take('wait_deliver', { checks: [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict: 'missing' }], delivery: { items: [], delivery_id: 'dl_1' } }) }],
  ['delivered, waiting for the other side to review', () => [brief(), accept(), deliver()], {}],
  ['other side asks me to check', () => [brief(), accept(), deliver(), review('needs_evidence', [{ item_id: 'it_2', verdict: 'need_proof' }])], {}],
  ['other side sent it back', () => [brief(), accept(), deliver(), review('reject', [{ item_id: 'it_2', verdict: 'not_done' }], { note: 'wrong' })], {}],
  ['after send-back the clone is fixing', () => [brief(), accept(), deliver(), review('reject', [{ item_id: 'it_2', verdict: 'not_done' }], { note: 'wrong' })], { take: take('reworking', { at: NOW + 1 }) }],
  ['other side asks me directly', () => [brief(), accept(), ev(S, { type: 'ask.question', question_id: 'q1', text: 'Can it be done by Friday?', to: 'human' })], { take: take('working') }],
  ['other side accepted', () => [brief(), accept(), deliver(), review('accept', ok)], {}],
  ['other side cancelled', () => [brief(), ev(S, { type: 'ask.cancel' })], {}],
  ['I did not accept', () => [brief(), ev(ME, { type: 'ask.decline', reason: 'no time' })], {}],
];

test('handed to me by others: the taker page needs-me, the box at the top and the home card agree across dozens of states', () => {
  const kinds = new Map<string, string>();
  for (const [what, evs, self, tier] of TAKER) {
    const r = rec(false, evs(), self);
    const c: InCtx = { r, name: 'Li', tier: tier ?? 'me', pc: 'awake', now: NOW };
    const v = incomingView(c, tr);
    const box = boxRowOf(c, v, tr);
    const card = cardOf(r, { ...o, tierOf: () => tier ?? 'me' }, box);
    assert.equal(!!box?.urgent, needsMe(v), `${what}: box at the top matches the taker page`);
    assert.equal(!!card, needsMe(v), `${what}: home page matches the taker page（${v.kind}）`);
    if (card) {
      same('handed to me', what, card, box!.line3);
      if (box!.button) assert.equal(card.go, box!.button, `${what}: button text is the same as that row`);
      assert.notEqual(card.kind, 'other', `${what}: recognised which kind（${v.kind}）`);
      kinds.set(what, card.kind);
    }
  }
  assert.ok(kinds.size >= 10, `enough states show a card: ${[...kinds].join('；')}`);
});

// ---------------------------------------------------------------- // ---------------------------------------------------------------- what I handed off
// I am the sender (ME), the other side (S) does the work
const mev = (from: string, body: Record<string, unknown>) => ev(from, { ...body, role: from === ME ? 'sender' : 'taker' });
const sBrief = () => mev(ME, { type: 'ask.brief', title: 'Change the export', one_line: 'fix the export', want: 'w', items: ITEMS });
const sAccept = () => mev(S, { type: 'ask.accept' });
const sDeliver = (o: Record<string, unknown> = {}) => mev(S, { type: 'ask.deliver', summary: 'all done', items: ITEMS.map((x) => ({ item_id: x.item_id, result: 'done', where: 'a', how_verified: 'b' })), ...o });
const sReview = (outcome: string, items: Record<string, unknown>[] = []) => mev(ME, { type: 'ask.review', outcome, items });
const SENDER: [string, () => AskEvent[], AskSelf][] = [
  ['just sent', () => [sBrief()], {}],
  ['the other side clone restatement mismatch', () => [sBrief()], { restate: { event_id: 'm_x', verdict: 'mismatch', note: 'they think only iPhone changes', at: NOW } }],
  ['restatement matches', () => [sBrief()], { restate: { event_id: 'm_x', verdict: 'match', at: NOW } }],
  ['restatement mismatch, later a new version', () => [sBrief(), mev(ME, { type: 'ask.revise', by: 'human', changes: { want: 'w2' } })], { restate: { event_id: 'm_x', verdict: 'mismatch', at: 1 } }],
  ['other side started work', () => [sBrief(), sAccept()], {}],
  ['other side asks me directly', () => [sBrief(), sAccept(), mev(S, { type: 'ask.question', question_id: 'q1', text: 'Include the time zone?', to: 'human' })], {}],
  ['the other side clone asks, my clone cannot answer', () => [sBrief(), sAccept(), mev(S, { type: 'ask.question', question_id: 'q1', text: 'Include the time zone?', by: 'clone' }), mev(ME, { type: 'ask.escalate', question_id: 'q1', by: 'clone' })], {}],
  ['other side delivered', () => [sBrief(), sAccept(), sDeliver()], {}],
  ['the other side clone delivered directly, they have not looked', () => [sBrief(), sAccept(), sDeliver({ by: 'clone' })], {}],
  ['the other side clone delivered directly, they have looked', () => [sBrief(), sAccept(), sDeliver({ by: 'clone' }), mev(S, { type: 'ask.seen_ok' })], {}],
  ['I asked them to check, they are checking', () => [sBrief(), sAccept(), sDeliver(), sReview('needs_evidence', [{ item_id: 'it_2', verdict: 'need_proof' }])], {}],
  ['checked and delivered again', () => [sBrief(), sAccept(), sDeliver(), sReview('needs_evidence', [{ item_id: 'it_2', verdict: 'need_proof' }]), sDeliver()], {}],
  ['I accepted', () => [sBrief(), sAccept(), sDeliver(), sReview('accept', ok)], {}],
  ['other side did not accept', () => [sBrief(), mev(S, { type: 'ask.decline', reason: 'no time' })], {}],
  ['other side did not accept, I tapped got it', () => [sBrief(), mev(S, { type: 'ask.decline', reason: 'no time' })], { known: 'x' }],
  ['other side stopped working', () => [sBrief(), sAccept(), mev(S, { type: 'ask.giveup', note: 'cannot do it' })], {}],
];

test('what I handed off: the box at the top and the home card agree across all states', () => {
  const seen: string[] = [];
  for (const [what, evs, self] of SENDER) {
    const r = rec(true, evs(), self);
    const row = askRow(r, o);
    const card = cardOf(r, o, row);
    seen.push(`${what}:${r.f.state}:${card?.kind ?? '-'}`);
    assert.equal(!!card, !!row?.urgent, `${what}: home page matches the box at the top（${r.f.state}）`);
    if (card) {
      same('handed by me', what, card, row!.line3);
      assert.equal(card.go, row!.button, `${what}: button text is the same`);
      assert.notEqual(card.kind, 'other', `${what}: recognised which kind`);
    }
  }
  // the key ones: delivered and waiting for review, restatement mismatch, asked me directly, not accepted show a card; a clone delivery not seen, after a new version, and after tapping 'Got it' show none
  const want = ['other side delivered:delivered:review', 'the other side clone restatement mismatch:sent:mismatch', 'other side asks me directly:working:asked', 'the other side clone asks, my clone cannot answer:working:escalated', 'other side did not accept:declined:declined', 'the other side clone delivered directly, they have not looked:delivered:-', 'restatement mismatch, later a new version:sent:-', 'other side did not accept, I tapped got it:declined:-', 'I accepted:accepted:-'];
  for (const w of want) assert.ok(seen.includes(w), `${w}(actual: ${seen.join('; ')})`);
});

test('the home page shows cards only by that row: given that row it makes no separate judgement', () => {
  const r = rec(false, [brief(), accept()], { take: take('working') });
  assert.equal(homeAsks({ asks: [r], drafts: [], requests: [], ...o, rowOf: () => ({ urgent: true, line3: 'that row says it needs you to look', button: 'Go look' }) })[0]?.kind, 'other');
  assert.equal(homeAsks({ asks: [rec(false, [brief()])], drafts: [], requests: [], ...o, rowOf: () => ({ urgent: false, line3: 'x' }) }).length, 0);
});
