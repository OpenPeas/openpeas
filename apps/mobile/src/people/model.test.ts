// Pure logic for the contacts page, adding a contact, and the profile page. Uses the real English language file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { trEn as tr } from './testTr.test-helper.ts';
import { checkAddEmail, contactsBadge, deleteSheet, inChatList, lastLineText, listTime, matches, mutedFromNotify, notifyFromMuted, requestFace, requestName, sortContacts, sortRequests, type ContactView } from './model.ts';

const c = (id: string, extra: Partial<ContactView> = {}): ContactView => ({ account_id: id, email: `${id}@example.com`, notify: 'all', reach: 'ok', since_ms: 1000, ...extra });

test('sorted by latest activity, the most recent on top; those with no activity by the time they became a contact', () => {
  const list = sortContacts([c('a', { lastAt: 10 }), c('b', { lastAt: 30 }), c('c', { since_ms: 20 })]);
  assert.deepEqual(list.map((x) => x.account_id), ['b', 'c', 'a']);
});

test('pinned ones come above the rest, and among themselves are still sorted by latest activity', () => {
  const list = sortContacts([c('a', { lastAt: 10, pinned: 5 }), c('b', { lastAt: 30 }), c('c', { lastAt: 20, pinned: 1 })]);
  assert.deepEqual(list.map((x) => x.account_id), ['c', 'a', 'b']);
});

test('a chat deleted by swiping left stays off the list until a newer message, an unread one, or something waiting for my decision', () => {
  assert.equal(inChatList(c('a', { lastAt: 50 })), true);
  assert.equal(inChatList(c('a', { lastAt: 50, chatHidden: 60 })), false);
  assert.equal(inChatList(c('a', { chatHidden: 60 })), false);
  assert.equal(inChatList(c('a', { lastAt: 70, chatHidden: 60 })), true);
  assert.equal(inChatList(c('a', { lastAt: 50, chatHidden: 60, unread: 1 })), true);
  assert.equal(inChatList(c('a', { lastAt: 50, chatHidden: 60, decide: 1 })), true);
});

test('number on the bottom bar "Contacts": unread messages plus add requests to me; those awaiting my decision count in home and are not counted again here; people with notifications off still count', () => {
  assert.equal(contactsBadge([c('a', { unread: 2, notify: 'decisions' }), c('b', { decide: 1 }), c('c')]), 2);
  assert.equal(contactsBadge([]), 0);
  assert.equal(contactsBadge([], [{}, {}]), 2, 'with no contacts at all, someone adding me still shows a number');
  assert.equal(contactsBadge([c('a', { unread: 3 })], [{}]), 4);
  assert.equal(contactsBadge([c('a', { unread: -3 })]), 0);
});

test('second line: orange for a decision awaiting me, a prefix for what the clone said, text for images and files, one line for someone not reachable', () => {
  assert.deepEqual(lastLineText(c('a', { last: { kind: 'decide', action: 'Please review', ask: 'Fix login page' } }), tr), { text: 'Please review · Fix login page', tone: 'decide' });
  assert.equal(lastLineText(c('a', { last: { kind: 'text', text: 'Ok\ntomorrow', byClone: true } }), tr).text, `${tr('contacts.byClone')}Ok tomorrow`);
  assert.equal(lastLineText(c('a', { last: { kind: 'image' } }), tr).text, tr('contacts.lastImage'));
  assert.equal(lastLineText(c('a', { last: { kind: 'file', name: 'quote.pdf' } }), tr).text, tr('contacts.lastFile', { name: 'quote.pdf' }));
  assert.deepEqual(lastLineText(c('a', { reach: 'unreachable' }), tr), { text: tr('contacts.cantReach'), tone: 'gone' });
  assert.equal(lastLineText(c('a'), tr).text, '');
});

test('top right time: clock time for today, yesterday, weekday within a week, date for earlier', () => {
  const now = new Date(2026, 11, 10, 15, 0).getTime();
  assert.equal(listTime(new Date(2026, 11, 10, 9, 5).getTime(), now, tr), '09:05');
  assert.equal(listTime(new Date(2026, 11, 9, 23, 0).getTime(), now, tr), tr('tasks.yesterday'));
  assert.equal(listTime(new Date(2026, 11, 6, 10, 0).getTime(), now, tr), tr("pane.weekdays").split(",")[0]);
  assert.equal(listTime(new Date(2026, 10, 1, 10, 0).getTime(), now, tr), tr('tasks.date', { m: 11, d: 1 }));
  assert.equal(listTime(undefined, now, tr), '');
});

test('search: nickname, name and email can all be found, case-insensitive', () => {
  const x = c('a', { name: 'Ming', remark: 'Old Li', email: 'li@Example.com' });
  assert.ok(matches(x, 'Old Li'));
  assert.ok(matches(x, 'ming'));
  assert.ok(matches(x, 'EXAMPLE'));
  assert.ok(!matches(x, 'Wang'));
  assert.ok(matches(x, '  '));
});

test('whom the request card names: the public profile name if there is one, otherwise the part of the email before @; new ones on top', () => {
  assert.equal(requestName({ from_email: 'li.ming@example.com' }), 'li.ming');
  assert.equal(requestName({ from_email: 'w@example.com', public_profile: { display_name: 'Wang Yi' } }), 'Wang Yi');
  const rs = sortRequests([{ request_id: '1', from_account: 'a', from_email: null, via: 'email', created_ms: 1 }, { request_id: '2', from_account: 'b', from_email: null, via: 'email', created_ms: 2 }]);
  assert.deepEqual(rs.map((r) => r.request_id), ['2', '1']);
});

test('name and avatar on a request card: what they carry themselves is used first; old versions that did not carry it stay as before; too-long names are cut and too-large avatars dropped; both cards draw the real avatar', () => {
  const card = { name: 'Li Qin', avatar_jpeg_b64: '/9j/AA==' };
  assert.equal(requestName({ from_email: 'li@example.com', card, public_profile: { display_name: 'Public name' } }), 'Li Qin');
  assert.deepEqual(requestFace({ card }), { name: 'Li Qin', photo: '/9j/AA==' });
  assert.equal(requestFace({}), null);
  assert.deepEqual(requestFace({ card: { name: 'x'.repeat(50), avatar_jpeg_b64: 'A'.repeat(20_000) } }), { name: 'x'.repeat(20) });
  assert.equal(requestFace({ card: { name: 7 } as never }), null);
  const src = (f: string) => readFileSync(new URL(`../screens/${f}`, import.meta.url), 'utf8');
  assert.match(src('contacts/NewFriendsScreen.tsx'), /photo=\{requestFace\(r\)\?\.photo\}/);
  assert.match(src('home/useHomeAsks.ts'), /photo: requestFace\(q\)\?\.photo/);
});

test('what the phone can block before adding: bad format, myself, already a contact, blocked before; everything else passes through', () => {
  const contacts = [c('li', { email: 'Li@Example.com' })];
  assert.deepEqual(checkAddEmail('li@', { email: 'me@x.com' }, contacts, []), { ok: false, why: 'bad' });
  assert.deepEqual(checkAddEmail('ME@x.com ', { email: 'me@x.com' }, contacts, []), { ok: false, why: 'self' });
  const already = checkAddEmail('li@example.com', { email: 'me@x.com' }, contacts, []);
  assert.equal(already.ok, false);
  assert.equal(!already.ok && already.why, 'already');
  assert.deepEqual(checkAddEmail('bad@x.com', { email: 'me@x.com' }, contacts, ['BAD@x.com']), { ok: false, why: 'blocked' });
  assert.deepEqual(checkAddEmail(' New@X.com', { email: 'me@x.com' }, contacts, []), { ok: true, email: 'new@x.com' });
});

test('prompt before deleting: ask directly if nothing is open; list unfinished tasks (at most 3), with buttons saying settle first or cancel first', () => {
  const none = deleteSheet('Li Ming', [], tr);
  assert.equal(none.first, undefined);
  assert.equal(none.title, tr('contactProfile.deleteTitle', { name: 'Li Ming' }));
  const mineOnly = deleteSheet('Li Ming', [{ title: 'Fix login page', mine: true }], tr);
  assert.equal(mineOnly.first, tr('contactProfile.cancelThen'));
  assert.ok(mineOnly.body.includes('Fix login page'));
  const many = deleteSheet('Li Ming', [1, 2, 3, 4].map((i) => ({ title: `Task${i}`, mine: true })), tr);
  assert.equal(many.first, tr('contactProfile.cancelNThen', { n: 4 }));
  assert.ok(many.body.includes(tr('contactProfile.andMore', { n: 4 })));
  assert.ok(!many.body.includes('Task4'));
  const theirs = deleteSheet('Li Ming', [{ title: 'Quote', mine: false }, { title: 'Fix login page', mine: true }], tr);
  assert.equal(theirs.first, tr('contactProfile.settleThen', { n: 2 }));
  assert.equal(theirs.title, tr('contactProfile.openLeft', { n: 2 }));
});

test('mute messages <-> the server’s tier: on means decisions (those awaiting my decision are still pushed as usual)', () => {
  assert.equal(notifyFromMuted(true), 'decisions');
  assert.equal(notifyFromMuted(false), 'all');
  assert.equal(mutedFromNotify('decisions'), true);
  assert.equal(mutedFromNotify('muted'), true);
  assert.equal(mutedFromNotify('all'), false);
});


test('returns 4 and 1: a covered last message says the message is covered, and a retracted one says who retracted it', () => {
  const t = (last: Parameters<typeof lastLineText>[0]['last'], extra: Record<string, unknown> = {}) => lastLineText({ ...c('a'), ...extra, last }, tr).text;
  assert.equal(t({ kind: 'masked' }), 'This message may be upsetting. Tap to see it');
  assert.ok(!t({ kind: 'masked' }).includes('bad word'));
  assert.equal(t({ kind: 'retracted', mine: true }), 'You took back a message');
  assert.equal(t({ kind: 'retracted', mine: false }, { remark: 'Li Qin' }), 'Li Qin took back a message');
  assert.equal(t({ kind: 'unknown' }), '[Message this version can’t show]');
  assert.equal(t({ kind: 'lost' }), '[Message couldn’t be received]');
});
