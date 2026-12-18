// The app's side of moving (people/moveApp.ts): whether the email is recognized on the new server, which contacts to copy, continue moving, skip a dead old server but keep the signed address, and both servers unreachable counts as offline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519';
import { b64encode } from '../sync/wire.ts';
import { createIdentity, signHome, verifyHome, verifyIdentity } from './identity.ts';
import { checkDeviceList } from './keys.ts';
import { joinNewServer, nextDown, runMove, shouldOfferMove, snapshotOf, tellOldLater, DOWN_FOR_MS, SNOOZE_MS, type Dev, type MoveState } from './moveApp.ts';

const priv = ed25519.utils.randomPrivateKey();
const account = { accountSignPriv: b64encode(priv), accountSignPub: b64encode(ed25519.getPublicKey(priv)) };
const first = createIdentity(account, '2026-12-14T00:00:00.000Z');
const id = verifyIdentity([first])!;
const oldHome = signHome({ person_id: id.person_id, version: 3, server: 'https://chat.acme.com', account_id: `a_${'c'.repeat(24)}`, identity_seq: 0, issued_at: 'x' }, account.accountSignPriv);
const device = { boxPub: account.accountSignPub, boxPriv: '', signPub: account.accountSignPub, signPriv: '' } as never;
const err = (status: number) => Object.assign(new Error(`e${status}`), { status });

const state = (step: MoveState['step'] = 'away'): MoveState => ({
  v: 1,
  from: { base: 'http://old', server: 'https://chat.acme.com' },
  to: { base: 'http://new', server: 'https://api.couchship.com' },
  account: { id: `a_${'b'.repeat(24)}`, email: 'x@y.z' },
  step,
  now: '2026-12-14T01:00:00.000Z',
  snap: { records: [first], oldHome, oldListVersion: 7, contacts: [{ person_id: 'ps_a' }, { person_id: 'ps_b', blocked: true }] },
  pcs: ['MacBook Pro'],
});

/** A fake new server: records what it received */
function newServer(calls: string[], o: { identityTaken?: string; down?: boolean } = {}): Dev {
  let identity: string | null = o.identityTaken ?? null;
  return (async (method: string, path: string, body?: any) => {
    if (o.down) throw err(0);
    calls.push(`${method} ${path}`);
    if (path === '/v1/people/identity' && method === 'GET') return identity ? { identity: { person_id: identity } } : Promise.reject(err(404));
    if (path === '/v1/people/identity' && method === 'PUT') {
      if (identity) throw err(409);
      assert.ok(verifyHome(body.home, verifyIdentity(body.records)!));
      assert.equal(body.home.version, 4);
      assert.equal(body.home.server, 'https://api.couchship.com');
      identity = id.person_id;
      return { identity: { person_id: identity } };
    }
    if (path === '/v1/people/device-list') {
      assert.equal(body.version, 8);
      assert.ok(checkDeviceList(body, { accountSignPub: account.accountSignPub }).ok);
      return {};
    }
    if (path === '/v1/people/move/contacts') return { linked: 1, waiting: 0, skipped: body.items.length - 1 };
    return {};
  }) as Dev;
}
const run = (s: MoveState, o: { old: Dev | null; next: Dev; saved?: MoveState[]; probe?: () => Promise<unknown> }) =>
  runMove({
    state: s,
    save: async (x) => void o.saved?.push(x),
    old: o.old,
    next: o.next,
    probeNext: o.probe ?? (async () => ({})),
    directory: null,
    deviceId: 'd_phone',
    device,
    account,
  });

test('copy contacts: only those with a person ID; web visitors and old IDs are not copied; blocked ones carry blocked (one who is both contact and blocked hands over only the block); which server they are on, mute tier and identity record are all carried', () => {
  const snap = snapshotOf({
    identity: { person_id: id.person_id, records: [first], home: oldHome },
    listVersion: 5,
    contacts: [{ account_id: 'ps_a' }, { account_id: 'a_old' }, { account_id: 'web:t1', web: {} }, { account_id: 'ps_c', server: 'https://y', notify: 'none' }, { account_id: 'ps_d', notify: 'all' }],
    blocks: [{ account_id: 'ps_b', server: 'https://x' }, { account_id: 'ps_a' }],
    identities: new Map([['ps_b', { records: [1], home: { server: 'https://x' } }]]),
  });
  assert.deepEqual(snap.contacts, [
    { person_id: 'ps_c', server: 'https://y', notify: 'none' },
    { person_id: 'ps_d' },
    { person_id: 'ps_b', server: 'https://x', blocked: true, identity: { records: [1], home: { server: 'https://x' } } },
    { person_id: 'ps_a', blocked: true },
  ]);
  assert.equal(snap.oldListVersion, 5);
  assert.equal(snap.oldHome, oldHome);
});

test('on the new server: an email nobody has used registers the contact keys; one that already has someone else’s identity record, or another device in the account, is not moved; my own (half moved last time) continues', async () => {
  const mk = (o: { identity?: string; others?: number }) => {
    const calls: string[] = [];
    const call = (async (method: string, path: string) => {
      calls.push(`${method} ${path}`);
      if (path === '/v1/devices') return { devices: [{ id: 'd_phone', status: 'active' }, ...Array.from({ length: o.others ?? 0 }, (_, i) => ({ id: `d_${i}`, status: 'active' }))] };
      if (path === '/v1/people/identity') return o.identity ? { identity: { person_id: o.identity } } : Promise.reject(err(404));
      return {};
    }) as Dev;
    const devices = async () => ({ devices: [{ id: 'd_phone', status: 'active' }, ...Array.from({ length: o.others ?? 0 }, (_, i) => ({ id: `d_${i}`, status: 'active' }))] });
    return { calls, d: { devices, register: async () => ({ device: { id: 'd_phone', status: 'active' } }), call, device, deviceId: 'd_phone', appVersion: '1.2.0', person: id.person_id } };
  };
  const fresh = mk({});
  assert.equal(await joinNewServer(fresh.d), 'ok');
  assert.ok(fresh.calls.includes('PUT /v1/people/keys'));
  const taken = mk({ identity: 'ps_someone' });
  assert.equal(await joinNewServer(taken.d), 'taken');
  assert.ok(!taken.calls.includes('PUT /v1/people/keys'), 'another person’s account: keys are not registered there');
  assert.equal(await joinNewServer(mk({ others: 1 }).d), 'taken');
  // When the code matches an existing account, the server removed all its original phones: removed ones also count as someone using it
  const revoked = mk({});
    revoked.d.devices = async () => ({ devices: [{ id: 'd_old', status: 'revoked' }] });
  assert.equal(await joinNewServer(revoked.d), 'taken');
  assert.ok(!revoked.calls.length, 'another person’s account: this phone is not registered there and nothing is sent');
  assert.equal(await joinNewServer(mk({ identity: id.person_id, others: 1 }).d), 'ok');
  assert.equal(await joinNewServer({ ...mk({}).d, register: async () => ({ device: { id: 'd_phone', status: 'revoked' } }) }), 'removed');
});

test('full move in order: the old server learns first, then new server keys, identity record (version +1), list (version 8), contacts; saved once before each step', async () => {
  const calls: string[] = [];
  const saved: MoveState[] = [];
  const old = (async (method: string, path: string, body: any) => void calls.push(`old ${path} v${body.home.version}`)) as Dev;
  const r = await run(state(), { old, next: newServer(calls), saved });
  assert.ok(r.ok);
  assert.deepEqual(calls, ['old /v1/people/move/away v4', 'PUT /v1/people/account-key', 'PUT /v1/people/identity', 'PUT /v1/people/device-list', 'POST /v1/people/move/contacts']);
  // pcs was added (sign follow tokens for connected computers); no computer is connected here, so nothing is handed over
  assert.deepEqual(saved.map((x) => x.step), ['away', 'identity', 'list', 'pcs', 'contacts', 'directory', 'done']);
  assert.equal(r.state.away, undefined, 'the old server knows now, no need to keep it');
  assert.deepEqual(r.state.result, { linked: 1, waiting: 0, skipped: 1 });
});

test('old server unreachable, new one reachable: skip, keep the signed new address; if the old server recovers later, tell it once', async () => {
  const calls: string[] = [];
  const old = (async () => Promise.reject(err(0))) as Dev;
  const r = await run(state(), { old, next: newServer(calls) });
  assert.ok(r.ok);
  assert.equal(calls[0], 'PUT /v1/people/account-key');
  assert.equal(r.state.away?.version, 4);
  assert.equal(r.state.away?.server, 'https://api.couchship.com');
  const got: unknown[] = [];
  assert.equal(await tellOldLater((async (_m: string, _p: string, b: any) => void got.push(b.home)) as Dev, r.state.away!), true);
  assert.equal(got.length, 1);
  assert.equal(await tellOldLater((async () => Promise.reject(err(0))) as Dev, r.state.away!), false, 'still unreachable: try again next time');
  assert.equal(await tellOldLater((async () => Promise.reject(err(409))) as Dev, r.state.away!), true, 'already moved');
});

test('both unreachable: offline, stop in place without skipping the old server; once online, continue from the same step', async () => {
  const saved: MoveState[] = [];
  const old = (async () => Promise.reject(err(0))) as Dev;
  const r = await run(state(), { old, next: newServer([], { down: true }), saved, probe: async () => Promise.reject(err(0)) });
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.code, 'net');
  assert.equal(r.state.step, 'away', 'next time still starts from telling the old server');
  assert.equal(r.state.away, undefined);
});

test('stopped midway (app closed before handing over contacts): reopening continues from that step, and on a 409 for the identity record, first ask whether it is me', async () => {
  const calls: string[] = [];
  const next = newServer(calls, { identityTaken: id.person_id });
  const r = await run(state('identity'), { old: null, next });
  assert.ok(r.ok);
  assert.deepEqual(calls, ['PUT /v1/people/account-key', 'PUT /v1/people/identity', 'GET /v1/people/identity', 'PUT /v1/people/device-list', 'POST /v1/people/move/contacts']);
  const again: string[] = [];
  const r2 = await run(state('contacts'), { old: null, next: newServer(again) });
  assert.ok(r2.ok);
  assert.deepEqual(again, ['POST /v1/people/move/contacts']);
});

test('identity record 409 and the one on the new server is not mine: do not move on', async () => {
  const calls: string[] = [];
  const r = await run(state('identity'), { old: null, next: newServer(calls, { identityTaken: 'ps_other' }) });
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.code, 'other');
  assert.ok(!calls.includes('PUT /v1/people/device-list'));
});

test('screen 1: appears only after 24 hours of continuous failure to connect with the phone online; counted from scratch once connected; after "wait a bit" it reappears 3 days later', () => {
  const t0 = 1_000_000;
  let m = nextDown(null, { reached: false, online: false, now: t0 });
  assert.equal(m, null, 'phone offline does not count');
  m = nextDown(m, { reached: false, online: true, now: t0 });
  m = nextDown(m, { reached: false, online: true, now: t0 + 3600_000 });
  assert.equal(m?.since, t0);
  assert.equal(shouldOfferMove(m, t0 + DOWN_FOR_MS - 1), false);
  assert.equal(shouldOfferMove(m, t0 + DOWN_FOR_MS), true);
  const snoozed = { ...m!, snoozedAt: t0 + DOWN_FOR_MS };
  assert.equal(shouldOfferMove(snoozed, t0 + DOWN_FOR_MS + SNOOZE_MS - 1), false);
  assert.equal(shouldOfferMove(snoozed, t0 + DOWN_FOR_MS + SNOOZE_MS), true);
  assert.equal(nextDown(snoozed, { reached: true, online: true, now: t0 }), null, 'counted from scratch once connected');
});

test('with a computer connected (ID and pairing public keys stored): after handing over the list, hand over the follow token and record followed; state stored by an old version without pcKeys moves as usual', async () => {
  const calls: string[] = [];
  const saved: MoveState[] = [];
  const old = (async () => undefined) as Dev;
  const pcKeys = [{ id: `d_${'1'.repeat(24)}`, signPub: 'A'.repeat(43) + '=', agreePub: 'B'.repeat(43) + '=' }];
  const r = await run({ ...state(), pcKeys }, { old, next: newServer(calls), saved });
  assert.ok(r.ok);
  assert.ok(calls.indexOf('PUT /v1/devices/follow-tickets') === calls.indexOf('PUT /v1/people/device-list') + 1, calls.join(' | '));
  assert.equal(r.state.followed, true);
});
