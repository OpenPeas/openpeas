// Foundation of unified IDs: person ID, identity records, the device's own ID, envelope version 2 (fixed test data, same copy as the server and the desktop),
// and the upgrade step: old IDs in the local DB are replaced with person IDs, and old envelopes are still accepted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openNodeDb } from './db/nodeDb.test-helper.ts';
import { openEnvelope, sealEnvelope } from './envelope.ts';
import { continues, createIdentity, currentKey, deviceKeyId, personIdOf, recordHash, signHome, verifyHome, verifyIdentity, type IdentityRecord } from './identity.ts';
import { newAccountKeys, newDeviceKeys, PHONE_CAPS, signDeviceList } from './keys.ts';
import { renameIn } from './core.ts';
import { emptyPeople } from './cache.ts';
import * as R from './repo.ts';

const V = JSON.parse(readFileSync(new URL('../../../../docs/protocol/vectors/identity-v1.json', import.meta.url), 'utf8'));
const hex = (h: string) => Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16)));
const raw = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'));

test('fixed data: first record, person ID, hash of each record, which key is accepted last all match what the server and desktop compute', () => {
  const made = createIdentity({ accountSignPriv: V.first.sign_priv, accountSignPub: V.first.sign_pub }, V.first.created_at, raw(V.first.nonce));
  assert.deepEqual(made, V.records[0]);
  assert.equal(personIdOf(made), V.person_id);
  assert.deepEqual((V.records as IdentityRecord[]).map(recordHash), V.hashes);
  const id = verifyIdentity(V.records)!;
  assert.deepEqual(id, { person_id: V.person_id, keys: V.keys, recovery_pub: V.recovery_pub, resets: V.resets });
  const { type: _t, schema: _s, sig: _g, ...h } = V.home;
  assert.deepEqual(signHome(h, V.home_sign_priv), V.home);
  assert.ok(verifyHome(V.home, id));
});

test('fixed data: envelope version 2 is byte-for-byte the same; the receiver can open it; any change (including which server) is rejected', () => {
  const e = V.envelope;
  const { v: _v, key_id: _k, nonce: _n, body: _b, sig: _s, ...head } = e.envelope;
  assert.equal(head.from_device, deviceKeyId(e.from.sign_pub));
  assert.equal(head.to_device, e.to.device_key_id);
  assert.deepEqual(sealEnvelope(head, JSON.parse(e.plain_json), { boxPriv: e.from.box_priv, signPriv: e.from.sign_priv }, e.to.box_pub, hex(e.nonce_hex)), e.envelope);
  const open = (x: object) => openEnvelope({ ...e.envelope, ...x }, { boxPriv: e.to.box_priv, boxPub: e.to.box_pub }, e.from);
  const ok = open({});
  assert.ok(ok.ok && ok.plain.text === JSON.parse(e.plain_json).text);
  for (const x of [{ v: 1 }, { from_server: 'https://evil.example' }, { to_server: 'https://evil.example' }, { from_account: V.person_id.replace(/.$/, 'a') }]) assert.equal(open(x).ok, false, JSON.stringify(x));
});

test('identity record: a missing record, a replaced one, reversed order, signed by someone else, or a mismatched ID makes the whole chain rejected', () => {
  const r = V.records as IdentityRecord[];
  assert.equal(verifyIdentity(r.slice(1)), null);
  assert.equal(verifyIdentity([r[0], r[2]]), null);
  assert.equal(verifyIdentity([r[0], { ...r[1], recovery_pub: V.first.sign_pub }]), null);
  assert.equal(verifyIdentity([{ ...r[0], created_at: 'x' }]), null);
  assert.equal(verifyIdentity([]), null);
  assert.equal(verifyIdentity(null), null);
  const id = verifyIdentity(r)!;
  assert.equal(verifyHome({ ...V.home, server: 'https://evil.example' }, id), false);
  assert.equal(verifyHome({ ...V.home, identity_seq: 0 }, id), false, 'an old key cannot sign a new one');
  const other = verifyIdentity([createIdentity(newAccountKeys(), 'x')])!;
  assert.equal(verifyHome(V.home, other), false);
});

test('key change: signed over by their own key (or the recovery code) is accepted directly; an email reset or a key never seen needs a person to confirm', () => {
  const r = V.records as IdentityRecord[];
  const carried = verifyIdentity(r.slice(0, 3))!;
  assert.equal(currentKey(carried), V.keys[2]);
  assert.ok(continues(carried, V.keys[0]), 'signed on by the recovery code');
  const reset = verifyIdentity(r)!;
  assert.equal(continues(reset, V.keys[0]), false);
  assert.equal(continues(reset, V.keys[2]), false);
  assert.ok(continues(reset, V.keys[3]));
  assert.equal(continues(carried, newAccountKeys().accountSignPub), false);
});

const A = 'a_aaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'a_bbbbbbbbbbbbbbbbbbbbbbbb';
const C = 'a_cccccccccccccccccccccccc';
const person = () => personIdOf(createIdentity(newAccountKeys(), new Date().toISOString()));

test('upgrade: old IDs in the whole DB become person IDs; the signed original text and the sign-in account column are untouched; running again changes nothing', async () => {
  const db = openNodeDb();
  await R.prepareDb(db);
  const [me, b] = [person(), person()];
  const acc = newAccountKeys();
  const dev = newDeviceKeys();
  const list = signDeviceList({ account_id: B, version: 4, issued_at: 'x', account_sign_pub: acc.accountSignPub, devices: [{ device_id: 'd_1', kind: 'phone', box_pub: dev.boxPub, sign_pub: dev.signPub, caps: PHONE_CAPS, added_at: 'x' }] }, acc.accountSignPriv);
  await R.putList(db, list, 'fpr');
  await R.insertMessage(db, { msg_id: 'm_1', peer: B, dir: 'in', kind: 'chat', body: { type: 'chat.say', text: `my ID is ${B}`, by: 'human' }, state: 'in', created_ms: 1, server_ms: 1 });
  await R.putOutbox(db, { msg_id: 'm_2', to_account: B, kind: 'chat', body: { type: 'chat.say', text: 'waiting for you to update' }, push_class: 'people_msg', created_ms: 2 });
  await R.putProfileKey(db, B, 3, 'KEY');
  await R.hold(db, { seq: 9, account: B, server_ms: 1, sealed_by: 'e2e', envelope: JSON.stringify({ from_account: B, sig: 's' }) });
  await R.setMeta(db, `contact_meta:${B}`, { remark: 'Old Wang' });
  await R.saveSaved(db, { ...emptyPeople(A), contacts: [{ account_id: B, email: null, notify: 'all', reach: 'ok', since_ms: 1 }, { account_id: C, email: null, notify: 'all', reach: 'ok', since_ms: 1 }] } as never);
  await db.run('INSERT INTO dev_seq_out (to_account, last) VALUES (?, 41)', [B]);

  assert.equal(await db.tx((q) => R.renamePerson(q, B, b)), true);
  assert.equal(await db.tx((q) => R.renamePerson(q, A, me)), true);
  assert.equal(await db.tx((q) => R.renamePerson(q, B, b)), false, 'already renamed');

  assert.equal((await R.listMessages(db, b)).length, 1);
  assert.deepEqual((await R.listOutbox(db)).map((o) => o.to_account), [b]);
  assert.equal((await R.getProfileKey(db, b))?.profile_key, 'KEY');
  assert.deepEqual(await R.getMeta(db, `contact_meta:${b}`), { remark: 'Old Wang' });
  assert.equal((await db.get<{ last: number }>('SELECT last FROM dev_seq_out WHERE to_account = ?', [b]))?.last, 41, 'numbering continues');
  const pinned = (await R.getList(db, b))!;
  assert.deepEqual(pinned.list, list, 'the signed list is unchanged');
  const held = await R.heldFor(db, b);
  assert.equal(JSON.parse(held[0].envelope).from_account, B, 'the envelope stays as is, otherwise the signature would no longer match');
  const saved = (await R.loadSaved(db, A))!;
  assert.deepEqual(saved.contacts.map((c) => c.account_id).sort(), [C, b].sort(), 'the sign-in account still recognizes this DB; people who have not upgraded are untouched');
  assert.deepEqual([...(await R.allWas(db))].sort(), [[A, me], [B, b]].sort());
  await db.close();
});

test('upgrade: the server says "this old ID is that person", but the account keys recorded on the two sides are not the same key: do not merge, write a record', async () => {
  const db = openNodeDb();
  await R.prepareDb(db);
  const b = person();
  for (const who of [{ account_id: B }, { account_id: C, person_id: b }]) {
    const acc = newAccountKeys();
    await R.putList(db, signDeviceList({ ...who, version: 1, issued_at: 'x', account_sign_pub: acc.accountSignPub, devices: [] }, acc.accountSignPriv), 'f');
  }
  assert.equal(await db.tx((q) => R.renamePerson(q, B, b)), false);
  assert.ok(await R.getList(db, B), 'the original row is still there');
  assert.equal((await R.securityLog(db, b)).at(-1)?.what, 'rename_key_mismatch');
  await db.close();
});

test('old IDs embedded in a body are all replaced, other text is untouched', () => {
  const b = person();
  const x = { peer: B, items: [{ from_account: B, to: C, text: `look for ${B}` }], n: 1 };
  assert.deepEqual(renameIn(x, new Map([[B, b]])), { peer: b, items: [{ from_account: b, to: C, text: `look for ${b}` }], n: 1 });
});
