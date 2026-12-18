// Moving to another server: the phone's side. Order, what is handed over verifies, skipped if the old server is dead, can continue if stopped midway.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519';
import { b64encode } from '../sync/wire.ts';
import { createIdentity, signHome, verifyHome, verifyIdentity } from './identity.ts';
import { checkDeviceList } from './keys.ts';
import { canonical } from './keys.ts';
import { moveToServer, signFollowTicket } from './move.ts';
import { b64decode } from '../sync/wire.ts';
import { utf8ToBytes } from '@noble/hashes/utils';

const priv = ed25519.utils.randomPrivateKey();
const account = { accountSignPriv: b64encode(priv), accountSignPub: b64encode(ed25519.getPublicKey(priv)) };
const first = createIdentity(account, '2026-12-14T00:00:00.000Z');
const id = verifyIdentity([first])!;
const oldHome = signHome({ person_id: id.person_id, version: 3, server: 'https://chat.acme.com', account_id: `a_${'c'.repeat(24)}`, identity_seq: 0, issued_at: 'x' }, account.accountSignPriv);
const base = (calls: string[], oldDead = false) => ({
  old: oldDead ? { moveAway: async () => Promise.reject(Object.assign(new Error('down'), { status: 0 })) } : { moveAway: async (h: any) => void calls.push(`away:${h.server}:${h.version}`) },
  next: {
    origin: 'https://api.couchship.com',
    putAccountKey: async () => void calls.push('key'),
    putIdentity: async (b: any) => void calls.push(`identity:${verifyHome(b.home, verifyIdentity(b.records)!)}`),
    putDeviceList: async (l: any) => void calls.push(`list:${l.version}:${checkDeviceList(l, { accountSignPub: account.accountSignPub }).ok}`),
    moveContacts: async (items: any[]) => (calls.push(`contacts:${items.length}`), { linked: 1, waiting: items.length - 1, skipped: 0 }),
  },
  directory: null,
  newAccountId: `a_${'b'.repeat(24)}`,
  records: [first],
  oldHome,
  oldListVersion: 7,
  account,
  device: { deviceId: 'd_new', boxPub: account.accountSignPub, signPub: account.accountSignPub },
  contacts: [{ person_id: 'ps_a' }, { person_id: 'ps_b', identity: { records: [], home: {} } }],
  now: '2026-12-14T01:00:00.000Z',
});

test('move in order: the old server learns first (new address, version +1) -> new server keys, whole identity record chain, list (version higher than the old one) -> contacts', async () => {
  const calls: string[] = [];
  const r = await moveToServer(base(calls) as never);
  assert.deepEqual(calls, ['away:https://api.couchship.com:4', 'key', 'identity:true', 'list:8:true', 'contacts:2']);
  assert.deepEqual(r.contacts, { linked: 1, waiting: 1, skipped: 0 });
});

test('skip if the old server is dead; if stopped at handing over contacts, reopening continues from that step', async () => {
  const calls: string[] = [];
  await moveToServer(base(calls, true) as never);
  assert.deepEqual(calls, ['key', 'identity:true', 'list:8:true', 'contacts:2']);
  const again: string[] = [];
  await moveToServer(base(again) as never, 'contacts');
  assert.deepEqual(again, ['contacts:2']);
});

const pc = { id: `d_${'1'.repeat(24)}`, signPub: account.accountSignPub, agreePub: account.accountSignPub };

test('with computers connected: after the list is handed over, sign a follow token per computer (signed by the account key, naming the computer’s ID and pairing key, accepted only for this phone, 30 days)', async () => {
  const calls: string[] = [];
  const got: any[] = [];
  const b = base(calls);
  const r = await moveToServer({ ...b, pcs: [pc], next: { ...b.next, putFollowTickets: async (t: any[]) => void (got.push(...t), calls.push(`tickets:${t.length}`)) } } as never);
  assert.deepEqual(calls, ['away:https://api.couchship.com:4', 'key', 'identity:true', 'list:8:true', 'tickets:1', 'contacts:2']);
  assert.equal(r.followed, true);
  const t = got[0];
  assert.equal(t.type, 'device.follow');
  assert.equal(t.device_id, pc.id);
  assert.equal(t.sign_pub, pc.signPub);
  assert.equal(t.account_id, `a_${'b'.repeat(24)}`);
  assert.equal(t.server, 'https://api.couchship.com');
  assert.equal(t.person_id, id.person_id);
  assert.deepEqual(t.phones, ['d_new']);
  assert.equal(Date.parse(t.expires_at) - Date.parse(t.issued_at), 30 * 24 * 3600_000);
  const { sig, ...unsigned } = t;
  assert.ok(ed25519.verify(b64decode(sig), utf8ToBytes(canonical(unsigned)), b64decode(account.accountSignPub)));
});

test('no computer connected, or the new server lacks this API: do not sign; if handing over fails (server rejected) it does not block the move, and offline still stops', async () => {
  const calls: string[] = [];
  await moveToServer(base(calls) as never);
  assert.ok(!calls.some((c) => c.startsWith('tickets')));
  const b = base([]);
  const refused = await moveToServer({ ...b, pcs: [pc], next: { ...b.next, putFollowTickets: async () => Promise.reject(Object.assign(new Error('no'), { status: 400 })) } } as never);
  assert.equal(refused.followed, false);
  assert.deepEqual(refused.contacts, { linked: 1, waiting: 1, skipped: 0 });
  await assert.rejects(moveToServer({ ...b, pcs: [pc], next: { ...b.next, putFollowTickets: async () => Promise.reject(Object.assign(new Error('net'), { status: 0 })) } } as never, 'pcs'));
});

test('the token signs stably: the same now signed twice gives the same result (continuing after stopping midway hands over the same one)', () => {
  const o = { personId: id.person_id, server: 'https://x.example.org', accountId: `a_${'b'.repeat(24)}`, pc, phones: ['d_new'], now: '2026-12-14T01:00:00.000Z', accountSignPriv: account.accountSignPriv };
  assert.deepEqual(signFollowTicket(o), signFollowTicket(o));
});
