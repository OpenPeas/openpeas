// Rules for the clone parts on the phone (people/clone.ts, cloneCard.ts, cloneCards.ts): samples follow the protocol ones, the data is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as C from './clone.ts';
import * as K from './cloneCard.ts';
import { cloneCards, contactNotices, SELF } from './cloneCards.ts';
import { homeAsks, tierOf } from '../screens/home/askCards.ts';
import { contactsBadge, lastLineText, type ContactView } from './model.ts';
import { applyLocal } from './ops.ts';
import { emptyPeople } from './cache.ts';
import type { ChatMsg } from './repo.ts';
import { withRecent } from './report.ts';
import { withReportLines } from './tierLog.ts';
import { logLine } from '../screens/me/logText.ts';
import { tr as trZh, trEn as tr } from './testTr.test-helper.ts';

const ROOT = join(import.meta.dirname, '..', '..', '..', '..', 'docs', 'protocol', 'samples', 'people');
const sample = (n: string) => JSON.parse(readFileSync(join(ROOT, `${n}.json`), 'utf8'));
const WEB = 'web:thr_9cca8dc0d7db542a3a60786d';
const LI = 'a_ff572c28f6c8bb8b94058dac';
const c = (x: Partial<ContactView> = {}): ContactView => ({ account_id: LI, email: 'li@example.com', notify: 'all', reach: 'ok', since_ms: 1, ...x });
const info = (x: Partial<C.CloneInfo> = {}): C.CloneInfo => ({ awake: true, online: true, home: 'd_1', homeOnline: true, ...x });
const NOW = 1_000;
/** Hash of web:thr_9cca8dc0d7db542a3a60786d; the computer-side tests use the same one */
const WHO_WEB = 'vr_f6afeaf2843efe1ea561acad';
const nameOf = (p: string) => (p === WEB ? 'Wang Yi' : 'Xiaobei');
const cards = (b: C.Box) => cloneCards(b, { nameOf, tr });

test('not fetched, not woken, online, offline, computer offline; when the computer is back it follows what I chose before', () => {
  assert.equal(C.lookOf(null, false), 'unknown');
  assert.equal(C.lookOf(info({ awake: false }), true), 'asleep');
  assert.equal(C.lookOf(info(), false), 'online');
  assert.equal(C.lookOf(info({ online: false }), false), 'offline');
  assert.equal(C.lookOf(info({ homeOnline: false }), false), 'pcOffline');
  assert.equal(C.lookOf(info({ homeOnline: false, online: false }), false), 'pcOff');
  assert.equal(C.lookOf(info({ homeOnline: false, online: false }), true), 'offline'); // If the phone can reach that computer it counts as on
  const s = C.readSettings(sample('http/clone.settings.response'))!;
  assert.deepEqual(s, { awake: true, online: true, approval: true, home: 'd_0e03df48a594f5f1ffc08180', homeOnline: true, page: 'ning.dev' }); // approval: whether people who come in need my approval
  // My web page: disabled, not woken, or on another server does not count (my code then stays the kind that can only be scanned in the app)
  for (const x of [{ address_disabled: true }, { awake: false }, { address: null, url: null }, { url: 'https://chat.acme.com/u/ning.dev' }]) assert.equal(C.readSettings({ ...sample('http/clone.settings.response'), ...x })!.page, undefined);
  // The web page moved to openpeas.com: the new core gives openpeas.com, the old core gives couchship.com, both count; a mismatched name or another domain does not
  for (const url of ['https://openpeas.com/u/ning.dev', 'https://couchship.com/u/ning.dev']) assert.equal(C.readSettings({ ...sample('http/clone.settings.response'), url })!.page, 'ning.dev', url);
  for (const url of ['https://openpeas.com/u/other.one', 'https://openpeas.com.evil.example/u/ning.dev', 'http://openpeas.com/u/ning.dev']) assert.equal(C.readSettings({ ...sample('http/clone.settings.response'), url })!.page, undefined, url);
  const st = C.readState(sample('sync/clone.state'), { ...s, home: 'd_db4ac7ee437e573cbbeb458c', homeOnline: false, online: false }, 'd_db4ac7ee437e573cbbeb458c')!;
  assert.equal(st.online, true);
  assert.equal(st.page, 'ning.dev', 'the state from the computer carries no web page, so what was known before is kept');
  assert.equal(st.homeOnline, false, 'an earlier message from the computer is not taken as it being on now');
  assert.equal(C.readSettings({}), null);
});

test('three tiers default to "clone handles it"; when offline all three rows are grey and the earlier choice stays ticked; when not woken the line is hidden', () => {
  assert.equal(C.tierNow(c(), 'online'), 'receive');
  assert.equal(C.tierNow(c({ tier: 'receive_work' }), 'online'), 'receive_work');
  for (const look of ['asleep', 'offline', 'unknown', 'pcOff'] as const) assert.equal(C.tierNow(c(), look), 'me');
  // Computer is just off and I chose online: follow my choice, continue when it wakes
  assert.equal(C.tierNow(c(), 'pcOffline'), 'receive');
  assert.equal(C.tierLine(c(), 'asleep'), null);
  assert.equal(C.tierLine(c(), 'unknown'), null);
  assert.equal(tr(C.tierLine(c(), 'online')!.key), 'Clone replies');
  assert.equal(tr(C.tierLine(c({ tier: 'me' }), 'pcOffline')!.key), 'Clone offline');
  assert.deepEqual(C.tierRows(c({ tier: 'receive_work' }), 'offline').map((r) => [r.on, r.can]), [[false, false], [false, false], [true, false]]);
  assert.deepEqual(C.tierRows(c({ tier: 'me' }), 'online').map((r) => [r.on, r.can]), [[true, true], [false, true], [false, true]]);
  // They changed their account key and I have not tapped "Got it": "act directly" drops for now
  assert.equal(C.pickedTier(c({ tier: 'receive_work', keyChanged: true })), 'receive');
  assert.equal(tierOf([c()], LI, 'online'), 'receive');
  assert.equal(tierOf([c({ tier: 'receive' })], LI, 'offline'), 'me');
});

test('phone and computer must compute the same: both follow the same table (crates/core/tests/tier_table.rs on the computer side too)', () => {
  const rows = JSON.parse(readFileSync(new URL('../../../../docs/protocol/tier-table.json', import.meta.url), 'utf8')).rows as { awake: boolean | null; online: boolean | null; picked: string | null; key_changed: boolean; web: boolean; tier: string }[];
  assert.ok(rows.length >= 10);
  for (const r of rows)
    for (const homeOnline of [true, false]) {
      const look = C.lookOf(r.awake === null ? null : info({ awake: r.awake, online: !!r.online, homeOnline }), false);
      const who = { ...(r.web ? C.webRow('thr_1', 'a_1', 5) : c()), ...(r.picked ? { tier: r.picked as C.Tier } : {}), keyChanged: r.key_changed };
      assert.equal(C.tierNow(who, look), r.tier, JSON.stringify({ ...r, homeOnline }));
    }
});

test('people from the web always get "clone handles it", and the third row says why it cannot act directly', () => {
  const w = C.webRow('thr_1', 'a_1', 5);
  assert.equal(C.pickedTier({ ...w, tier: 'receive_work' }), 'receive');
  assert.deepEqual(C.tierRows(w, 'online').map((r) => [r.on, r.can, r.webNote]), [[false, false, false], [true, true, false], [false, false, true]]);
});

test('web visitors go in the same contacts list; an approved person is not listed twice; deleted ones are removed; unread counts still add up', () => {
  const ts = C.readThreads(sample('http/web.threads.list.response'))!;
  const visitor = ts[0].visitor_account;
  const was = [c({ account_id: visitor, reach: 'needs_update' }), c()];
  const all = C.mergeThreads(was, ts, 'https://api.example.com');
  const row = all.find((x) => x.web)!;
  assert.equal(row.account_id, WEB);
  assert.equal(row.publicName, 'Wang Yi');
  assert.match(row.publicAvatarUrl!, /^https:\/\/api\.example\.com\/w\/api\/avatar\//);
  assert.deepEqual(C.listed(all).map((x) => x.account_id).sort(), [LI, WEB].sort());
  // They later installed the app and spoke in it: two conversations, two rows
  assert.equal(C.listed(all.map((x) => (x.account_id === visitor ? { ...x, reach: 'ok' as const } : x))).length, 3);
  const kept = C.mergeThreads(all.map((x) => (x.web ? { ...x, unread: 2, remark: 'Barber shop' } : x)), ts, 'https://api.example.com');
  assert.equal(contactsBadge(kept), 2);
  assert.equal(kept.find((x) => x.web)!.remark, 'Barber shop');
  assert.equal(C.mergeThreads(kept, [], '').some((x) => x.web), false);
  assert.equal(C.mergeThreads([], [{ ...ts[0], state: 'waiting_owner' }], '').length, 0, 'not yet approved ones appear only on the request card');
});

test('no clone and no web visitors: the list is unchanged and home gets no extra card', () => {
  const mine = [c()];
  assert.equal(C.mergeThreads(mine, [], ''), mine);
  assert.equal(C.listed(mine), mine);
  const x = { asks: [], drafts: [], requests: [], nameOf, now: 1, tr };
  assert.deepEqual(homeAsks({ ...x, clone: cards(C.emptyBox()) }), homeAsks(x));
  assert.deepEqual(C.chatOf(C.emptyBox(), LI, NOW), { ...C.NO_CHAT, keepPeer: LI });
});

test('what the clone cannot answer goes to home; once answered (done) it is dismissed; done arriving before the card means it is not shown', () => {
  let b = C.onNotice(C.emptyBox(), sample('self.notice.clone_question'), 100);
  const [x] = cards(b);
  assert.equal(x.kind, 'visitorAsk');
  assert.equal(x.web, true);
  assert.equal(x.title, 'Can you come install it on the weekend?');
  assert.equal(x.gray, 'Wang Yi asked something your clone couldn’t answer');
  assert.deepEqual(x.lines, ['Your clone told Wang Yi it would check with you first']);
  assert.equal(C.chatOf(b, WEB, NOW).question?.question_id, 'cq_5a1446e2756b0e9667b43601');
  b = C.onNotice(b, sample('self.notice.clone_question.done'), 200);
  assert.equal(cards(b).length, 0);
  assert.equal(cards(C.onNotice(b, sample('self.notice.clone_question'), 150)).length, 0);
  assert.equal(cards(C.onNotice(b, sample('self.notice.clone_question'), 300)).length, 1, 'asked the same line again later, so it shows as usual');
});

test('the batch-of-follow-ups card: its first line is my own clone', () => {
  const [x] = cards(C.onNotice(C.emptyBox(), sample('self.notice.clone_questions'), 100));
  assert.equal(x.kind, 'fillIn');
  assert.equal(x.peer, SELF);
  assert.equal(x.title, 'Your clone has 2 questions for you');
  assert.equal(x.list?.length, 2);
});

test('three-line intent; dismissed once I reply personally', () => {
  let b = C.onNotice(C.emptyBox(), sample('self.notice.visitor_intent'), 100);
  const [x] = cards(b);
  assert.equal(x.kind, 'intro');
  assert.equal(x.title, 'Build a booking mini program');
  assert.deepEqual(x.lines, ['Who: Wang Yi (from the web)', 'About: Build a booking mini program', 'Wants: Send a quote']);
  b = C.onMine(b, WEB, 99);
  assert.equal(cards(b).length, 1, 'what I said earlier does not count as replying to it');
  b = C.onMine(b, WEB, 101);
  assert.equal(cards(b).length, 0);
  assert.equal(cards(C.onNotice(b, sample('self.notice.visitor_intent'), 100)).length, 0, 'a late arrival is not shown again');
});

test('I step in and say a line: what they asked, what the clone drafted and what the server holds all go out of date, while newer ones after that show as usual', () => {
  let b = C.onNotice(C.emptyBox(), sample('self.notice.clone_question'), 100);
  b = C.onPending(b, { pending_id: 'pd_9', web_thread_id: WEB.slice(4), text: 'Thursday works', reason: 'time' }, 100);
  b = C.onWebReply(b, { peer: WEB, reply_id: 'rpl_9', state: 'pending', p: { text: 'x' }, at: 100 });
  b = C.onMine(b, WEB, 101);
  assert.equal(cards(b).length, 0);
  b = C.onPending(b, { pending_id: 'pd_10', web_thread_id: WEB.slice(4), text: 'Friday works', reason: 'time' }, 102);
  assert.equal(C.chatOf(b, WEB, NOW).pending?.id, 'pd_10');
});

test('scheduling and quotes: one card per line waiting for my approval, and the reminder card and the line are not shown as two cards', () => {
  let b = C.onPending(C.emptyBox(), sample('self.clone.pending'), 100);
  assert.deepEqual([cards(b)[0].kind, cards(b)[0].title, cards(b)[0].need], ['draftSay', 'Any progress on that thing from last week?', 'Needs input · approve']);
  b = C.onPending(b, sample('self.clone.pending.done'), 200);
  assert.equal(cards(b).length, 0);

  b = C.onNotice(C.emptyBox(), sample('self.notice.quote'), 100);
  assert.equal(cards(b)[0].kind, 'quote', 'the line has not arrived yet, so follow the reminder card');
  b = C.onPending(b, sample('self.clone.pending.quote'), 101);
  assert.equal(cards(b).length, 1);
  const [q] = cards(b);
  assert.deepEqual([q.kind, q.title, q.gray, q.web], ['quote', 'Wang Yi wants a 20% discount', '13,000 yuan at your prices', true]);
  // They said something new and the computer sends a void: card and reminder are dismissed together
  b = C.onPending(b, { pending_id: 'pd_361f9bdc35b413ccde88b69f', done: 'dropped' }, 300);
  assert.equal(cards(b).length, 0);
  assert.equal(cards(C.onNotice(b, sample('self.notice.quote'), 310)).length, 0);

  const [m] = cards(C.onPending(C.onNotice(C.emptyBox(), sample('self.notice.confirm_time'), 1), { pending_id: 'pd_461f9bdc35b413ccde88b69f', peer: LI, reason: 'time', text: 'Thursday at 3pm works.' }, 2));
  assert.deepEqual([m.kind, m.title, m.need], ['meet', 'Xiao Bei wants to book Thursday at 3 pm to talk about the booking mini program', 'Needs input · confirm time']);
});

test('out of uses but wants another: one card asking whether to build; it stays while I keep chatting with them and is dismissed only when tapped', () => {
  const notice = sample('self.notice.build_more');
  const held = sample('self.clone.pending.build');
  const want = ['buildMore', 'Wang Yi wants your clone to make one more', 'Needs input · make one more', 'Mini game: a dodge-the-rocks game. Everyone gets 3 tries in total, and Lin Xiao’s are used up.'];
  const row = (b: C.Box) => cards(b).map((x) => [x.kind, x.title, x.need, x.gray]);
  // Whichever of the reminder card and the line arrives first, there is one card with the same text
  let b = C.onNotice(C.emptyBox(), notice, 100);
  assert.deepEqual(row(b), [want]);
  b = C.onPending(b, held, 101);
  assert.deepEqual(row(b), [want]);
  // I said something else personally and they said something new: still waiting on me (the computer does not void it either)
  b = C.onHeard(C.onMine(b, WEB, 200), WEB, 210);
  assert.deepEqual(row(b), [want]);
  const chat = C.chatOf(b, WEB, NOW);
  assert.deepEqual([chat.pending?.reason, chat.why?.line], ['build', notice.line]);
  // Ones arriving after I spoke are shown too
  assert.equal(cards(C.onPending(C.onMine(C.emptyBox(), WEB, 200), held, 101)).length, 1);
  assert.equal(cards(C.onNotice(C.onMine(C.emptyBox(), WEB, 200), notice, 100)).length, 1);
  // Other lines waiting for approval still go out of date
  const quote = C.onPending(C.emptyBox(), { pending_id: 'pd_q', web_thread_id: WEB.slice(4), text: 'x', reason: 'quote' }, 100);
  assert.equal(cards(C.onMine(quote, WEB, 200)).length, 0);
  // Tapped "Let it build" but not yet handed to the computer: flagged, with a "Not now" button there and no "Edit"
  const job: C.Job = { id: 'j1', what: 'approve', at: 1, peer: WEB, pending: b.pendings[held.pending_id] };
  assert.equal(C.chatOf({ ...b, jobs: { j1: job } }, WEB, NOW).sending[0].build, true);
  assert.equal(C.chatOf({ ...b, jobs: { j1: { ...job, pending: quote.pendings.pd_q } } }, WEB, NOW).sending[0].build, undefined);
  // Tapped, or tapped elsewhere: card and reminder are dismissed together
  assert.equal(cards(C.onPending(b, { pending_id: held.pending_id, done: 'sent' }, 300)).length, 0);
});

test('the "build another" buttons are written in all six languages: let it build, not now', () => {
  const zh = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'i18n', 'locales', 'zh-CN.json'), 'utf8')).clone;
  const en0 = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'i18n', 'locales', 'en.json'), 'utf8')).clone;
  assert.deepEqual([en0.dontBuild, en0.goBuild], sample('self.notice.build_more').buttons);
  for (const l of ['en', 'ja', 'ko', 'fr', 'es']) {
    const x = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'i18n', 'locales', `${l}.json`), 'utf8')).clone;
    for (const k of ['goBuild', 'dontBuild', 'buildAsk']) assert.ok(x[k] && x[k] !== zh[k], `${l} ${k}`);
    assert.notEqual(x.goBuild, x.goSend, l);
    assert.notEqual(x.dontBuild, x.dontSend, l);
  }
});

test('quote given, file received, chat limit reached: not on home; reminders belonging to a task are not handled here; an unknown kind is shown as the computer wrote it', () => {
  for (const n of ['self.notice.quote_sent', 'self.notice.file_received', 'self.notice.clone_capped', 'self.notice.clone_quiz', 'self.notice.clone_pages_full', 'self.notice.sheet_sent', 'self.notice.ask_done', 'self.notice.due_soon']) assert.equal(cards(C.onNotice(C.emptyBox(), sample(n), 1)).length, 0, n);
  assert.ok(C.chatOf(C.onNotice(C.emptyBox(), sample('self.notice.clone_capped'), 1), LI, NOW).capped);
  const [x] = cards(C.onNotice(C.emptyBox(), { notice_id: 'nt_1', kind: 'something_new', peer: LI, title: 'A new kind', line: 'Explanation' }, 1));
  assert.deepEqual([x.kind, x.title, x.go], ['other', 'A new kind', 'Open']);
});

test('master switch off, the web line held by the server: a card appears; once the approve / don\'t-send copy arrives it is dismissed', () => {
  const p = sample('web.reply.copy.pending');
  let b = C.onWebReply(C.emptyBox(), { peer: WEB, reply_id: p.pending.reply_id, state: 'pending', p, at: 1 });
  assert.equal(C.chatOf(b, WEB, NOW).pending?.server, true);
  b = C.onWebReply(b, { peer: WEB, reply_id: p.pending.reply_id, state: 'approved', p: {}, at: 2 });
  assert.equal(C.chatOf(b, WEB, NOW).pending, null);
});

test('the clone kinds are in the same list as other people\'s matters, by time', () => {
  const b = C.onNotice(C.emptyBox(), sample('self.notice.clone_question'), 50);
  const req = { request_id: 'r1', from_account: 'a_9', from_email: 'w@example.com', via: 'public_link', note: 'Asking about a mini app', created_ms: 90 };
  const list = homeAsks({ asks: [], drafts: [], requests: [req], clone: cards(b), nameOf, now: 100, tr });
  assert.deepEqual(list.map((x) => x.kind), ['contact', 'visitorAsk']);
  // A new person needs my approval, carrying their line of intent
  assert.equal(list[0].head, 'Asking about a mini app');
});

// ---------------------------------------------------------------- cards
const msg = (id: string, x: Partial<ChatMsg>): ChatMsg => ({ msg_id: id, peer: LI, dir: 'in', type: 'chat.say', state: 'in', created_ms: 1, server_ms: 1, sent_at: null, from_device: null, by: 'clone', retracted: false, revealed: false, masked: false, unknown: false, ...x });

test('handing over the organized card: text exactly as on the card, no other fields at all (same as the protocol sample)', () => {
  const card = K.shownCard(K.readCard(sample('chat.say.clone.ask_card').card)) as K.AskCard;
  const b = K.briefFromCard(card);
  const { type: _t, schema: _s, created_at: _c, ask_id: _a, by, role: _r, seen_event_id: _e, ...want } = sample('ask.brief.from_card');
  assert.equal(by, 'human');
  assert.deepEqual(b, want);
});

test('after a card is edited the old one cannot be tapped; a handed-over one says "Handed to ..."; options collapse once I have spoken', () => {
  const card = sample('chat.say.clone.ask_card').card;
  const list = [msg('1', { card }), msg('2', { card: { ...card, title: 'Edited' } })];
  assert.equal(K.cardState(list[0], list, new Set()), 'old');
  assert.equal(K.cardState(list[1], list, new Set()), 'live');
  assert.equal(K.cardState(list[1], list, new Set([card.card_id])), 'handed');
  const intro = sample('chat.say.intro_back').card;
  const both = [msg('3', { card: intro }), msg('4', { dir: 'out', by: 'human', card: intro })];
  assert.equal(K.cardState(both[0], both, new Set()), 'handed');
  const ask = msg('5', { card: { kind: 'clarify', question: 'When do you need it?', options: [{ label: 'This month' }] } });
  assert.equal(K.cardState(ask, [ask], new Set()), 'live');
  assert.equal(K.cardState(ask, [ask, msg('6', { dir: 'out', by: 'human', text: 'This month' })], new Set()), 'old');
  assert.equal(K.cardState({ ...ask, dir: 'out' }, [ask], new Set()), 'shown', 'sent by my clone, so there is no button on my side');
});

test('what the card already says is not shown again; the self-introduction line is shown as usual; an unrecognized card falls back to the text line', () => {
  const s = sample('chat.say.clone.ask_card');
  const card = K.shownCard(s.card);
  assert.equal(K.besideCard(s.text, card), undefined);
  assert.equal(K.besideCard(`Hi, I am Ning’s clone, an AI.\n${s.text}`, card), 'Hi, I am Ning’s clone, an AI.');
  const q = K.shownCard({ kind: 'clarify', question: 'When do you need it?', options: [] });
  assert.equal(K.besideCard('When do you need it?', q), undefined);
  assert.equal(K.besideCard('Sure. When do you need it?', q), 'Sure. When do you need it?');
  assert.equal(K.shownCard({ kind: 'building' }), null);
  assert.equal(K.besideCard('Working on it', null), 'Working on it');
});

/** Format settled for building on the spot (protocol-people section 9 "cards", samples http/web.messages.build_done.response.json and web.reply.build_run.json) */
const RUN = { kind: 'build_run', build_id: 'build-7f3a91c2', title: 'Lin Xiao fruit catch', page_kind: 'game', steps: [{ label: 'Plan the gameplay', state: 'done', note: 'Fruit falls down' }, { label: 'Write the scoring', state: 'doing' }, { label: 'Play it myself first', state: 'todo' }] };
const DONE = { kind: 'build_done', build_id: 'build-7f3a91c2', page_id: 'pg_0eb236e50de35c59c03b6362', page_kind: 'game', title: 'Lin Xiao fruit catch', url: 'https://made.example/p/4f2a', expires_ms: 5_000, builds_left: 2, page_state: 'live' };
const shot = (id: string) => ({ blob_id: id, file_key: '', sha256: '', mime: 'image/jpeg', size: 1, name: 'screenshot.jpg', web: true as const });

test('build cards: in progress, failed, finished and openable, taken down; only https addresses are accepted', () => {
  const run = K.shownCard(RUN) as K.RunCard;
  assert.deepEqual([run.kind, run.failed, run.steps.map((x) => x.state)], ['build_run', false, ['done', 'doing', 'todo']]);
  assert.equal((K.shownCard({ ...RUN, state: 'failed', steps: undefined }) as K.RunCard).failed, true);
  const done = K.shownCard(DONE) as K.DoneCard;
  assert.deepEqual([done.url, done.left, K.pageClosed(done, 4_999), K.pageClosed(done, 5_000)], ['https://made.example/p/4f2a', 2, false, true]);
  for (const page_state of ['expired', 'deleted', 'taken_down']) assert.equal(K.pageClosed(K.shownCard({ ...DONE, page_state }) as K.DoneCard, 0), true, page_state);
  assert.equal((K.shownCard({ ...DONE, url: 'javascript:alert(1)' }) as K.DoneCard).url, '');
  assert.equal(K.besideCard('Done, I played it through myself first.', done), 'Done, I played it through myself first.');
});

test('only the last card of the same thing is kept: once finished the earlier "in progress" ones are not shown; for one rebuilt after edits the earlier one keeps only its line; one without a picture uses the earlier picture', () => {
  const list = [msg('a', { card: RUN, files: [shot('half')] }), msg('b', { card: { ...RUN, steps: [] } }), msg('x', { text: 'Something else' })];
  const v = K.madeView(list);
  assert.deepEqual(v.list.map((m) => m.msg_id), ['b', 'x']);
  assert.equal(v.shots.get('b')?.blob_id, 'half');
  const w = K.madeView([...list, msg('c', { text: 'Done', card: DONE, files: [shot('one')] }), msg('d', { text: 'Updated', card: DONE, files: [shot('two')] })]);
  assert.deepEqual(w.list.map((m) => m.msg_id), ['x', 'c', 'd']);
  assert.deepEqual([w.old.has('c'), w.old.has('d'), w.shots.get('d')?.blob_id], [true, false, 'two']);
  const plain = [msg('x', { text: 'Something else' })];
  assert.equal(K.madeView(plain).list, plain);
  // The first card and the line are the same item: the card is replaced, the line stays, just without the card (found in a cross-run: the line vanished as soon as the build started)
  const said = K.madeView([msg('a', { text: 'OK, making a fruit-catching game for Lin Xiao.', card: RUN }), msg('b', { card: { ...RUN, steps: [] } })]);
  assert.deepEqual([said.list.map((m) => m.msg_id), said.old.has('a'), said.old.has('b')], [['a', 'b'], true, false]);
});

test('"in progress" with no news for over 10 minutes is closed as not built; ones with newer activity, finished, or already failed are left alone', () => {
  const at = (id: string, card: object, min: number) => msg(id, { card: card as never, server_ms: 1_000_000 + min * 60_000 });
  const now = (min: number) => 1_000_000 + min * 60_000;
  const list = [at('a', RUN, 0), at('b', RUN, 5)];
  assert.deepEqual([...K.madeView(list, now(15)).stale], [], 'counted from the last card');
  assert.deepEqual([...K.madeView(list, now(15) + 1).stale], ['b']);
  assert.deepEqual([...K.madeView([...list, at('c', { ...RUN, steps: [] }, 14)], now(20)).stale], [], 'there is activity again');
  assert.equal(K.madeView([...list, at('d', DONE, 6)], now(60)).stale.size, 0);
  assert.equal(K.madeView([at('e', { ...RUN, state: 'failed' }, 0)], now(60)).stale.size, 0);
});

test('quiz question, score and end-of-chat cards can be drawn; text that merely reads them out is not shown again; answered ones and ones followed by the next question cannot be tapped', () => {
  const q = sample('chat.say.clone.quiz');
  const quiz = K.shownCard(q.card) as K.QuizCard;
  assert.deepEqual([quiz.kind, quiz.question, quiz.options.length], ['quiz', 'Of the three statements below, which one is false?', 3]);
  assert.equal(K.besideCard(q.text, quiz), 'Correct. Once waited two hours for a friend.', 'keep only the line saying whether the previous answer was right');
  assert.equal(K.besideCard('Of the three statements below, which one is false? (A; B)', { ...quiz, note: '' }), undefined);
  const a = sample('chat.say.clone.quiz.score');
  const score = K.shownCard(a.card) as K.ScoreCard;
  assert.deepEqual([score.kind, score.score, score.total], ['score', 2, '3']);
  assert.equal(K.besideCard(a.text, score), a.text);
  const r = sample('chat.say.clone.recap');
  const recap = K.shownCard(r.card) as K.RecapCard;
  assert.deepEqual([recap.items.length, recap.url], [3, 'https://openpeas.com/u/ning.dev']);
  assert.equal(K.besideCard(r.text, recap), undefined);
  assert.equal((K.shownCard({ ...r.card, url: 'javascript:1' }) as K.RecapCard).url, undefined);
  assert.equal(K.shownCard({ kind: 'recap', items: [] }), null);
  assert.equal(K.shownCard({ kind: 'quiz', question: 'Only one', options: [{ label: 'A' }] }), null);
  const one = msg('1', { card: q.card });
  assert.equal(K.cardState(one, [one], new Set()), 'live');
  assert.equal(K.cardState(one, [one, msg('2', { dir: 'out', by: 'human', text: 'Plays the violin' })], new Set()), 'old');
  assert.equal(K.cardState(one, [one, msg('2', { card: q.card })], new Set()), 'old');
});

test('how many characters per line when saved as an image: Chinese breaks by character, English not mid-word', () => {
  assert.deepEqual(K.wrapLines('我和宁的分身聊了什么', 4), ['我和宁的', '分身聊了', '什么']); // zh-ok: CJK breaks by character
  assert.deepEqual(K.wrapLines('What I talked about', 5), ['What I', 'talked', 'about']);
  assert.deepEqual(K.wrapLines('abcdefghijkl', 3), ['abcdef', 'ghijkl']);
  assert.deepEqual(K.wrapLines('  ', 3), []);
});

test('a quote past its date is greyed out', () => {
  const q = K.shownCard(sample('self.clone.pending.quote').card) as K.QuoteCard;
  assert.equal(K.quoteOver(q, Date.parse('2026-12-12T00:00:00Z')), false);
  assert.equal(K.quoteOver(q, Date.parse('2026-12-18T00:00:00Z')), true);
});

// ---------------------------------------------------------------- fixes after review
test('one item of "Add a few lines" answered elsewhere is removed, the card is dismissed when empty; a late card no longer carries it', () => {
  const [A, B] = sample('self.notice.clone_questions').questions.map((q: { question_id: string }) => q.question_id);
  const done = (q: string) => ({ notice_id: `nt_${q}`, kind: 'clone_questions', question_id: q, title: 'x', line: '', buttons: [], done: true });
  let b = C.onNotice(C.emptyBox(), sample('self.notice.clone_questions'), 100);
  b = C.onNotice(b, done(A), 200);
  assert.deepEqual(cards(b)[0].list, ['A case study is missing']);
  const all = C.onNotice(b, done(B), 201);
  assert.equal(cards(all).length, 0);
  assert.equal(cards(C.onNotice(all, { ...sample('self.notice.clone_questions'), notice_id: 'nt_late' }, 150)).length, 0);
});

test('visitor says something new: everything held waiting for my approval before it is dismissed; late older ones are not shown, newer ones are', () => {
  const held = (id: string, at: number) => ({ peer: WEB, reply_id: id, state: 'pending' as const, p: { text: id }, at });
  let b = C.onWebReply(C.onWebReply(C.emptyBox(), held('r1', 10)), held('r2', 20));
  b = C.onHeard(b, WEB, 30);
  assert.equal(Object.keys(b.pendings).length, 0);
  assert.equal(C.chatOf(C.onWebReply(b, held('r3', 25)), WEB, NOW).pending, null);
  assert.equal(C.chatOf(C.onWebReply(b, held('r4', 31)), WEB, NOW).pending?.id, 'r4');
  // The app-contact half is handled by the computer, untouched here
  const app = C.onPending(C.emptyBox(), { pending_id: 'p', peer: LI, text: 'x', reason: 'policy' }, 10);
  assert.equal(C.onHeard(app, LI, 30), app);
});

test('online state is accepted only from the clone\'s home and only if newer than what we have', () => {
  const st = (at: string, online: boolean, home = 'd_1') => ({ type: 'clone.state', awakened: true, online, home_device_id: home, created_at: at });
  const was = info({ at: Date.parse('2026-12-12T10:00:00Z') });
  assert.equal(C.readState(st('2026-12-12T09:59:00Z', false), was, 'd_1'), was, 'one held up on the way for a long time does not overwrite');
  assert.equal(C.readState(st('2026-12-12T10:01:00Z', false, 'd_2'), was, 'd_2'), was, 'another computer claiming to be home does not count');
  assert.equal(C.readState(st('2026-12-12T10:01:00Z', false), was, 'd_2'), was, 'speaking on behalf of someone else does not count');
  assert.equal(C.readState(st('2026-12-12T10:01:00Z', false), was, 'd_1')!.online, false);
});

test('which question is answered is decided the moment typing starts, a new one arriving midway does not change it; clearing the box decides afresh', () => {
  const q = (id: string) => ({ to: 'answer', notice: { id } }) as unknown as C.Aim;
  const me: C.Aim = { to: 'self' };
  let aim = C.aimNext(null, 'ok', me);
  assert.equal(aim, me);
  assert.equal(C.aimNext(aim, 'okay', q('n1')), me, 'halfway through speaking myself the line they asked arrives: still said by me');
  aim = C.aimNext(null, 'weekend', q('n1'));
  assert.deepEqual(C.aimNext(aim, 'weekend no', q('n2')), q('n1'));
  assert.equal(C.aimNext(aim, '', q('n2')), null);
});

test('a visitor without the app is marked web-only in contacts and not listed in "hand to someone else"; once they install the app that is removed', async () => {
  const ts = C.readThreads(sample('http/web.threads.list.response'))!;
  const visitor = ts[0].visitor_account;
  const all = C.mergeThreads([c({ account_id: visitor, reach: 'needs_update' }), c()], ts, '');
  const pickable = (x: ContactView[]) => x.filter((y) => !y.webOnly && y.reach !== 'unreachable').map((y) => y.account_id);
  assert.deepEqual(pickable(all), [LI]);
  const on = C.mergeThreads(all.map((x) => (x.account_id === visitor ? { ...x, reach: 'ok' as const } : x)), ts, '');
  assert.deepEqual(pickable(on), [visitor, LI]);
});

test('"Chat limit reached today" is gone after that day', () => {
  const at = new Date(2026, 11, 12, 20).getTime();
  const b = C.onNotice(C.emptyBox(), sample('self.notice.clone_capped'), at);
  assert.ok(C.chatOf(b, LI, at + 3_600_000).capped);
  assert.equal(C.chatOf(b, LI, at + 5 * 3_600_000).capped, null);
});

test('"file received" and "quote given" record which mailbox item and which conversation', () => {
  const b = C.onNotice(C.onNotice(C.emptyBox(), sample('self.notice.file_received'), 1, 41), sample('self.notice.quote_sent'), 2, 42);
  assert.deepEqual(b.pushes, { 41: LI, 42: WEB });
  assert.equal(cards(b).length, 0);
});

test('visitor closed their account: the row stays even though they are off the list, says so clearly, has no three tiers; only deleting removes it', () => {
  const ts = C.readThreads(sample('http/web.threads.list.response'))!;
  const gone = C.mergeThreads([], ts, '').map((x) => ({ ...x, web: { ...x.web!, gone: true as const } }));
  const kept = C.mergeThreads(gone, [], '');
  assert.equal(kept.length, 1);
  assert.deepEqual(lastLineText(kept[0], tr), { text: 'Account deleted', tone: 'gone' });
  // If they only deleted this conversation, say exactly that
  assert.deepEqual(lastLineText({ ...kept[0], web: { visitor: 'a_v', gone: 'chat' } }, tr), { text: 'They deleted this chat', tone: 'gone' });
  assert.equal(C.tierLine(kept[0], 'online'), null);
  assert.equal(applyLocal({ ...emptyPeople('a_me'), contacts: kept }, { op: 'web_remove', peer: WEB, at: 1 }, 1).contacts.length, 0);
});

// zh-ok in this test: it checks the zh-CN translation itself
test('the Chinese text of the clone area has no "your AI" or "my AI"', () => {
  const zh = readFileSync(join(import.meta.dirname, '../i18n/locales/zh-CN.json'), 'utf8');
  assert.doesNotMatch(JSON.stringify(JSON.parse(zh).clone), /[你我]的 ?AI/); // zh-ok
  assert.equal(trZh('me.clone'), '我的分身'); // zh-ok
  assert.equal(trZh('clone.tierOff', { name: '李琴' }), '你的分身离线，李琴找你就是找你本人。到「我的」里让分身在线，这里才能选。'); // zh-ok
});

test('"working out how to reply": thinking, after ten minutes without reply it becomes "saw it and will reply", it switches at once after "Don\'t send"; gone once something arrives from their side or I speak again', () => {
  const MIN = 60_000;
  const at = (b: C.Box, now: number) => C.chatOf(b, LI, now).thinking;
  let b = C.onThinking(C.emptyBox(), LI, sample('chat.thinking').state, 100);
  assert.equal(at(b, 100 + 9 * MIN), 'now');
  assert.equal(at(b, 100 + 10 * MIN), 'owner');
  assert.equal(C.chatOf(b, WEB, 200).thinking, null, 'none for the other conversation');
  assert.equal(at(C.onThinking(b, LI, 'owner', 200), 300), 'owner');
  // A late older one does not overwrite a newer one; unknown values are ignored
  b = C.onThinking(b, LI, 'owner', 200);
  assert.equal(at(C.onThinking(b, LI, 'now', 150), 300), 'owner');
  assert.equal(C.onThinking(b, LI, 'typing', 400), b);
  // Lines earlier than it do not clear it, later ones do
  assert.equal(at(C.onSaid(b, LI, 199), 300), 'owner');
  assert.equal(at(C.onSaid(b, LI, 201), 300), null);
  assert.equal(at(C.forgetIn(b, LI), 300), null);
});

test('a sheet made by the rules: recognized, all three parts read out; with no rows it is not drawn', () => {
  const card = sample('chat.say.clone.sheet').card;
  const c = K.shownCard(card) as K.SheetCard;
  assert.deepEqual([c.kind, c.title, c.rows.length, c.rows[1], c.note], ['sheet', 'Sign-up', 3, { label: 'People', text: '3 people' }, 'Subject to Ning’s own confirmation']);
  assert.deepEqual(K.shownCard(sample('http/web.reply.sheet').actions), c, 'the web path is the same kind');
  assert.equal(K.shownCard({ ...card, rows: [] }), null);
});

test('finished card: which page and whether it is the intro page about myself', () => {
  const card = sample('chat.say.clone.build_done').card;
  const done = (x: object) => K.shownCard({ ...card, ...x }) as K.DoneCard;
  assert.deepEqual([done({}).page_id, done({}).intro], [card.page_id, false]);
  assert.equal(done({ page_kind: 'intro' }).intro, true);
});

test('three-line intent drawn as the computer split it: an English line is recognized too; for old computers that did not split, line is split as before', () => {
  const n = sample('self.notice.visitor_intent');
  const en = { ...n, line: 'Who: Lin · About: a booking app · Hoping you’ll: send a quote', intro: { who: 'Lin', about: 'a booking app', want: 'send a quote' } };
  assert.equal(cards(C.onNotice(C.emptyBox(), en, 1))[0].title, 'a booking app');
  const { intro: _, ...old } = n;
  assert.equal(cards(C.onNotice(C.emptyBox(), old, 1))[0].title, 'Looking for you to build a mini program');
});

test('the clone entries in the activity log: show the computer\'s own line instead of "other action"; matching tells which conversation', () => {
  const line = logLine({ at: '2026-12-12T00:00:00Z', kind: 'clone', device: 'pc', text: 'Declined Wang Yi: agreeing to lend money for you' }, tr);
  assert.equal(line, 'Declined Wang Yi: agreeing to lend money for you');
  // Same algorithm as the computer's clone::who_is (crates/core/tests/clone_lang has the same number)
  assert.equal(C.whoIs(WEB), WHO_WEB);
  assert.equal(C.peerOfWho(C.whoIs(WEB), [LI, WEB]), WEB);
  assert.equal(C.peerOfWho(C.whoIs(WEB), [LI]), null, 'one already deleted');
  assert.equal(C.peerOfWho(undefined, [LI]), null);
});

test('reporting a line: that line is always included; if ticked, the latest few are included too, without repeats', () => {
  const m = (id: string) => ({ msg_id: id, text: id, sent_at: 'x' });
  assert.deepEqual(withRecent(m('b'), [m('a'), m('b'), m('c')]).map((x) => x.msg_id), ['a', 'b', 'c']);
  assert.deepEqual(withRecent(m('old'), [m('a')]).map((x) => x.msg_id), ['a', 'old']);
});

test('a line waiting for my approval that looks like a commitment or quote: the reminder follows the line; if absent there is none', () => {
  const b = C.onPending(C.emptyBox(), sample('self.clone.pending.heed'), 100);
  assert.equal(Object.values(b.pendings)[0].heed, 'This one sounds like a promise or a price. Take a look.');
  assert.equal('heed' in Object.values(C.onPending(C.emptyBox(), sample('self.clone.pending'), 100).pendings)[0], false);
});

test('report (clone_report): not on home, no sound, recorded as one line in the conversation where the chat ended; once "Let the clone handle it" is done on another device, that card is dismissed', () => {
  const report = { type: 'self.notice', notice_id: 'nt_r', kind: 'clone_report', peer: LI, title: 'Li Si', line: 'Kept Li Si company for 10 minutes and made a game', buttons: [], focus_msg_id: 'm_done', minutes: 10, made: ['Night sky fly dodge'], at_ms: 90 };
  let b = C.onNotice(C.emptyBox(), report, 100, 412);
  assert.equal(cards(b).length, 0);
  assert.deepEqual(C.chatOf(b, LI, 100).reports, [{ peer: LI, at: 90, minutes: 10, made: 'Night sky fly dodge', focus: 'm_done' }]);
  assert.equal(b.pushFocus?.['412'], 'm_done');
  const msg = { msg_id: 'm1', peer: LI, dir: 'in', type: 'chat.say', text: 'Make a game', created_ms: 80, server_ms: 80 } as unknown as ChatMsg;
  const lines = withReportLines(LI, [msg], C.chatOf(b, LI, 100).reports, false, tr);
  assert.deepEqual(lines.map((m) => m.text), ['Make a game', tr('clone.reportMade', { n: 10, title: 'Night sky fly dodge' })]);
  // Sent by an old computer (no minutes) or stored in an old ledger: not on home and not kept in the conversation
  b = C.onNotice(b, { ...report, notice_id: 'nt_old', minutes: undefined }, 101);
  assert.equal(C.chatOf(b, LI, 101).reports.length, 1);
  assert.equal(cloneCards({ ...b, notices: { nt_x: { id: 'nt_x', kind: 'clone_report', peer: LI, title: '6121800', line: 'Kept 6121800 company for you, 688 min', at: 1 } } }, { nameOf: () => 'Li Si', tr }).length, 0);
  // The computer says that forwarded matter was already handled with "Let the clone handle it" on another device
  b = C.onNotice(b, { type: 'self.notice', notice_id: 'nt_pass', kind: 'intro', peer: LI, title: 'Li Si', line: 'Wants to meet next week', buttons: [] }, 110);
  assert.equal(cards(b).length, 1);
  b = C.onNotice(b, { type: 'self.notice', notice_id: 'nt_pass', kind: 'clone_go', peer: LI, title: '', line: '', buttons: [], done: true }, 120);
  assert.equal(cards(b).length, 0);
});

test('intros and unanswered questions count on that contact: only ones after the chat was last seen; follow-ups and drafts do not count', () => {
  const b = C.emptyBox();
  b.notices = {
    n1: { id: 'n1', kind: 'visitor_intent', peer: LI, title: 'Looking for you', line: 'Who: Li; About: outsourcing; Wants: a quote', at: 100 },
    n2: { id: 'n2', kind: 'clone_question', peer: LI, title: 'Asked', line: 'Do you charge?', at: 300, question_id: 'q1' },
    n3: { id: 'n3', kind: 'clone_fill', peer: null, title: 'Follow-ups', line: '', at: 300, questions: [{ question_id: 'q2', text: '1. Where did you work before' }] },
  };
  assert.deepEqual(contactNotices(b, () => 0), { [LI]: 2 });
  assert.deepEqual(contactNotices(b, () => 200), { [LI]: 1 });
  assert.deepEqual(contactNotices(b, () => 400), {});
});
