// Added in M3b: the data of the taking side (self.ask.take / take / flushTaps / clearTap / recording the ignore time in take.ts and book.ts).
// The ledger runs against a real local database (node:sqlite); the other side's exchanges are written straight into the database, the same as the send/receive core writes them on receipt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openNodeDb } from '../db/nodeDb.test-helper.ts';
import * as R from '../repo.ts';
import { AskBook } from './book.ts';
import { needsVersion, readTake, resultFor, runOutcome, takeAfter, tapAnswered, tapPayload, tapStale, tapStillValid, TAP_WAIT_MS, wordsIn } from './take.ts';
import type { TakeTap } from './types.ts';

const S = 'a_sender';
const ME = 'a_me';
const ASK = 'ask_take1';

test('read the take progress the computer sends: ones without a step are not recognised; malformed fields are dropped, useful ones kept', () => {
  assert.equal(readTake({ type: 'self.ask.take' }, 1), null);
  const t = readTake(
    {
      step: 'discuss',
      read_version: 2,
      project: 'couchship',
      project_sure: true,
      projects: [{ name: 'couchship', device_id: 'pc1' }, { device_id: 'x' }, 'bad'],
      mismatches: [{ item_id: 'it_1', theirs: 'put it top right', mine: 'share is in the top right' }, { mine: 'only on my side' }, { question: 'ask one' }],
      words: { about: 'discuss', text: 'drafted words' },
      delivery: { items: [{ item_id: 'it_1', result: 'done' }, 3], summary: 'all done', decisions: [] },
      checks: [{ item_id: 'it_1', verdict: 'ok' }, { verdict: 'ok' }],
      held: 'unsure',
      rework: { kind: 'reject', items: ['it_1', 2] },
      untapped: true,
      answered: 'yes',
      error: 'boom',
    },
    5,
  );
  assert.deepEqual(t, {
    step: 'discuss',
    read_version: 2,
    at: 5,
    project: 'couchship',
    project_sure: true,
    projects: [{ name: 'couchship', device_id: 'pc1' }],
    mismatches: [{ theirs: 'put it top right', item_id: 'it_1', mine: 'share is in the top right' }, { theirs: '', question: 'ask one' }],
    words: { about: 'discuss', text: 'drafted words' },
    delivery: { items: [{ item_id: 'it_1', result: 'done' }], summary: 'all done', decisions: [] },
    checks: [{ item_id: 'it_1', verdict: 'ok' }],
    held: 'unsure',
    rework: { kind: 'reject', items: ['it_1'] },
    untapped: true,
    error: 'boom',
  });
  // drafting words still in progress: text is null
  assert.deepEqual(readTake({ step: 'discuss', words: { about: 'discuss', text: null } }, 1)?.words, { about: 'discuss' });
});

test('when my tap counts as answered by the computer: only if the update is newer than the one at tap (phone time is not compared with computer time; return 12)', () => {
  const tap = (x: Partial<TakeTap>): TakeTap => ({ what: 'discuss', at: 10, base: 5, sent: true, ...x });
  const t = (step: string, x: Record<string, unknown> = {}) => readTake({ step, ...x }, 20)!;
  assert.equal(tapAnswered(tap({}), t('discussing')), true);
  assert.equal(tapAnswered(tap({}), t('new')), false);
  assert.equal(tapAnswered(tap({}), { ...t('discuss'), at: 5 }), false, 'the one at tap time does not count');
  // Phone clock fast: the phone recorded at=10_000 at tap, the computer copy has server time 20, smaller, and still counts as answered
  assert.equal(tapAnswered(tap({ at: 10_000 }), t('discussing')), true, 'a slightly fast phone still gets its answer');
  assert.equal(takeAfter(t('discuss'), tap({ base: 20 })), false);
  assert.equal(takeAfter(t('discuss'), tap({ base: 19 })), true);
  assert.equal(tapAnswered(tap({ what: 'words', about: 'decline' }), t('discuss', { words: { about: 'decline', text: null } })), false, 'still drafting');
  assert.equal(tapAnswered(tap({ what: 'words', about: 'decline' }), t('discuss', { words: { about: 'decline', text: 'sorry' } })), true);
  assert.equal(tapAnswered(tap({ what: 'words', about: 'decline' }), t('discuss', { words: { about: 'discuss', text: 'x' } })), false, 'what was drafted is not this part');
  assert.equal(tapAnswered(tap({ what: 'rework' }), t('reworking')), true);
  assert.equal(tapAnswered(tap({ what: 'rework' }), t('wait_rework')), false);
  assert.equal(tapAnswered(tap({ what: 'stop_rework' }), t('wait_rework')), true);
  assert.equal(tapAnswered(tap({ what: 'stop_rework' }), t('reworking')), false);
  assert.equal(tapAnswered(tap({ what: 'put_off' }), t('new')), true);
  assert.equal(tapAnswered(tap({ what: 'start_in', project: 'p' }), t('wait_project')), false);
  assert.equal(tapAnswered(tap({ what: 'start_in', project: 'p' }), t('starting')), true);
  // Question (convention 1): only words.about is looked at; the same question still pending does not count; a different question or none counts
  assert.equal(tapAnswered(tap({ what: 'send_question', question_id: 'q1' }), t('working', { words: { about: 'question', text: '?', question_id: 'q1' } })), false);
  assert.equal(tapAnswered(tap({ what: 'send_question', question_id: 'q1' }), t('working')), true);
  assert.equal(tapAnswered(tap({ what: 'send_question', question_id: 'q1' }), t('ask_held', { words: { about: 'question', text: '?', question_id: 'q2' } })), true);
  // Delivery: the same one still waiting does not count; handed over or replaced by another counts
  assert.equal(tapAnswered(tap({ what: 'deliver', delivery_id: 'd1' }), t('wait_deliver', { delivery: { items: [], delivery_id: 'd1' } })), false);
  assert.equal(tapAnswered(tap({ what: 'deliver', delivery_id: 'd1' }), t('wait_deliver', { delivery: { items: [], delivery_id: 'd2' } })), true);
  assert.equal(tapAnswered(tap({ what: 'deliver' }), t('delivered')), true);
  assert.equal(tapAnswered(tap({ what: 'continue_in_task' }), t('working', { answered: true })), false);
  // Review item 4: after tapping "keep going", a newer paused update (stopped again) also counts as answered
  assert.equal(tapAnswered(tap({ what: 'continue_in_task' }), t('paused')), true);
  assert.equal(tapAnswered(tap({ what: 'continue_in_task' }), t('working')), true);
  assert.equal(tapAnswered(tap({ what: 'sent' }), t('discuss')), false);
  assert.equal(tapAnswered(tap({ what: 'sent' }), t('discussed')), true);
});

test('read the newly added fields in the convention: question id, delivery id, where it was held, which message the reply is, why it stopped', () => {
  const t = readTake(
    {
      step: 'paused',
      why: 'daily_limit',
      note: 'Read 30 times today, continue tomorrow',
      answer_msg_id: 'm_9',
      words: { about: 'question', text: 'Which one?', question_id: 'q_1' },
      delivery: { items: [], delivery_id: 'd_1' },
      held: 'secret',
      held_at: [{ where: 'file', name: 'a.env' }, { where: 'item', item_id: 'it_2' }, { item_id: 'x' }],
    },
    9,
  )!;
  assert.equal(t.why, 'daily_limit');
  assert.equal(t.note, 'Read 30 times today, continue tomorrow');
  assert.equal(t.answer_msg_id, 'm_9');
  assert.equal(t.words?.question_id, 'q_1');
  assert.equal(t.delivery?.delivery_id, 'd_1');
  assert.deepEqual(t.held_at, [{ where: 'file', name: 'a.env' }, { where: 'item', item_id: 'it_2' }]);
});

test('the computer\'s result is recognised only in six kinds, unknown ones count as failure; the kinds that carry a version (convention 4, 5)', () => {
  assert.deepEqual(['done', 'later', 'refused', 'failed', 'quota', 'unsupported', 'boom', undefined].map(runOutcome), ['done', 'later', 'refused', 'failed', 'quota', 'unsupported', 'failed', 'failed']);
  assert.deepEqual(['deliver', 'rework', 'start_in', 'discuss', 'send_question', 'continue_in_task', 'words', 'put_off', 'stop_rework'].map((w) => needsVersion(w as TakeTap['what'])), [true, true, true, true, true, true, false, false, false]);
});

test('a tap recorded earlier: before resending, look at the current state: ended, a new version, the delivery to hand in changed, the question changed: none are sent (return 4)', () => {
  const r = (state: string, version = 1, take: Record<string, unknown> = {}) => ({ f: { state, version } as never, self: { take: readTake({ step: 'working', ...take }, 1)! } });
  const tap = (x: Partial<TakeTap>): TakeTap => ({ what: 'deliver', at: 1, base: 0, sent: false, seen_version: 1, ...x });
  assert.equal(tapStillValid(r('working'), tap({})), true);
  assert.equal(tapStillValid(r('cancelled'), tap({})), false, 'the other side cancelled');
  assert.equal(tapStillValid(r('delivered'), tap({})), false, 'already delivered');
  assert.equal(tapStillValid(r('working', 2), tap({})), false, 'the other side changed a version');
  assert.equal(tapStillValid(r('working', 1, { delivery: { items: [], delivery_id: 'd2' } }), tap({ delivery_id: 'd1' })), false, 'the delivery to hand in changed');
  assert.equal(tapStillValid(r('working', 1, { words: { about: 'question', text: '?', question_id: 'q2' } }), tap({ what: 'send_question', question_id: 'q1' })), false);
  assert.equal(tapStillValid(r('working'), tap({ what: 'discuss' })), false, 'already working, no more discussing');
  assert.equal(tapStillValid(r('sent'), tap({ what: 'rework' })), false, 'not accepted yet, no rework');
  assert.equal(tapStillValid(r('sent'), tap({ what: 'discuss' })), true);
});

test('the message sent to the computer: per the take table in protocol section 6, only fields that exist; "sent" is recorded only on the phone and not sent', () => {
  const T = { at: 1, base: 0, sent: false };
  assert.deepEqual(tapPayload('ask_1', { what: 'discuss', seen_version: 1, ...T }), { type: 'ask.run', what: 'discuss', ask_id: 'ask_1', seen_version: 1 });
  assert.deepEqual(tapPayload('ask_1', { what: 'rework', text: 'Make the title shorter', seen_version: 2, ...T }), { type: 'ask.run', what: 'rework', ask_id: 'ask_1', text: 'Make the title shorter', seen_version: 2 });
  assert.deepEqual(tapPayload('ask_1', { what: 'words', about: 'giveup', ...T }), { type: 'ask.run', what: 'words', ask_id: 'ask_1', about: 'giveup' });
  assert.deepEqual(tapPayload('ask_1', { what: 'deliver', delivery_id: 'd_1', seen_version: 1, ...T }), { type: 'ask.run', what: 'deliver', ask_id: 'ask_1', delivery_id: 'd_1', seen_version: 1 });
  assert.deepEqual(tapPayload('ask_1', { what: 'send_question', question_id: 'q_1', seen_version: 1, ...T }), { type: 'ask.run', what: 'send_question', ask_id: 'ask_1', question_id: 'q_1', seen_version: 1 });
  assert.equal(tapPayload('ask_1', { what: 'sent', ...T }), null);
});

async function rig() {
  const db = openNodeDb();
  await R.prepareDb(db);
  let now = 1_000;
  let pcUp = false;
  const ran: { pc: string | undefined; p: Record<string, unknown> }[] = [];
  const mine: Record<string, unknown>[] = [];
  const book = new AskBook({
    db,
    me: ME,
    post: async (to, p) => (to === ME ? mine.push(p) : 0, `m_${now}`),
    say: async () => ({}) as never,
    toPc: (pc, p) => (pcUp ? (ran.push({ pc, p }), true) : false),
    // When it is not yet known which computer, the app picks one (M3a send works this way)
    pickPc: () => 'pc_any',
    now: () => now,
  });
  // The other side's brief is written into the local database (just as the send/receive core writes it on receipt)
  await db.run('INSERT INTO ask_events (ask_id, msg_id, server_ms, body) VALUES (?, ?, ?, ?)', [
    ASK,
    'm_brief',
    500,
    JSON.stringify({ type: 'ask.brief', schema: 1, ask_id: ASK, by: 'human', role: 'sender', title: 'Change the export', one_line: 'o', want: 'w', items: [{ item_id: 'it_1', text: 'a' }], _from: S, _peer: S }),
  ]);
  await book.onEvent(ASK);
  return { db, book, ran, mine, setNow: (x: number) => (now = x), setPc: (x: boolean) => (pcUp = x) };
}

test('receiving the computer\'s take progress: record which computer sent it; an old one does not overwrite a new one; once answered the tap I made is no longer pending; carries the version', async () => {
  const { book, setNow, setPc, ran } = await rig();
  setPc(true);
  setNow(2_000);
  assert.equal(await book.take(ASK, { what: 'discuss' }), true);
  const { req, ...p0 } = ran[0].p;
  assert.deepEqual(p0, { type: 'ask.run', what: 'discuss', ask_id: ASK, seen_version: 1 });
  assert.equal(req, book.asks.get(ASK)?.self.tap?.req, 'each tap carries its own id (convention 13)');
  assert.equal(book.asks.get(ASK)?.self.tap?.what, 'discuss');
  assert.equal(book.asks.get(ASK)?.self.tap?.base, 0, 'at the time of the tap there was no computer copy yet');
  await book.onSelf({ type: 'self.ask.take', ask_id: ASK, step: 'discussing', read_version: 1 }, { from_device: 'pc1', at: 3_000 });
  let s = book.asks.get(ASK)!.self;
  assert.equal(s.take?.step, 'discussing');
  assert.equal(s.take_pc, 'pc1');
  assert.equal(s.tap, undefined);
  // An old (late-arriving) one does not overwrite
  await book.onSelf({ type: 'self.ask.take', ask_id: ASK, step: 'new', read_version: 1 }, { from_device: 'pc1', at: 2_500 });
  assert.equal(book.asks.get(ASK)!.self.take?.step, 'discussing');
  // Later instructions go to the computer that sent the progress; the time of the copy then is recorded at tap
  setNow(4_000);
  await book.take(ASK, { what: 'words', about: 'decline' });
  assert.equal(ran[1].pc, 'pc1');
  assert.equal(book.asks.get(ASK)!.self.tap?.base, 3_000);
  // Unknown matters and ones without a step are not taken in
  await book.onSelf({ type: 'self.ask.take', ask_id: 'ask_nope', step: 'new' }, { from_device: 'pc1', at: 9_000 });
  await book.onSelf({ type: 'self.ask.take', ask_id: ASK }, { from_device: 'pc1', at: 9_000 });
  s = book.asks.get(ASK)!.self;
  assert.equal(s.take?.step, 'discussing');
  assert.equal(s.tap?.what, 'words');
  // "sent" is recorded only on the phone: not sent, counted as sent on the spot
  assert.equal(await book.take(ASK, { what: 'sent' }), true);
  assert.equal(ran.length, 2);
});

test('"look in the project" and "retry" go only to the computer that claimed the matter (return 10)', async () => {
  const { book, db, setPc, ran } = await rig();
  setPc(true);
  await book.onSelf({ type: 'self.ask.take', ask_id: ASK, step: 'working', read_version: 1 }, { from_device: 'pc_take', at: 3_000 });
  await db.run('INSERT INTO ask_events (ask_id, msg_id, server_ms, body) VALUES (?, ?, ?, ?)', [ASK, 'm_q', 3_100, JSON.stringify({ type: 'ask.question', schema: 1, ask_id: ASK, by: 'clone', role: 'sender', question_id: 'q_1', text: 'Where to put it?', _from: S, _peer: S })]);
  await book.onEvent(ASK);
  await book.look(ASK, 'q_1');
  await book.retry(ASK);
  assert.ok(ran.length >= 1);
  for (const x of ran) assert.equal(x.pc, 'pc_take');
  // When looking up and the computer replies "not done" (refused etc.), the spinner is cleared and does not spin forever (convention 5); not_found writes "not found"
  // After merging into M3a: a failed lookup is recorded as the status line the computer said (shown on the page as "lookup failed" with the computer's sentence)
  assert.equal(book.asks.get(ASK)!.self.look?.q_1, 'looking');
  await book.onRunResult({ type: 'ask.run.result', ask_id: ASK, question_id: 'q_1', outcome: 'refused' });
  assert.equal((book.asks.get(ASK)!.self.look?.q_1 as { outcome: string }).outcome, 'refused');
  await book.look(ASK, 'q_1');
  await book.onRunResult({ type: 'ask.run.result', ask_id: ASK, question_id: 'q_1', outcome: 'not_found' });
  assert.equal(book.asks.get(ASK)!.self.look?.q_1, 'notfound');
});

test('each kind of drafted words keeps one copy: drafting "say a word" does not replace the "discuss requirements" part; when revising the old one stays, if the computer is unreachable it is recorded and resent once connected (return 5)', async () => {
  const { book, setNow, setPc, ran } = await rig();
  setPc(true);
  await book.onSelf({ type: 'self.ask.take', ask_id: ASK, step: 'discuss', read_version: 1, words: { about: 'discuss', text: 'old words' } }, { from_device: 'pc1', at: 1_500 });
  await book.onSelf({ type: 'self.ask.take', ask_id: ASK, step: 'discuss', read_version: 1, words: { about: 'decline', text: 'sorry' } }, { from_device: 'pc1', at: 1_600 });
  let s = book.asks.get(ASK)!.self;
  assert.deepEqual(s.take_words, { discuss: 'old words', decline: 'sorry' });
  setPc(false);
  setNow(2_000);
  assert.equal(await book.take(ASK, { what: 'words', about: 'discuss', text: '  be politer ' }), false);
  s = book.asks.get(ASK)!.self;
  assert.equal(s.take_words?.discuss, 'old words');
  const { req: _r, ...tap0 } = s.tap!;
  assert.deepEqual(tap0, { what: 'words', about: 'discuss', text: 'be politer', at: 2_000, base: 1_600, sent: false });
  assert.equal(ran.length, 0);
  setPc(true);
  await book.flushTaps();
  assert.deepEqual({ ...ran[0].p, req: undefined }, { type: 'ask.run', what: 'words', ask_id: ASK, about: 'discuss', text: 'be politer', req: undefined });
  assert.equal(book.asks.get(ASK)!.self.tap?.sent, true);
  // One already resent is not sent again
  await book.flushTaps();
  assert.equal(ran.length, 1);
  await book.clearTap(ASK);
  s = book.asks.get(ASK)!.self;
  assert.equal(s.tap, undefined);
  // What I delegated out does not follow this route
  assert.equal(await book.take('ask_nope', { what: 'discuss' }), false);
});

test('a tap made while the computer slept: if the matter changed by the time it woke, it is not sent and is cleared (return 4)', async () => {
  const { book, db, setNow, setPc, ran } = await rig();
  setPc(false);
  setNow(2_000);
  await book.take(ASK, { what: 'discuss' });
  assert.equal(book.asks.get(ASK)!.self.tap?.seen_version, 1);
  // The other side cancelled while asleep
  await db.run('INSERT INTO ask_events (ask_id, msg_id, server_ms, body) VALUES (?, ?, ?, ?)', [ASK, 'm_c', 2_500, JSON.stringify({ type: 'ask.cancel', schema: 1, ask_id: ASK, by: 'human', role: 'sender', _from: S, _peer: S })]);
  await book.onEvent(ASK);
  setPc(true);
  await book.flushTaps();
  assert.equal(ran.length, 0);
  assert.equal(book.asks.get(ASK)!.self.tap, undefined);
});

test('computer replies "not done": clear the spinner, write that sentence; unknown results count as failure; done keeps waiting as before (convention 5)', async () => {
  const { book, setPc } = await rig();
  setPc(true);
  await book.take(ASK, { what: 'discuss' });
  await book.onRunResult({ type: 'ask.run.result', ask_id: ASK, what: 'discuss', outcome: 'done' });
  assert.equal(book.asks.get(ASK)!.self.tap?.what, 'discuss');
  await book.onRunResult({ type: 'ask.run.result', ask_id: ASK, what: 'discuss', outcome: 'refused', card_text: 'The requirements just changed, take another look' });
  let s = book.asks.get(ASK)!.self;
  assert.equal(s.tap, undefined);
  assert.deepEqual(s.take_err, { outcome: 'refused', at: 1_000, text: 'The requirements just changed, take another look' });
  // Tap again and the old sentence is cleared
  await book.take(ASK, { what: 'discuss' });
  assert.equal(book.asks.get(ASK)!.self.take_err, undefined);
  await book.onRunResult({ type: 'ask.run.result', ask_id: ASK, what: 'discuss', outcome: 'whatever' });
  s = book.asks.get(ASK)!.self;
  assert.equal(s.take_err?.outcome, 'failed');
  // A new copy from the computer arrived, this sentence is cleared too
  await book.onSelf({ type: 'self.ask.take', ask_id: ASK, step: 'discussing', read_version: 1 }, { from_device: 'pc1', at: 3_000 });
  assert.equal(book.asks.get(ASK)!.self.take_err, undefined);
});

test('ignore: record when it was ignored and tell my other devices; ignoring and un-ignoring on another device follows', async () => {
  const { book, setNow, mine } = await rig();
  setNow(7_000);
  await book.ignore(ASK, true);
  assert.equal(book.asks.get(ASK)!.self.ignored_at, 7_000);
  assert.deepEqual(mine.at(-1), { type: 'self.ask.ignore', ask_id: ASK, ignored: true });
  await book.ignore(ASK, false);
  assert.equal(book.asks.get(ASK)!.self.ignored_at, undefined);
  await book.onSelf({ type: 'self.ask.ignore', ask_id: ASK, ignored: true }, { from_device: 'phone2', at: 8_000 });
  assert.equal(book.asks.get(ASK)!.self.ignored_at, 8_000);
});

// ================================================================ Review of 12-11 evening: the remaining 5 places and the joint changes
test('review item 1: tapping "send to" on the clone\'s question, the computer replies not done (with question_id), the card comes back, that sentence is written', async () => {
  const { book, setPc } = await rig();
  setPc(true);
  await book.onSelf({ type: 'self.ask.take', ask_id: ASK, step: 'ask_held', read_version: 1, words: { about: 'question', text: 'Include the date?', question_id: 'q_9' } }, { from_device: 'pc1', at: 3_000 });
  await book.take(ASK, { what: 'send_question' });
  assert.equal(book.asks.get(ASK)!.self.tap?.question_id, 'q_9');
  await book.onRunResult({ type: 'ask.run.result', ask_id: ASK, what: 'send_question', question_id: 'q_9', outcome: 'refused', card_text: 'The requirements just changed, take another look' });
  const s = book.asks.get(ASK)!.self;
  assert.equal(s.tap, undefined, 'the card came back');
  assert.equal(s.take_err?.text, 'The requirements just changed, take another look');
});
test('review item 1: "retry" is refused, the computer\'s sentence is written as is', async () => {
  const { book, setPc } = await rig();
  setPc(true);
  await book.retry(ASK);
  await book.onRunResult({ type: 'ask.run.result', ask_id: ASK, what: 'retry', outcome: 'refused', card_text: 'This matter has ended' });
  assert.equal(book.asks.get(ASK)!.self.take_err?.text, 'This matter has ended');
});
test('convention 13: match the result by id, do not use the previous tap\'s result to clear the next one', () => {
  const tap: TakeTap = { what: 'discuss', at: 1, base: 0, sent: true, req: 'rq_2' };
  assert.equal(resultFor(tap, { what: 'discuss', req: 'rq_1', outcome: 'refused' }), false, 'the previous tap\'s');
  assert.equal(resultFor(tap, { what: 'discuss', req: 'rq_2', outcome: 'refused' }), true);
  assert.equal(resultFor(tap, { what: 'deliver', outcome: 'refused' }), false, 'the reply is not for this action');
  assert.equal(resultFor(tap, { what: 'discuss', outcome: 'refused' }), true, 'the computer carried no id so match by what');
  const q: TakeTap = { what: 'send_question', question_id: 'q1', at: 1, base: 0, sent: true };
  assert.equal(resultFor(q, { question_id: 'q2', outcome: 'refused' }), false, 'another question (look in the project)');
  assert.equal(resultFor(q, { question_id: 'q1', outcome: 'refused' }), true);
  assert.equal(resultFor(tap, { draft_id: 'dr_1', outcome: 'failed' }), false, 'the draft\'s');
});
test('review item 4: computer awake and 2 minutes with no reply, the button comes back; asleep or never sent do not count', () => {
  const tap: TakeTap = { what: 'deliver', at: 1_000, base: 0, sent: true };
  assert.equal(tapStale(tap, 1_000 + TAP_WAIT_MS - 1, true), false);
  assert.equal(tapStale(tap, 1_000 + TAP_WAIT_MS + 1, true), true);
  assert.equal(tapStale(tap, 1_000 + TAP_WAIT_MS + 1, false), false, 'computer asleep: wait for it to wake');
  assert.equal(tapStale({ ...tap, sent: false }, 1_000 + TAP_WAIT_MS + 1, true), false);
});
test('joint changes: when changed so it is not sent, record one line, and the text I typed is kept', async () => {
  const { book, db, setNow, setPc, ran } = await rig();
  await db.run('INSERT INTO ask_events (ask_id, msg_id, server_ms, body) VALUES (?, ?, ?, ?)', [ASK, 'm_acc', 600, JSON.stringify({ type: 'ask.accept', schema: 1, ask_id: ASK, by: 'human', role: 'taker', _from: ME, _peer: S })]);
  await book.onEvent(ASK);
  setPc(false);
  setNow(2_000);
  await book.take(ASK, { what: 'rework', text: 'Make the title shorter' });
  await db.run('INSERT INTO ask_events (ask_id, msg_id, server_ms, body) VALUES (?, ?, ?, ?)', [ASK, 'm_rev', 2_500, JSON.stringify({ type: 'ask.revise', schema: 1, ask_id: ASK, by: 'human', role: 'sender', items: [{ item_id: 'it_1', text: 'b' }], _from: S, _peer: S })]);
  await book.onEvent(ASK);
  setPc(true);
  await book.flushTaps();
  assert.equal(ran.length, 0);
  assert.deepEqual(book.asks.get(ASK)!.self.take_err, { outcome: 'changed', at: 2_000, kept: 'Make the title shorter' });
});
test('joint changes: on a new version or a new round of rework the previous round\'s drafted words are cleared; while a question waits, drafted words go in drafted and the question stays (convention 14, C3c change)', async () => {
  const { book } = await rig();
  await book.onSelf({ type: 'self.ask.take', ask_id: ASK, step: 'discuss', read_version: 1, words: { about: 'discuss', text: 'old words' } }, { from_device: 'pc1', at: 1_500 });
  await book.onSelf({ type: 'self.ask.take', ask_id: ASK, step: 'discuss', read_version: 2 }, { from_device: 'pc1', at: 1_600 });
  assert.deepEqual(book.asks.get(ASK)!.self.take_words, {}, 'changed a version');
  await book.onSelf({ type: 'self.ask.take', ask_id: ASK, step: 'working', read_version: 2, words: { about: 'cannot', text: 'cannot do it' } }, { from_device: 'pc1', at: 1_700 });
  await book.onSelf({ type: 'self.ask.take', ask_id: ASK, step: 'wait_rework', read_version: 2 }, { from_device: 'pc1', at: 1_800 });
  assert.deepEqual(book.asks.get(ASK)!.self.take_words, {}, 'a new round of rework');
  await book.onSelf({ type: 'self.ask.take', ask_id: ASK, step: 'working', read_version: 2, words: { about: 'question', text: 'Include the date?', question_id: 'q1' } }, { from_device: 'pc1', at: 1_900 });
  await book.onSelf({ type: 'self.ask.take', ask_id: ASK, step: 'working', read_version: 2, words: { about: 'question', text: 'Include the date?', question_id: 'q1' }, drafted: { about: 'giveup', text: 'I will stop first' } }, { from_device: 'pc1', at: 2_000 });
  let s = book.asks.get(ASK)!.self;
  assert.equal(s.take_q?.question_id, 'q1', 'when drafting other words the question stays');
  assert.equal(s.take_words?.giveup, 'I will stop first', 'the part drafted in drafted is taken in');
  // After the question is sent or dismissed, drafted words stay in words as before: now the question is gone
  await book.onSelf({ type: 'self.ask.take', ask_id: ASK, step: 'working', read_version: 2, words: { about: 'cannot', text: 'cannot do it' } }, { from_device: 'pc1', at: 2_050 });
  s = book.asks.get(ASK)!.self;
  assert.equal(s.take_q, undefined, 'words is not a question: no question waiting');
  assert.equal(s.take_words?.giveup, 'I will stop first');
  await book.onSelf({ type: 'self.ask.take', ask_id: ASK, step: 'working', read_version: 2 }, { from_device: 'pc1', at: 2_100 });
  s = book.asks.get(ASK)!.self;
  assert.equal(s.take_q, undefined, 'nothing carried: the question is gone');
});
test('joint changes: tapping "say a word" right after the words were sent, "sent" is not lost; it is cleared only once the computer moves on', async () => {
  const { book, setPc } = await rig();
  setPc(true);
  await book.onSelf({ type: 'self.ask.take', ask_id: ASK, step: 'discuss', read_version: 1, words: { about: 'discuss', text: 'ask first' } }, { from_device: 'pc1', at: 1_500 });
  await book.take(ASK, { what: 'sent' });
  await book.take(ASK, { what: 'words', about: 'decline' });
  assert.equal(book.asks.get(ASK)!.self.said_base, 1_500);
  await book.onSelf({ type: 'self.ask.take', ask_id: ASK, step: 'discussed', read_version: 1 }, { from_device: 'pc1', at: 1_600 });
  assert.equal(book.asks.get(ASK)!.self.said_base, undefined);
});
test('convention 11: same-named projects carry id, folder; on starting work the id is carried back as project_id', () => {
  const t = readTake({ step: 'wait_project', projects: [{ name: 'app', device_id: 'd', id: 'p1', folder: 'work' }, { name: 'app', device_id: 'd', id: 'p2', folder: 'home' }] }, 1)!;
  assert.deepEqual(t.projects, [{ name: 'app', device_id: 'd', id: 'p1', folder: 'work' }, { name: 'app', device_id: 'd', id: 'p2', folder: 'home' }]);
  assert.deepEqual(tapPayload('a', { what: 'start_in', project: 'app', project_id: 'p2', seen_version: 1, at: 1, base: 0, sent: false }), { type: 'ask.run', what: 'start_in', ask_id: 'a', project: 'app', project_id: 'p2', seen_version: 1 });
});

// ================================================================ the two things decided in C3c: drafted, drop_question
test('tapping "say a word" while a question waits: the drafted part is in drafted, recognising it clears the spinner (it will not spin forever)', async () => {
  const t = readTake({ step: 'working', read_version: 1, words: { about: 'question', text: 'Is this date format OK?', question_id: 'q_4' }, drafted: { about: 'giveup', text: 'stop here for now' } }, 5)!;
  assert.deepEqual(t.drafted, { about: 'giveup', text: 'stop here for now' });
  assert.deepEqual(wordsIn(t, 'giveup'), { about: 'giveup', text: 'stop here for now' });
  assert.equal(wordsIn(t, 'question')?.text, 'Is this date format OK?');
  assert.equal(wordsIn(t, 'decline'), null);
  const tap: TakeTap = { what: 'words', about: 'giveup', at: 1, base: 0, sent: true };
  assert.equal(tapAnswered(tap, t), true);
  // Still drafting (drafted has no text): keep waiting as before
  assert.equal(tapAnswered(tap, readTake({ step: 'working', words: { about: 'question', text: '?' }, drafted: { about: 'giveup' } }, 5)!), false);
});

test('"stop asking": send drop_question with the question id; the computer\'s result is matched by id; if the question changed it is not resent', async () => {
  const { book, setPc, ran } = await rig();
  setPc(true);
  await book.onSelf({ type: 'self.ask.take', ask_id: ASK, step: 'working', read_version: 1, words: { about: 'question', text: 'Include the date?', question_id: 'q_9' } }, { from_device: 'pc1', at: 3_000 });
  assert.equal(await book.take(ASK, { what: 'drop_question' }), true);
  const { req, ...p } = ran[0].p;
  assert.deepEqual(p, { type: 'ask.run', what: 'drop_question', ask_id: ASK, question_id: 'q_9' });
  assert.equal(ran[0].pc, 'pc1');
  // The computer's result carries req_msg_id (the id of that ask.run)
  const tap = book.asks.get(ASK)!.self.tap!;
  assert.equal(resultFor(tap, { what: 'drop_question', req_msg_id: req, outcome: 'refused' }), true);
  assert.equal(resultFor(tap, { what: 'drop_question', req_msg_id: 'm_other', outcome: 'refused' }), false);
  assert.equal(resultFor(tap, { what: 'drop_question', question_id: 'q_9', outcome: 'refused' }), true);
  // The computer dismissed it: the next copy has no question, that tap is cleared and the question is gone
  await book.onSelf({ type: 'self.ask.take', ask_id: ASK, step: 'working', read_version: 1 }, { from_device: 'pc1', at: 4_000 });
  const s = book.asks.get(ASK)!.self;
  assert.equal(s.tap, undefined);
  assert.equal(s.take_q, undefined);
  // Sleeping when "stop asking" was tapped, on waking the question had already changed: not sent
  const r = { f: { state: 'working', version: 1 } as never, self: { take: readTake({ step: 'working', words: { about: 'question', text: '?', question_id: 'q_10' } }, 1)! } };
  assert.equal(tapStillValid(r, { what: 'drop_question', question_id: 'q_9', at: 1, base: 0, sent: false }), false);
});
