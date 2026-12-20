// The clone's ledger on the phone side (people/cloneBook.ts): a tap dismisses at once, a failure is put back with a note, a sleeping computer queues it, and replying to web visitors does not need the computer.
// Real SQLite (built into Node); the computer and the account service are fakes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openNodeDb } from './db/nodeDb.test-helper.ts';
import * as R from './repo.ts';
import type { CloneApi } from './api.ts';
import { CloneBook, ASK_MS } from './cloneBook.ts';
import { CALM_MS } from './clone.ts';
import { tr } from './testTr.test-helper.ts';

const PC = 'd_pc';
const LI = 'a_li';
const WEB = 'web:thr_1';
type Sent = { pc: string; id: string; payload: any };

async function make(o: { db?: Awaited<ReturnType<typeof newDb>>; api?: Partial<CloneApi> } = {}) {
  const db = o.db ?? (await newDb());
  const st = { up: true, paired: true, now: 1_000_000, n: 0, has: {} as Record<string, 'no' | 'yes' | 'lost'>, cut: [] as string[], sent: [] as Sent[], said: [] as string[], api: [] as any[] };
  const log = <T,>(name: string, f?: (...a: any[]) => T) => async (...a: any[]) => {
    st.api.push([name, ...a]);
    return f ? f(...a) : ({} as T);
  };
  const book = new CloneBook({
    db,
    api: { settings: log('settings'), setOnline: log('setOnline'), threads: log('threads'), webReply: log('webReply', (o.api?.webReply as any) ?? (() => ({ reply_id: 'rpl_1', state: 'shown', seq: 3, server_ms: 2_000_000 }))), approveReply: log('approveReply', o.api?.approveReply as any), dropReply: log('dropReply', o.api?.dropReply as any) } as unknown as CloneApi,
    home: () => PC,
    awake: () => st.up,
    toPc: (pc, payload, id) => (st.sent.push({ pc, id, payload }), true),
    paired: () => st.paired,
    has: (_pc, id) => st.has[id] ?? 'no',
    cancel: (_pc, id) => void st.cut.push(id),
    uuid: () => `u${++st.n}`,
    tr,
    say: (s) => st.said.push(s),
    now: () => st.now,
  });
  await book.idle();
  return { book, db, st };
}
async function newDb() {
  const db = openNodeDb();
  await R.prepareDb(db);
  return db;
}
const question = { notice_id: 'nt_q', kind: 'clone_question', peer: LI, question_id: 'cq_1', title: 'Bob asked', line: 'Taking weekend work?' };
const result = (id: string, x: object) => ({ type: 'clone.set.result', req_msg_id: id, ...x });

test('answering what they asked: the card is dismissed at once and the line shown first; once done, "always answer like this?" appears, and tapping "Remember" sends one more', async () => {
  const { book, st } = await make();
  await book.on({ t: 'notice', p: question, at: 10 });
  assert.equal(book.answer('nt_q', ' no weekends '), 'sent');
  assert.equal(book.chat(LI).question, null);
  assert.deepEqual(book.chat(LI).sending.map((x) => x.text), ['no weekends']);
  await book.idle();
  assert.deepEqual(st.sent[0].payload, { type: 'clone.set', answer: { question_id: 'cq_1', text: 'no weekends' } });
  // The mailbox side arrives first: the clone's line is shown and the reminder card dismissed; the computer's reply arrives later and "always answer like this?" must not be lost
  await book.said({ msg_id: 'm1', peer: LI, dir: 'out', by: 'clone', text: 'Ning said: no weekends', server_ms: 20, created_ms: 20 } as never);
  assert.equal(book.chat(LI).sending.length, 0);
  await book.on({ t: 'notice', p: { ...question, done: true }, at: 21 });
  await book.onResult(result(st.sent[0].id, { outcome: 'done', keep: { question_id: 'cq_1', question: 'Taking weekend work' } }));
  assert.equal(book.chat(LI).keep?.question, 'Taking weekend work');
  book.keep(LI, true);
  await book.idle();
  assert.deepEqual(st.sent[1].payload, { type: 'clone.set', keep: { question_id: 'cq_1' } });
  assert.equal(book.chat(LI).keep, null);
});

test('failure: the card is put back with the line the computer gave; one already dismissed elsewhere is not put back', async () => {
  const { book, st } = await make();
  await book.on({ t: 'notice', p: question, at: 10 });
  book.answer('nt_q', 'OK');
  await book.idle();
  await book.onResult(result(st.sent[0].id, { outcome: 'failed', card_text: 'Not done, tap to retry' }));
  assert.equal(book.chat(LI).question?.id, 'nt_q');
  assert.equal(book.chat(LI).line, 'Not done, tap to retry');
  assert.deepEqual(st.said, ['Not done, tap to retry']);
  book.answer('nt_q', 'OK');
  await book.idle();
  await book.on({ t: 'notice', p: { ...question, done: true }, at: 30 });
  await book.onResult(result(st.sent[1].id, { outcome: 'failed' }));
  assert.equal(book.chat(LI).question, null);
});

test('old computer does not recognize it: put back, saying an update is needed', async () => {
  const { book, st } = await make();
  await book.on({ t: 'notice', p: question, at: 10 });
  book.answer('nt_q', 'OK');
  await book.idle();
  await book.onResult(result(st.sent.at(-1)!.id, { outcome: 'unsupported' }));
  assert.equal(book.chat(LI).question?.id, 'nt_q');
  assert.equal(book.chat(LI).line, tr('clone.pcOld'));
});

const pend = { pending_id: 'pd_1', peer: LI, text: 'How did that thing last week go?', reason: 'follow_up' };

test('computer asleep: the card is not put back and says "sent when the computer wakes"; tapping "Don\'t send" then means the old one is never sent', async () => {
  const { book, st, db } = await make();
  st.up = false;
  await book.on({ t: 'pending', p: pend, at: 5 });
  assert.equal(book.approve('pd_1'), 'queued');
  await book.idle();
  st.now += 10 * 60_000;
  await book.flush();
  assert.equal(st.sent.length, 0);
  assert.deepEqual(book.chat(LI).sending.map((x) => x.state), ['wait']);
  assert.equal(book.chat(LI).pending, null, 'not put back');
  book.redo(book.chat(LI).sending[0].id);
  assert.equal(book.chat(LI).sending.length, 0);
  // Quit and reopen, computer awake: all that reaches the computer is "Don't send"
  await book.idle();
  const again = await make({ db });
  await again.book.flush();
  assert.deepEqual(again.st.sent.map((x) => x.payload), [{ type: 'clone.set', drop: { pending_id: 'pd_1' } }]);
});

test('thought the computer was awake but it is still on the way: editing withdraws the old one first and the new one follows at once without waiting for the computer', async () => {
  const { book, st } = await make();
  await book.on({ t: 'pending', p: pend, at: 5 });
  book.approve('pd_1');
  await book.idle();
  const old = st.sent[0].id;
  st.up = false;
  assert.equal(book.redo(old, 'Will discuss when free'), 'queued');
  await book.idle();
  assert.deepEqual(st.cut, [old]);
  assert.deepEqual(st.sent[1].payload.approve, { pending_id: 'pd_1', text: 'Will discuss when free' });
  assert.notEqual(st.sent[1].id, old);
  // A late reply to the old one is ignored
  await book.onResult(result(old, { outcome: 'refused', card_text: 'x' }));
  assert.equal(book.chat(LI).line, null);
  assert.equal(book.chat(LI).sending[0].text, 'Will discuss when free');
});

test('computer received it but has not replied: ask again with the same number; no changing mind before it is clear, and no putting back', async () => {
  const { book, st, db } = await make();
  await book.on({ t: 'pending', p: pend, at: 5 });
  book.approve('pd_1');
  await book.idle();
  const id = st.sent[0].id;
  st.has[id] = 'yes';
  st.now += Math.max(ASK_MS, CALM_MS) + 1;
  await book.flush();
  assert.deepEqual(st.sent.map((x) => x.id), [id, id]);
  assert.deepEqual(st.sent[1].payload, st.sent[0].payload);
  assert.equal(book.chat(LI).sending[0].state, 'ask');
  assert.equal(book.redo(id), null);
  assert.equal(book.redo(id, 'edit a line'), null);
  // The re-ask is on the way again: still no editing; never put back however long it takes
  st.has[id] = 'no';
  st.now += 60 * 60_000;
  await book.flush();
  assert.equal(book.redo(id), null);
  assert.equal(book.chat(LI).pending, null);
  // Reopening the app still remembers the computer received it
  await book.idle();
  const again = await make({ db });
  assert.equal(again.book.redo(id), null);
  await again.book.onResult(result(id, { outcome: 'done' }));
  assert.equal(again.book.chat(LI).sending.length, 0);
});

test('tapped "Don\'t send" too late and the computer already sent it: say so honestly', async () => {
  const { book, st } = await make();
  await book.on({ t: 'pending', p: pend, at: 5 });
  book.drop('pd_1');
  await book.idle();
  await book.onResult(result(st.sent[0].id, { outcome: 'not_found', card_text: 'That line is gone' }));
  assert.equal(book.chat(LI).late, false);
  await book.on({ t: 'pending', p: { pending_id: 'pd_1', peer: LI, reason: 'follow_up', done: 'sent' }, at: 9 });
  assert.equal(book.chat(LI).late, true);
});

test('this phone is not paired with the clone\'s computer: the card is not dismissed and it says where to do it; while the list is not read yet, do nothing', async () => {
  const { book, st } = await make();
  st.paired = false;
  await book.on({ t: 'pending', p: pend, at: 5 });
  await book.on({ t: 'notice', p: question, at: 6 });
  assert.equal(book.approve('pd_1'), 'unpaired');
  assert.equal(book.answer('nt_q', 'OK'), 'unpaired');
  await book.idle();
  assert.equal(st.sent.length, 0);
  assert.equal(book.chat(LI).pending?.id, 'pd_1');
  assert.equal(book.chat(LI).question?.id, 'nt_q');
  assert.equal(book.chat(LI).line, tr('clone.notPaired'));
  // A line held by the server does not go through the computer, so it can still be tapped
  await book.on({ t: 'web', peer: WEB, reply_id: 'rpl_1', state: 'pending', p: { text: 'x' }, at: 1 });
  assert.equal(book.approve('rpl_1'), 'sent');
  // Unpaired only after the tap: put back
  st.paired = true;
  st.up = false;
  book.approve('pd_1');
  st.paired = undefined as never;
  await book.flush();
  assert.equal(book.chat(LI).pending, null);
  st.paired = false;
  await book.flush();
  assert.equal(book.chat(LI).pending?.id, 'pd_1');
});

test('order goes by server time only: undelivered lines do not count; a visitor\'s new line also dismisses what the server is holding', async () => {
  const { book, st } = await make();
  await book.on({ t: 'notice', p: question, at: 100 });
  const mine = (server_ms: number | null) => book.said({ msg_id: 'm', peer: LI, dir: 'out', by: 'human', text: 'OK', server_ms, created_ms: 9_999_999 } as never);
  await mine(null);
  assert.equal(book.chat(LI).question?.id, 'nt_q', 'phone clock is fast: do not compare undelivered ones with it');
  await mine(99);
  assert.equal(book.chat(LI).question?.id, 'nt_q', 'the server says this line is before that card');
  await mine(101);
  assert.equal(book.chat(LI).question, null);
  await book.on({ t: 'web', peer: WEB, reply_id: 'rpl_1', state: 'pending', p: { text: 'x' }, at: 100 });
  await book.said({ msg_id: 'v', peer: WEB, dir: 'in', by: 'human', text: 'Never mind', server_ms: 120, created_ms: 120 } as never);
  assert.equal(book.chat(WEB).pending, null);
  assert.deepEqual(st.api, [['dropReply', 'rpl_1']]);
});

test('tapping an option of "Clarify" twice sends only one line', async () => {
  const { book } = await make();
  assert.deepEqual([book.once('pick:m1'), book.once('pick:m1'), book.once('pick:m2')], [true, false, true]);
});

test('approval: the edited text is carried; if the chat moved on afterwards, it is not put back and says so', async () => {
  const { book, st } = await make();
  await book.on({ t: 'pending', p: { pending_id: 'pd_1', peer: LI, text: 'Original', reason: 'quote' }, at: 5 });
  book.approve('pd_1', 'Edited');
  await book.idle();
  assert.deepEqual(st.sent[0].payload.approve, { pending_id: 'pd_1', text: 'Edited' });
  await book.onResult(result(st.sent[0].id, { outcome: 'refused', card_text: tr('clone.outdated') }));
  assert.equal(book.chat(LI).pending, null);
  assert.equal(book.chat(LI).line, tr('clone.outdated'));
});

test('several lines waiting on me: show the latest, say how many more; "Don\'t send" sends drop', async () => {
  const { book, st } = await make();
  for (const [i, reason] of ['policy', 'time'].entries()) await book.on({ t: 'pending', p: { pending_id: `pd_${i}`, peer: LI, text: `line ${i}`, reason }, at: i + 1 });
  assert.deepEqual([book.chat(LI).pending?.id, book.chat(LI).more], ['pd_1', 1]);
  book.drop('pd_1');
  await book.idle();
  assert.deepEqual(st.sent[0].payload, { type: 'clone.set', drop: { pending_id: 'pd_1' } });
  assert.equal(book.chat(LI).pending?.id, 'pd_0');
  await book.onResult(result(st.sent[0].id, { outcome: 'not_found', card_text: 'That line is gone' }));
  assert.equal(book.chat(LI).line, null, 'it was not going out anyway, nothing to say');
});

test('add a few lines: one answered, one skipped, one left; who asked comes through', async () => {
  const { book, st } = await make();
  await book.on({ t: 'notice', p: { notice_id: 'nt_s', kind: 'clone_questions', title: 'x', line: 'x', questions: [{ question_id: 'a', text: 'A', asked_by: ['Sam'], asked_n: 1 }, { question_id: 'b', text: 'B' }, { question_id: 'c', text: 'C' }] }, at: 10 });
  assert.deepEqual(book.box.notices.nt_s.questions?.[0], { question_id: 'a', text: 'A', asked_by: ['Sam'], asked_n: 1 });
  book.answers('nt_s', [{ question_id: 'a', text: 'Answer A' }, { question_id: 'b', skip: true }]);
  await book.idle();
  assert.deepEqual(st.sent[0].payload, { type: 'clone.set', answers: [{ question_id: 'a', text: 'Answer A' }, { question_id: 'b', skip: true }] });
  await book.onResult(result(st.sent[0].id, { outcome: 'done' }));
  assert.deepEqual(book.box.notices.nt_s.questions, [{ question_id: 'c', text: 'C' }]);
});

test('add a few lines with only one answered: the unwritten one stays', async () => {
  const { book, st } = await make();
  await book.on({ t: 'notice', p: { notice_id: 'nt_f', kind: 'clone_questions', title: 'x', line: 'x', questions: [{ question_id: 'a', text: 'A' }, { question_id: 'b', text: 'B' }] }, at: 10 });
  book.answers('nt_f', [{ question_id: 'a', text: 'Answer A' }, { question_id: 'b', text: ' ' }]);
  await book.idle();
  assert.deepEqual(st.sent[0].payload, { type: 'clone.set', answers: [{ question_id: 'a', text: 'Answer A' }] });
  await book.onResult(result(st.sent[0].id, { outcome: 'done' }));
  assert.deepEqual(book.box.notices.nt_f.questions, [{ question_id: 'b', text: 'B' }]);
});

test('a line held by the server: goes straight to the account service even with the computer asleep; if out of date, say so and dismiss it', async () => {
  const { book, st } = await make({ api: { approveReply: (() => Promise.reject(Object.assign(new Error('x'), { status: 409, code: 'outdated' }))) as never } });
  st.up = false;
  await book.on({ t: 'web', peer: WEB, reply_id: 'rpl_1', state: 'pending', p: { text: 'From 8000' }, at: 1 });
  assert.equal(book.approve('rpl_1', 'From 8500'), 'sent');
  await book.idle();
  assert.deepEqual(st.api.filter((x) => x[0] !== 'settings'), [['approveReply', 'rpl_1', 'From 8500'], ['dropReply', 'rpl_1']]);
  assert.equal(book.chat(WEB).line, tr('clone.outdated'));
  assert.equal(st.sent.length, 0);
});

test('replying to a web visitor: shown at once without the computer; queued when offline and resent with the same number once online; undeliverable ones are marked not delivered', async () => {
  let net = false;
  let gone = false;
  const { book, st, db } = await make({
    api: {
      webReply: (() => {
        if (!net) throw Object.assign(new Error('x'), { status: 0 });
        if (gone) throw Object.assign(new Error('x'), { status: 404 });
        return { reply_id: 'rpl_1', state: 'shown', seq: 3, server_ms: 2_000_000 };
      }) as never,
    },
  });
  st.up = false;
  const m = await book.webSay(WEB, 'Weekend works');
  assert.equal(m.state, 'sending');
  assert.equal(m.by, 'human');
  await book.idle();
  assert.equal((await R.getMessage(db, m.msg_id))?.state, 'waiting');
  net = true;
  await book.flush();
  assert.equal((await R.getMessage(db, m.msg_id))?.state, 'sent');
  const bodies = st.api.filter((x) => x[0] === 'webReply').map((x) => [x[1], x[2]]);
  assert.deepEqual(bodies[0], ['thr_1', { text: 'Weekend works', by: 'owner', client_id: m.msg_id.slice(6) }]);
  assert.deepEqual(bodies[0], bodies[1]);
  gone = true;
  const n = await book.webSay(WEB, 'Still there?');
  await book.idle();
  assert.equal((await R.getMessage(db, n.msg_id))?.state, 'unreachable');
});

test('making their clone forget me: match the reply to the right request; deleting the person clears everything here', async () => {
  const { book } = await make();
  book.asked(LI, 'req_1');
  await book.on({ t: 'forgotten', peer: LI, request_id: 'req_0' });
  assert.equal(book.box.forgot[LI].done, undefined);
  await book.on({ t: 'forgotten', peer: LI, request_id: 'req_1' });
  assert.equal(book.box.forgot[LI].done, true);
  await book.on({ t: 'notice', p: question, at: 1 });
  await book.on({ t: 'noBroadcast', peer: LI });
  await book.forget(LI);
  assert.deepEqual(book.box.forgot, {});
  assert.deepEqual(book.box.notices, {});
  assert.deepEqual(book.box.quiet, {});
});
