// Contacts' cards on the home page 'Needs you'. Made-up data, not a real ledger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askCard, draftCard, homeAsks, mixAsks, splitHome, type HomeAsk } from './askCards.ts';
import { accept, brief, deliver, ITEMS, ME, PEER, rec, review, tr } from '../ask/reviewSample.ts';
import type { Draft } from '../../people/ask/types.ts';

const o = { nameOf: () => 'Zhou', now: Date.parse('2026-12-11T10:00:00'), tr };
const kind = (r: Parameters<typeof askCard>[0]) => askCard(r, o)?.kind ?? null;

test('handed to me by them, waiting for me to accept: grey text carries the deadline, expanded shows the estimate, deadline, how many items', () => {
  const r = rec([brief(PEER, { due_at: '2026-12-12T18:00:00', estimate: '1 hour' })], {}, false);
  const c = askCard(r, o)!;
  assert.equal(c.kind, 'accept');
  assert.match(c.gray, /fromDue/);
  assert.match(c.lines[0], /est.*due.*items/);
  assert.match(c.lines[0], /"n":3/);
});

test('my computer"s clone is still reading or going back and forth with the other side: not waiting for me, no card', () => {
  assert.equal(kind(rec([brief(PEER)], { take: { step: 'discussing', at: 1 } }, false)), null);
  assert.equal(kind(rec([brief(PEER)], { take: { step: 'discuss', mismatches: [{ theirs: 'a', mine: 'b' }], at: 5 } }, false)), 'mismatch');
  assert.equal(kind(rec([brief(PEER)], { take: { step: 'answered', at: 5 } }, false)), 'answered');
  assert.equal(kind(rec([brief(PEER)], { take: { step: 'wait_project', at: 5 } }, false)), 'pickProject');
});

test('ignored ones are not shown', () => {
  assert.equal(kind(rec([brief(PEER)], { ignored: true }, false)), null);
});

test('my side is done and waits for me to deliver; after being asked to check, the clone fixed it: deliver again', () => {
  assert.equal(kind(rec([brief(PEER), accept(ME)], { take: { step: 'wait_deliver', at: 5 } }, false)), 'deliver');
  const evs = [brief(PEER), accept(ME), deliver(3000, {}, ME), review(4000, { outcome: 'needs_evidence', items: [{ item_id: 'it_3', verdict: 'need_proof', note: 'no screenshot' }] }, PEER)];
  assert.equal(kind(rec(evs, {}, false)), 'evidence');
  assert.equal(kind(rec(evs, { take: { step: 'reworking', at: 5000 } }, false)), null);
  const c = askCard(rec(evs, { take: { step: 'wait_deliver', at: 6000 } }, false), o)!;
  assert.equal(c.kind, 'redeliver');
  assert.match(c.gray, /proofDone/);
});

test('the other side sent it back: grey text "{name} sent back 1", expanded shows their sentence', () => {
  const c = askCard(rec([brief(PEER), accept(ME), deliver(3000, {}, ME), review(4000, { outcome: 'reject', note: 'wrong file name', items: [{ item_id: 'it_2', verdict: 'not_done' }] }, PEER)], {}, false), o)!;
  assert.equal(c.kind, 'rework');
  assert.match(c.head, /wrong file name/);
  assert.match(c.lines[0], /Exported file name includes date/);
});

test('what I handed off: delivered and waiting for my review; ones the other side"s clone delivered directly and they have not looked at do not reach the home page', () => {
  const c = askCard(rec([brief(), accept(), deliver()]), o)!;
  assert.equal(c.kind, 'review');
  assert.equal(c.since, 3000);
  assert.equal(kind(rec([brief(), accept(), deliver(3000, { by: 'clone' })])), null);
});

test('review: my clone checked it so a summary is written; when handed back again it writes "checked"', () => {
  const c = askCard(rec([brief(), accept(), deliver()], { check: { items: [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict: 'ok' }, { item_id: 'it_3', verdict: 'doubt' }], at: 3500 } }), o)!;
  assert.match(c.gray, /partOk.*partDoubt/);
  const again = askCard(rec([brief(), accept(), deliver(), review(4000, { outcome: 'needs_evidence', items: [{ item_id: 'it_3', verdict: 'need_proof' }] }), deliver(5000)]), o)!;
  assert.match(again.gray, /redoProof/);
});

test('finished anywhere counts as finished: once accepted or cancelled the card can no longer be derived', () => {
  assert.equal(kind(rec([brief(), accept(), deliver(), review(4000, { outcome: 'accept', items: [] })])), null);
  assert.equal(kind(rec([brief(), accept(), deliver()], { ignored: true })), null);
});

test('the other side did not accept: waiting for me to acknowledge; tapping "Got it" closes it', () => {
  const evs = [brief(), { msg_id: 'm_dec', server_ms: 2000, from_account: PEER, body: { schema: 1, ask_id: 'ask_1', by: 'human', type: 'ask.decline', role: 'taker', reason: 'booked up this week' } }];
  const c = askCard(rec(evs), o)!;
  assert.equal(c.kind, 'declined');
  assert.match(c.lines[0], /booked up this week/);
  assert.equal(kind(rec(evs, { known: 'm_dec' })), null);
});

test('the other side"s clone asked what my clone could not answer: show this card first', () => {
  const evs = [brief(), accept(), { msg_id: 'm_q', server_ms: 2500, from_account: PEER, body: { schema: 1, ask_id: 'ask_1', by: 'clone', type: 'ask.question', role: 'taker', question_id: 'q1', text: 'Which branch?' } }, { msg_id: 'm_e', server_ms: 2600, from_account: ME, body: { schema: 1, ask_id: 'ask_1', by: 'clone', type: 'ask.escalate', role: 'sender', question_id: 'q1' } }];
  const c = askCard(rec(evs), o);
  assert.equal(c?.kind, 'escalated');
  assert.equal(c?.lines[0], 'Which branch?');
});

const draft = (x: Partial<Draft>): Draft => ({ draft_id: 'dr_1', to: PEER, said: 'fix the export for me', stage: 'looking', turn: 1, questions: [], answered: 0, mismatches: [], fixed: [], created_ms: 1, updated_ms: 9, ...x });

test('draft: the clone asks me first (one question per line), or has written it and waits for me to send; a draft that changes the requirements is not on the home page', () => {
  const q = draftCard(draft({ stage: 'asking', questions: [{ question_id: 'q', text: 'Should it support iPad?', options: [] }] }), o)!;
  assert.equal(q.kind, 'questions');
  assert.deepEqual(q.list, ['Should it support iPad?']);
  const b = { title: 'Export button', one_line: 'add an export', want: 'w', items: [{ item_id: 'it_1', text: 'x' }] };
  assert.equal(draftCard(draft({ stage: 'ready', brief: b }), o)?.kind, 'draft');
  assert.equal(draftCard(draft({ stage: 'ready', brief: b, revise_of: { ask_id: 'a', version: 1 } }), o), null);
  assert.equal(draftCard(draft({ stage: 'looking' }), o), null);
});

test('add contact: one from the web shows the reason and "came from your link"', () => {
  const all = homeAsks({ ...o, asks: [], drafts: [], requests: [{ request_id: 'r1', from_account: 'a_x', from_email: 'x@example.com', via: 'public_link', note: 'wants you to look at a project', created_ms: 5 }] });
  assert.equal(all[0].kind, 'contact');
  assert.equal(all[0].web, true);
  assert.equal(all[0].gray, 'wants you to look at a project');
  assert.match(all[0].lines[0], /fromLink/);
});

test('sorted into the same list as the window cards: by time, newest on top', () => {
  const asks = homeAsks({ ...o, asks: [rec([brief(), accept(), deliver()])], drafts: [], requests: [] });
  const mixed = mixAsks([{ since: 5000, id: 'w' }, { since: 1000, id: 'v' }], asks);
  assert.deepEqual(mixed.map((x) => ('ask' in x ? x.ask.kind : (x as any).id)), ['w', 'review', 'v']);
});

test('the other side"s clone restated it wrongly: the card only shows if my clone checked it and it does not match (no disturbance if it matches)', () => {
  const evs = [brief(), accept()];
  assert.equal(kind(rec(evs, { restate: { event_id: 'm_x', verdict: 'match', at: 2500 } })), null);
  const c = askCard(rec(evs, { restate: { event_id: 'm_x', verdict: 'mismatch', note: 'missed the file name with date', at: 2500 } }), o)!;
  assert.equal(c.kind, 'mismatch');
  assert.deepEqual(c.lines, ['missed the file name with date']);
});

test('given the row of the box at the top of the chat (askRow): when it needs me the button text follows it, grey text uses the home page"s own (does not say "waiting for your review" again); no card if it did not turn orange', () => {
  const r = rec([brief(), accept(), deliver()]);
  const [c] = homeAsks({ asks: [r], drafts: [], requests: [], ...o, rowOf: () => ({ urgent: true, line3: 'Zhou delivered, waiting for your review', button: 'Go review' }) });
  assert.match(c.gray, /deliveredWait/);
  assert.equal(c.go, 'Go review');
  // after merging: if that row did not turn orange, the home page shows nothing (one judgement, see askConsistency.test.ts)
  assert.deepEqual(homeAsks({ asks: [r], drafts: [], requests: [], ...o, rowOf: () => ({ urgent: false, line3: 'x' }) }), []);
});

// ---- // ---- Points sent back by the dispatcher (before the M3c merge) ----

test('sent-back point 6: the discussion message is sent and waits for the other side (discussed), the home page does not show an "Accept" card', () => {
  assert.equal(kind(rec([brief(PEER)], { take: { step: 'discussed', at: 5 } }, false)), null);
});

test('sent-back point 7: sent back or asked to check, the computer has not caught up (the reported step is earlier than the review): the card still shows', () => {
  const evs = [brief(PEER), accept(ME), deliver(3000, {}, ME), review(4000, { outcome: 'needs_evidence', items: [{ item_id: 'it_3', verdict: 'need_proof', note: 'no screenshot' }] }, PEER)];
  // the computer reported 'working' from before the previous delivery
  assert.equal(kind(rec(evs, { take: { step: 'working', at: 3500 } }, false)), 'evidence');
  assert.equal(kind(rec(evs, { take: { step: 'wait_deliver', at: 2500 } }, false)), 'evidence', "the previous round's waiting-for-me-to-deliver does not count");
  const back = [brief(PEER), accept(ME), deliver(3000, {}, ME), review(4000, { outcome: 'reject', note: 'wrong', items: [{ item_id: 'it_2', verdict: 'not_done' }] }, PEER)];
  assert.equal(kind(rec(back, { take: { step: 'working', at: 3500 } }, false)), 'rework');
  // the computer caught up (later than the review): it is fixing, not waiting for me
  assert.equal(kind(rec(back, { take: { step: 'reworking', at: 4500 } }, false)), null);
});

test('sent-back point 9: "understood differently" closes when a new version of the requirements appears; a new restatement recomputes it', () => {
  const evs = [brief(), accept()];
  assert.equal(kind(rec(evs, { restate: { event_id: 'e1', verdict: 'mismatch', at: 2500 } })), 'mismatch');
  const revised = [...evs, review(3000, { type: 'ask.revise', by: 'human', items: ITEMS, changes: [{ item_id: 'it_1', from: 'a', to: 'b' }] })];
  assert.equal(kind(rec(revised, { restate: { event_id: 'e1', verdict: 'mismatch', at: 2500 } })), null, 'the requirements changed, the old restatement is void');
  assert.equal(kind(rec(revised, { restate: { event_id: 'e2', verdict: 'mismatch', at: 3500 } })), 'mismatch', 'the new restatement still does not match');
});

test('also: waiting for me to deliver, if the computer brought no comparison result do not write "all done"', () => {
  const c = askCard(rec([brief(PEER), accept(ME)], { take: { step: 'wait_deliver', at: 5 } }, false), o)!;
  assert.doesNotMatch(c.gray + c.head, /allOk/);
  assert.match(c.gray, /doneNoCheck/);
  const ok = askCard(rec([brief(PEER), accept(ME)], { take: { step: 'wait_deliver', at: 5, checks: ITEMS.map((i) => ({ item_id: i.item_id, verdict: 'ok' })) } as any }, false), o)!;
  assert.match(ok.gray, /allOk/);
});

test('also: "Later" is recorded by round: the computer resending a step does not change the round; only the other side delivering again or a new question does', () => {
  const evs = [brief(), accept(), deliver()];
  const a = askCard(rec(evs, { check: { items: [], at: 3500 } }), o)!;
  const b = askCard(rec(evs, { check: { items: [{ item_id: 'it_1', verdict: 'ok' }], at: 3600 } }), o)!;
  assert.equal(a.round, b.round, 'the computer checked again, not a new round');
  const again = askCard(rec([...evs, review(4000, { outcome: 'needs_evidence', items: [{ item_id: 'it_3', verdict: 'need_proof' }] }), deliver(5000)]), o)!;
  assert.notEqual(again.round, a.round, 'they delivered again');
  const mine = [brief(PEER), accept(ME)];
  const t1 = askCard(rec(mine, { take: { step: 'wait_deliver', at: 5 } }, false), o)!;
  const t2 = askCard(rec(mine, { take: { step: 'wait_deliver', at: 9 } }, false), o)!;
  assert.equal(t1.round, t2.round);
});

// ---- // ---- cards added on the home page (matching needsMe on the taker page) and re-check point 4 ----

test('extra card 1: stopped after starting and waiting for my tap, writes the sentence the computer gave; one stopped before accepting is not written as waiting for you to accept; closes when I tap to continue', () => {
  const working = [brief(PEER), accept(ME)];
  const c = askCard(rec(working, { take: { step: 'paused', note: 'the quota for today is used up', at: 5 } }, false), o)!;
  assert.equal(c.kind, 'paused');
  assert.equal(c.gray, 'the quota for today is used up');
  assert.equal(askCard(rec([brief(PEER)], { take: { step: 'paused', at: 5 } }, false), o)!.kind, 'paused');
  assert.equal(kind(rec(working, { take: { step: 'paused', at: 5 }, tap: { what: 'continue_in_task' } } as any, false)), null);
});

test('extra card 2: the clone wrote a question for the other side and waits for my nod (before and after accepting); closes when I tap send', () => {
  const pre = askCard(rec([brief(PEER)], { take: { step: 'ask_held', words: { about: 'question', text: 'Should the export include the time zone?' }, at: 5 } }, false), o)!;
  assert.equal(pre.kind, 'askHeld');
  assert.ok(pre.lines.includes('Should the export include the time zone?'));
  assert.equal(kind(rec([brief(PEER), accept(ME)], { take: { step: 'working', words: { about: 'question', text: 'x' }, at: 5 } }, false)), 'askHeld');
  assert.equal(kind(rec([brief(PEER), accept(ME)], { take: { step: 'working', words: { about: 'question', text: 'x' }, at: 5 }, tap: { what: 'send_question' } } as any, false)), null);
  assert.equal(kind(rec([brief(PEER)], { take: { step: 'discuss', words: { about: 'discuss', text: 'x' }, mismatches: [{ theirs: 'a' }], at: 5 } }, false)), 'mismatch', 'a discussion message is not this kind');
});

test('extra card 3: the question the window asked the other side was answered, waiting for me to tap "Let Claude carry on"', () => {
  const evs = [brief(PEER), accept(ME), review(4000, { type: 'ask.answer', text: 'include the time zone' }, PEER)];
  const c = askCard(rec(evs, { take: { step: 'answered', answer_msg_id: evs[2].msg_id, at: 5000 } }, false), o)!;
  assert.equal(c.kind, 'workAnswered');
  assert.ok(c.lines.includes('include the time zone'));
  assert.equal(kind(rec(evs, { take: { step: 'working', answered: true, at: 5000 } }, false)), 'workAnswered');
  assert.equal(kind(rec(evs, { take: { step: 'answered', at: 5000 }, tap: { what: 'continue_in_task' } } as any, false)), null);
});

test('extra card 4: the other side asked me directly (to=human) and it is unanswered; closes once answered', () => {
  const q = review(3000, { type: 'ask.question', question_id: 'q1', text: 'Can it be done by Friday?', to: 'human' }, PEER);
  const c = askCard(rec([brief(PEER), accept(ME), q], {}, false), o)!;
  assert.equal(c.kind, 'asked');
  assert.deepEqual(c.lines, ['Can it be done by Friday?']);
  const a = review(3500, { type: 'ask.answer', role: 'taker', question_id: 'q1', text: 'yes' }, ME);
  assert.notEqual(kind(rec([brief(PEER), accept(ME), q, a], {}, false)), 'asked');
});

test('extra card: the two clone-receiving tiers, where the clone is reading or asking, or all done and delivered directly, do not wait for me', () => {
  const tierO = { ...o, tierOf: () => 'receive' };
  assert.equal(askCard(rec([brief(PEER)], { take: { step: 'reading', at: 5 } }, false), tierO), null);
  assert.equal(askCard(rec([brief(PEER)], { take: { step: 'reading', at: 5 } }, false), o)!.kind, 'accept', 'I handle it myself: still waits for me to accept');
  const done = { take: { step: 'wait_deliver', at: 5, checks: ITEMS.map((i) => ({ item_id: i.item_id, verdict: 'ok' })) } } as any;
  assert.equal(askCard(rec([brief(PEER), accept(ME)], done, false), tierO), null);
  assert.equal(askCard(rec([brief(PEER), accept(ME)], done, false), o)!.kind, 'deliver');
});

test('re-check point 4: "Later" computes a new round by card kind: the other side reporting progress once does not bring it back; a new question, delivering again, or a new review does', () => {
  const evs = [brief(), accept(), deliver()];
  const a = askCard(rec(evs), o)!;
  const prog = askCard(rec([...evs, review(3500, { type: 'ask.progress', note: 'looking' }, PEER)]), o)!;
  assert.equal(prog.round, a.round, 'one progress report does not count');
  const q1 = review(3000, { type: 'ask.question', question_id: 'q1', text: '?', to: 'human' }, PEER);
  const one = askCard(rec([brief(PEER), accept(ME), q1], {}, false), o)!;
  const progT = askCard(rec([brief(PEER), accept(ME), q1, review(3200, { type: 'ask.progress', note: 'x' }, PEER)], {}, false), o)!;
  assert.equal(progT.round, one.round);
  const two = askCard(rec([brief(PEER), accept(ME), q1, review(3300, { type: 'ask.question', question_id: 'q2', text: '?', to: 'human' }, PEER)], {}, false), o)!;
  assert.notEqual(two.round, one.round, 'a new question brings it back');
  const back1 = [brief(PEER), accept(ME), deliver(3000, {}, ME), review(4000, { outcome: 'reject', note: 'x', items: [{ item_id: 'it_2', verdict: 'not_done' }] }, PEER)];
  const r1 = askCard(rec(back1, {}, false), o)!;
  assert.equal(askCard(rec([...back1, review(4500, { type: 'ask.progress', note: 'y' }, PEER)], {}, false), o)!.round, r1.round);
});

// ---- the home page shows new messages from others (all types), one card per person, at most three people, more says how many more; seen or replied both close them
const ask = (kind: HomeAsk['kind'], peer: string, since: number, x: Partial<HomeAsk> = {}): HomeAsk => ({ id: `ask:${kind}:${peer}:${since}`, round: `${kind}:${since}`, kind, peer, title: `${kind} item`, need: `Needs you · ${kind}`, gray: 'grey text', head: '', lines: [], go: 'Go look', since, ...x });
const none = () => 0;
const never = () => false;

test('one card per person: their unseen messages and the things from them are combined into one card, bold text is the newest, grey text says how many more; my own side stays one card per thing', () => {
  const all = [ask('accept', 'li', 100), ask('review', 'li', 50), ask('draft', 'li', 120)];
  const r = splitHome(all, [{ peer: 'li', unread: 2, text: 'are you there', at: 200 }], none, never, tr);
  assert.deepEqual(r.now.map((c) => c.kind), ['person', 'draft']);
  const p = r.now[0];
  assert.equal(p.title, 'are you there');
  assert.match(p.need, /needReply/);
  assert.match(p.gray, /moreFrom.*"n":3/);
  assert.deepEqual(p.lines, ['accept · accept item', 'review · review item']);
  assert.equal(p.since, 200);
});

test('after seeing their chat: things from before are no longer shown; later ones still are. Messages the clone replied to do not count (the store cleared the unread count)', () => {
  const all = [ask('accept', 'li', 100), ask('asked', 'li', 300)];
  const r = splitHome(all, [], (p) => (p === 'li' ? 200 : 0), never, tr);
  assert.equal(r.now.length, 1);
  // only one thing left, no message: follow that thing (tapping goes to that thing's page)
  assert.equal(r.now[0].kind, 'asked');
  assert.equal(splitHome([ask('accept', 'li', 100)], [], () => 200, never, tr).now.length, 0);
});

test('at most three people (an add-contact request counts as one), and the surplus is counted as how many items and people more', () => {
  const said = ['a', 'b', 'c', 'd'].map((p, i) => ({ peer: p, unread: i + 1, text: `${p} said`, at: 100 + i }));
  const req = ask('contact', 'e', 50);
  const r = splitHome([req, ask('rework', 'f', 10)], said, none, never, tr);
  assert.deepEqual(r.now.map((c) => c.peer), ['d', 'c', 'b']);
  assert.deepEqual(r.more, { items: 1 + 1 + 1, people: 3 });
});

test('a person tapped "Later" goes to "Handle later", and if they say something more it returns to "Needs you"', () => {
  const said = [{ peer: 'li', unread: 1, text: 'are you there', at: 100 }];
  const first = splitHome([], said, none, never, tr).now[0];
  const later = (c: HomeAsk) => c.id === first.id && c.round === first.round;
  assert.equal(splitHome([], said, none, later, tr).later.length, 1);
  assert.equal(splitHome([], [{ peer: 'li', unread: 2, text: 'hello?', at: 150 }], none, later, tr).now.length, 1);
});
