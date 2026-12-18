// A tap has an immediate result: the device changes first, queues the send, keeps it offline, and merges when the list is pulled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyLocal, flushOps, mergeContacts, mergeRequests, OP_MAX_AGE_MS, pendingAccepts, sendOp } from './ops.ts';
import { emptyPeople, type PeopleOp } from './cache.ts';
import { REQUEST_FACE_B64, requestCard } from './profile.ts';
import { peopleApi, type Call, type RequestRow } from './api.ts';

const sample = (n: string) => JSON.parse(readFileSync(new URL(`../../../../docs/protocol/samples/people/http/${n}.json`, import.meta.url), 'utf8'));
const reqs: RequestRow[] = sample('contacts.requests.list.response').items;
const err = (status: number, code: string) => Object.assign(new Error(code), { status, code });

test('agree: the request card goes away and the person appears at the top of the list at once; decline: the card goes away and nothing is added', () => {
  const d0 = { ...emptyPeople('a_me'), requests: reqs };
  const d1 = applyLocal(d0, { op: 'accept', requestId: reqs[1].request_id, at: 1 }, 1000);
  assert.equal(d1.requests.length, 1);
  assert.equal(d1.contacts[0].account_id, reqs[1].from_account);
  assert.equal(d1.contacts[0].publicName, 'Wang Yi');
  assert.equal(d1.outbox!.length, 1);
  const d2 = applyLocal(d1, { op: 'decline', requestId: reqs[0].request_id, at: 2 }, 1000);
  assert.equal(d2.requests.length, 0);
  assert.equal(d2.contacts.length, 1);
});

test('add: the local list does not change at all (not shown until they agree), it only queues', () => {
  const d = applyLocal(emptyPeople('a_me'), { op: 'add', by: { by: 'email', email: 'li@example.com' }, at: 1 }, 1);
  assert.equal(d.contacts.length, 0);
  assert.equal(d.outbox!.length, 1);
});

test('block: removed from contacts and requests, goes into the blocked list; unblock: taken out, and does not automatically become a contact again', () => {
  const d0 = { ...emptyPeople('a_me'), contacts: [{ account_id: 'a_li', email: 'li@example.com', name: 'Li Ming', notify: 'all' as const, reach: 'ok' as const, since_ms: 1 }] };
  const d1 = applyLocal(d0, { op: 'block', accountId: 'a_li', at: 1 }, 5);
  assert.equal(d1.contacts.length, 0);
  assert.deepEqual(d1.blocks[0], { account_id: 'a_li', email: 'li@example.com', created_ms: 5, public_profile: { display_name: 'Li Ming' } });
  const d2 = applyLocal(d1, { op: 'unblock', accountId: 'a_li', at: 2 }, 6);
  assert.equal(d2.blocks.length, 0);
  assert.equal(d2.contacts.length, 0);
});

test('notification tier, delete: the device changes immediately', () => {
  const d0 = { ...emptyPeople('a_me'), contacts: [{ account_id: 'a_li', email: null, notify: 'all' as const, reach: 'ok' as const, since_ms: 1 }] };
  assert.equal(applyLocal(d0, { op: 'notify', accountId: 'a_li', notify: 'decisions', at: 1 }, 1).contacts[0].notify, 'decisions');
  assert.equal(applyLocal(d0, { op: 'remove', accountId: 'a_li', at: 1 }, 1).contacts.length, 0);
});

test('merge the list: the server wins, but what only this device has (nickname, name, last line) is kept; ones just agreed and not yet delivered are kept', () => {
  const local = [
    { account_id: 'a_li', email: 'old@example.com', remark: 'Old Li', name: 'Li Ming', notify: 'all' as const, reach: 'ok' as const, since_ms: 1, unread: 2 },
    { account_id: 'a_gone', email: null, notify: 'all' as const, reach: 'ok' as const, since_ms: 1 },
    { account_id: 'a_new', email: null, notify: 'all' as const, reach: 'ok' as const, since_ms: 1, viaRequest: 'req_x' },
  ];
  const rows = [{ account_id: 'a_li', email: 'li@example.com', since_ms: 9, notify: 'decisions' as const, sealed_profile_version: 3, reach: 'unreachable' as const }];
  const out = mergeContacts(local, rows, new Set(['a_new']));
  assert.deepEqual(out.map((c) => c.account_id), ['a_li', 'a_new']);
  assert.equal(out[0].remark, 'Old Li');
  assert.equal(out[0].name, 'Li Ming');
  assert.equal(out[0].unread, 2);
  assert.equal(out[0].email, 'li@example.com');
  assert.equal(out[0].reach, 'unreachable');
  const d = { ...emptyPeople('a_me'), contacts: local, outbox: [{ op: 'accept' as const, requestId: 'req_x', at: 1 }] };
  assert.deepEqual([...pendingAccepts(d)], ['a_new']);
});

test('merge requests: those the device already agreed to or declined that are not delivered yet, and blocked people, do not pop up again', () => {
  const d = { ...emptyPeople('a_me'), outbox: [{ op: 'decline' as const, requestId: reqs[0].request_id, at: 1 }], blocks: [{ account_id: reqs[1].from_account }] };
  assert.deepEqual(mergeRequests(reqs, d), []);
  assert.equal(mergeRequests(reqs, emptyPeople('a_me')).length, 2);
});

test('send what is in the queue: delivered ones are removed; offline stops and keeps everything; needing to accept the agreement keeps them and reports terms; too many add requests reports tooMany and drops them; expired ones are not sent', async () => {
  const sent: string[] = [];
  let mode: 'ok' | 'net' | 'terms' | 'many' | 'gone' = 'ok';
  const call: Call = async <T,>(method: string, path: string) => {
    sent.push(`${method} ${path}`);
    if (mode === 'net') throw err(0, 'network');
    if (mode === 'terms') throw err(428, 'terms_required');
    if (mode === 'many') throw err(429, 'own_daily_limit');
    if (mode === 'gone') throw err(404, 'not_found');
    return {} as T;
  };
  const api = peopleApi(call);
  const now = 10 * OP_MAX_AGE_MS;
  const ops: PeopleOp[] = [
    { op: 'add', by: { by: 'email', email: 'a@x.com' }, at: now },
    { op: 'accept', requestId: 'req_1', at: now },
    { op: 'remove', accountId: 'a_old', at: now - OP_MAX_AGE_MS - 1 },
  ];
  assert.deepEqual(await flushOps(api, ops, now), { left: [], terms: false, tooMany: false, offline: false });
  assert.equal(sent.length, 2);
  mode = 'net';
  const r = await flushOps(api, ops, now);
  assert.equal(r.offline, true);
  assert.equal(r.left.length, 2);
  mode = 'terms';
  const t = await flushOps(api, ops.slice(0, 1), now);
  assert.equal(t.terms, true);
  assert.equal(t.left.length, 1);
  mode = 'many';
  const m = await flushOps(api, ops.slice(0, 1), now);
  assert.deepEqual(m, { left: [], terms: false, tooMany: true, offline: false });
  mode = 'gone';
  assert.equal((await flushOps(api, ops.slice(1, 2), now)).left.length, 0);
});

test('an add request carries my current name and small avatar when sent: a small one is carried as is, a big one is shrunk first, if it cannot be shrunk only the name is carried, and with no name set nothing is carried; after agreeing, the one they carried is used first', async () => {
  const bodies: unknown[] = [];
  const api = peopleApi((async (_m: string, _p: string, b: unknown) => (bodies.push(b), {})) as Call);
  const add: PeopleOp = { op: 'add', by: { by: 'email', email: 'a@x.com' }, at: 1 };
  const small = '/9j/'.repeat(10);
  const big = 'A'.repeat(REQUEST_FACE_B64 + 4);
  const shrink = async (b: string) => (assert.equal(b, big), small);
  const send = async (me: Parameters<typeof requestCard>[0], how: Parameters<typeof requestCard>[1]) => {
    await flushOps(api, [add], 1, () => requestCard(me, how));
    return bodies.pop();
  };
  assert.deepEqual(await send({ name: ' Li Qin ', avatar: small }, shrink), { by: 'email', email: 'a@x.com', card_name: 'Li Qin', card_avatar_b64: small });
  assert.deepEqual(await send({ name: 'Li Qin', avatar: big }, shrink), { by: 'email', email: 'a@x.com', card_name: 'Li Qin', card_avatar_b64: small });
  assert.deepEqual(await send({ name: 'Li Qin', avatar: big }, async () => null), { by: 'email', email: 'a@x.com', card_name: 'Li Qin' });
  assert.deepEqual(await send({ name: 'Li Qin', avatar: big }, async () => big), { by: 'email', email: 'a@x.com', card_name: 'Li Qin' }, 'still too big after compressing');
  assert.deepEqual(await send({ name: 'Li Qin', avatar: 'AAAA' }, shrink), { by: 'email', email: 'a@x.com', card_name: 'Li Qin' }, 'a non-JPEG is not carried, the request is still sent');
  assert.deepEqual(await send(null, shrink), { by: 'email', email: 'a@x.com' });
  const d = applyLocal({ ...emptyPeople('a_me'), requests: reqs }, { op: 'accept', requestId: reqs[0].request_id, at: 1 }, 1);
  assert.deepEqual([d.contacts[0].name, d.contacts[0].avatar], [reqs[0].card!.name, reqs[0].card!.avatar_jpeg_b64]);
});

test('a person from the web: pulling the contact list does not wash them away; blocking uses their account and the web row is removed together; what is deleted is the whole web conversation', async () => {
  const web = { account_id: 'web:thr_1', email: null, publicName: 'Wang Yi', notify: 'all' as const, reach: 'ok' as const, since_ms: 1, webOnly: true, web: { visitor: 'a_w' } };
  assert.deepEqual(mergeContacts([web], []).map((c) => c.account_id), ['web:thr_1']);
  const d = { ...emptyPeople('a_me'), contacts: [web] };
  const b = applyLocal(d, { op: 'block', accountId: 'a_w', at: 1 }, 1);
  assert.deepEqual([b.contacts.length, b.blocks[0].account_id, b.blocks[0].public_profile?.display_name], [0, 'a_w', 'Wang Yi']);
  const x = applyLocal(d, { op: 'web_remove', peer: 'web:thr_1', at: 1 }, 1);
  assert.equal(x.contacts.length, 0);
  const sent: string[] = [];
  await sendOp({ dropWebThread: async (t: string) => void sent.push(t) } as never, x.outbox![0]);
  assert.deepEqual(sent, ['thr_1']);
});

test('unreachable (they deleted me or blocked me), the server does not give the email: what this device remembers stays; a freshly installed phone does not have it', () => {
  const row = { account_id: 'a_li', email: null, since_ms: 1, notify: 'all' as const, sealed_profile_version: null, reach: 'unreachable' as const };
  const local = [{ account_id: 'a_li', email: 'li@example.com', name: 'Li Ming', notify: 'all' as const, reach: 'ok' as const, since_ms: 1 }];
  assert.deepEqual(mergeContacts(local, [row]).map((c) => [c.email, c.reach]), [['li@example.com', 'unreachable']]);
  assert.deepEqual(mergeContacts([], [row]).map((c) => [c.email, c.reach]), [[null, 'unreachable']]);
});

test('a contact that changed server: counts only if previously recorded on one and it changed this time; the first time obtained does not count; the server giving null is recorded as my own server; an old server that does not give it keeps what was there', async () => {
  const { movedPeers } = await import('./ops.ts');
  const row = (id: string, server?: string | null) => ({ account_id: id, email: null, since_ms: 1, notify: 'all' as const, sealed_profile_version: null, reach: 'ok' as const, ...(server !== undefined ? { server } : {}) });
  const here = 'https://api.couchship.com';
  const first = mergeContacts([], [row('ps_a', 'https://chat.acme.com'), row('ps_b', null), row('ps_c')], new Set(), () => null, here);
  assert.deepEqual(first.map((c) => c.server), ['https://chat.acme.com', here, undefined]);
  assert.deepEqual(movedPeers([], first), [], 'the first time obtained does not count');
  const next = mergeContacts(first, [row('ps_a', null), row('ps_b', null), row('ps_c', 'https://x.example.org')], new Set(), () => null, here);
  assert.deepEqual(movedPeers(first, next), [{ account_id: 'ps_a', server: here }], 'ps_c was not known to be on any server before, so it does not count');
  const old = mergeContacts(next, [row('ps_a'), row('ps_b'), row('ps_c')], new Set(), () => null, here);
  assert.deepEqual(old.map((c) => c.server), [here, here, 'https://x.example.org'], 'an old server does not give server: keep what this device recorded');
  assert.deepEqual(movedPeers(next, old), []);
});

test('the list handed over when moving all comes from this device: contacts carry which server they are on and the "mute" tier, blocked ones are marked; web ones and old-ID ones are not handed over; one who is both contact and blocked hands over only the block', async () => {
  const { mergeBlocks, moveItems } = await import('./ops.ts');
  const here = 'https://chat.acme.com';
  const blocks = mergeBlocks([], [{ account_id: 'ps_pest', server: null }, { account_id: 'ps_far', server: 'https://x.example.org' }, { account_id: 'a_old' }], here);
  assert.deepEqual(blocks.map((b) => b.server), [here, 'https://x.example.org', undefined]);
  assert.deepEqual(mergeBlocks(blocks, [{ account_id: 'ps_pest' }], here)[0].server, here, 'an old server does not give it: keep what this device recorded');
  const c = (id: string, more: object = {}) => ({ account_id: id, email: null, notify: 'all' as const, reach: 'ok' as const, since_ms: 1, ...more });
  const items = moveItems(
    {
      contacts: [c('ps_pal', { server: here, notify: 'muted' }), c('ps_far', { server: 'https://x.example.org' }), c('web:t1', { web: { visitor: 'a_v' } }), c('a_legacy')],
      blocks,
    },
    (id) => id.startsWith('ps_'),
  );
  assert.deepEqual(items, [
    { person_id: 'ps_pal', server: here, notify: 'muted' },
    { person_id: 'ps_pest', server: here, blocked: true },
    { person_id: 'ps_far', server: 'https://x.example.org', blocked: true },
  ]);
});
