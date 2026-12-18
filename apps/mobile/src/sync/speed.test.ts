// A tap must respond immediately: the ones made faster must give results identical to the old slow way of writing them; unchanged things must return the same object (the UI relies on it to know what need not be redrawn).
// How long a step takes is measured in the phone's engine: render/speed.sh.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from '@noble/hashes/utils';
import { gcm } from '@noble/ciphers/aes';
import { b64decode, b64encode, openMessage, sealMessage } from './wire.ts';
import { utf8Decode } from '../relay/mqttCodec.ts';
import { hasher, openBlobPart, sealBlobPart, sealBlobPartGently, SLICE } from './blob.ts';
import { CACHE_V, loadCache, openChunks, saveCache, saveLedger, savePending, seal, sealChunks, type PcCache } from './cache.ts';
import { mergeLedgers } from './multi.ts';
import { newKeyPair } from '../crypto/e2e.ts';
import type { Ledger } from './ledger.ts';

const rest = async () => {};

test('base64, UTF-8 match the standard implementation character for character, and bad input still errors', () => {
  for (let n = 0; n < 200; n++) {
    const b = randomBytes(n);
    const std = Buffer.from(b).toString('base64');
    assert.equal(b64encode(b), std);
    assert.deepEqual(Buffer.from(b64decode(std)), Buffer.from(b));
    assert.deepEqual(Buffer.from(b64decode(Buffer.from(b).toString('base64url'))), Buffer.from(b), 'the URL alphabet and unpadded forms are accepted too');
  }
  for (const bad of ['ab$d', 'abcé', 'a=bc', 'ab c', 'abcd\n']) assert.throws(() => b64decode(bad), /bad_base64/);
  const text = '中文 abc é ñ 日本語 한국어 👨‍👩‍👧‍👦 🚀\n'.repeat(400) + 'x'.repeat(5000) + '𠮷'.repeat(3000); // zh-ok multilingual UTF-8 round-trip data
  assert.equal(utf8Decode(new TextEncoder().encode(text)), text);
  assert.equal(utf8Decode(new Uint8Array(0)), '');
});

test('session keys are kept in memory: the two directions and two computers are each separate, and someone else\'s key still cannot open it', () => {
  const [me, a, b] = [newKeyPair(), newKeyPair(), newKeyPair()];
  const phone = { id: 'phone', agreePriv: me.privateKey };
  const opts = { now: 1000, ttlMs: 60_000 };
  for (let i = 0; i < 3; i++) {
    for (const [id, k] of [['pc-a', a], ['pc-b', b]] as const) {
      const pc = { id, agreePriv: k.privateKey };
      const down = sealMessage(pc, { id: 'phone', agreePub: me.publicKey }, { n: i }, opts);
      assert.deepEqual(openMessage(phone, me.publicKey, { id, agreePub: k.publicKey }, down), { n: i });
      const up = sealMessage(phone, { id, agreePub: k.publicKey }, { up: i }, opts);
      assert.deepEqual(openMessage(pc, k.publicKey, { id: 'phone', agreePub: me.publicKey }, up), { up: i });
    }
  }
  const fromA = sealMessage({ id: 'pc-a', agreePriv: a.privateKey }, { id: 'phone', agreePub: me.publicKey }, { n: 1 }, opts);
  assert.throws(() => openMessage(phone, me.publicKey, { id: 'pc-a', agreePub: b.publicKey }, fromA), (e: any) => e.code === 'decrypt_failed');
});

test('sending files: the ciphertext, checksum and fingerprint computed in segments equal those computed in one go', async () => {
  const key = randomBytes(32);
  for (const n of [0, 1, 15, 16, 17, 1000, SLICE - 1, SLICE, SLICE + 1, SLICE * 3 + 5]) {
    const plain = new Uint8Array(Buffer.alloc(n, 0).map((_, i) => (i * 31) & 255));
    const nonce = randomBytes(12);
    let rests = 0;
    const out = await sealBlobPartGently(key, 'b_1', 7, plain, async () => void rests++, nonce);
    assert.deepEqual(Buffer.from(out.subarray(12)), Buffer.from(gcm(key, nonce, new TextEncoder().encode('b_1|7')).encrypt(plain)), `${n} bytes`);
    assert.deepEqual(Buffer.from(openBlobPart(key, 'b_1', 7, out)), Buffer.from(plain));
  assert.equal(rests, Math.max(0, Math.ceil(n / SLICE) - 1), 'a rest between every segment');
    const [a, b] = [hasher(), hasher()];
    a.update(plain);
    await b.updateGently(plain, rest);
    assert.equal(a.hex(), b.hex());
  }
  const sealed = await sealBlobPartGently(key, 'b_1', 0, new Uint8Array(40), rest);
  assert.throws(() => openBlobPart(key, 'b_1', 1, sealed), 'a moved position does not open');
  assert.equal(openBlobPart(key, 'b_1', 0, sealBlobPart(key, 'b_1', 0, new Uint8Array(40))).length, 40);
});

const memStore = () => {
  const data = new Map<string, string>();
  return { data, get: async (k: string) => data.get(k) ?? null, set: async (k: string, v: string) => void data.set(k, v), remove: async (ks: string[]) => ks.forEach((k) => data.delete(k)), keys: async () => [...data.keys()] };
};
const big = (n: number): PcCache => ({ v: CACHE_V, lastSeen: 5, pending: [], ledger: { epoch: 'e', version: 9, computer: null, cards: [], tasks: Array.from({ length: n }, (_, i) => ({ id: `t${i}`, name: `fix login 🚀 ${i}` })) } as unknown as Ledger });

test('saving locally: the ledger is cut into small segments and saved with rests between, reads back identical; a missing segment, changed order, mixing in another copy, or one changed character all fail to open; ones saved by the old version are recognized', async () => {
  const key = randomBytes(32);
  let rests = 0;
  const text = (await sealChunks(key, big(2000), { pause: async () => void rests++ }))!;
  assert.ok(rests > 3, 'really was segmented');
  assert.ok(!text.includes('fix login'));
  assert.deepEqual(await openChunks(key, text), big(2000));
  const p = text.split('.');
  const other = (await sealChunks(key, big(2000)))!.split('.');
  assert.equal(await openChunks(key, p.slice(0, -1).join('.')), null);
  assert.equal(await openChunks(key, [...p.slice(0, 2), String(p.length - 4), ...p.slice(3, -1)].join('.')), null);
  assert.equal(await openChunks(key, [p[0], p[1], p[2], p[4], p[3], ...p.slice(5)].join('.')), null);
  assert.equal(await openChunks(key, [...p.slice(0, 3), other[3], ...p.slice(4)].join('.')), null);
  assert.equal(await openChunks(randomBytes(32), text), null);
  assert.deepEqual(await openChunks(key, seal(key, big(3))), big(3), 'the one-segment-per-whole-copy format from before this version');
  assert.equal(await sealChunks(key, big(2000), { stop: () => true }), null);
});

test('saving locally: answers not yet delivered are a separate copy, saved any time, without carrying the whole ledger; the newly saved one wins; clearing or removing a computer removes both copies together', async () => {
  const key = randomBytes(32);
  const store = memStore();
  const env = (id: string) => ({ v: 1, msg_id: id, from: 'a', to: 'b', sent_at: 0, expires_at: 999, key_id: 'k', nonce: '', body: '' });
  const pend = (id: string) => ({ env: env(id), kind: 'card.answer', ref: 'c1', choice: 'allow', first: 0 });
  await saveCache(store, key, 'pc', { ...big(5), pending: [pend('old')] });
  const ledgerText = store.data.get('pp.cache.pc');
  await savePending(store, key, 'pc', { lastSeen: 80, pending: [pend('new')] });
  assert.equal(store.data.get('pp.cache.pc'), ledgerText, 'the ledger copy was untouched');
  const c = await loadCache(store, key, 'pc', 0);
  assert.equal(c!.ledger!.tasks.length, 5);
  assert.deepEqual([c!.pending.map((x) => x.env.msg_id), c!.lastSeen], [['new'], 80]);
  await savePending(store, key, 'pc', { lastSeen: 80, pending: [] });
  assert.deepEqual((await loadCache(store, key, 'pc', 0))!.pending, [], 'once delivered it is gone, and does not reappear from the ledger copy');
  // Saved by the version before this one: the ledger carries the answers not yet delivered, and there is no separate copy yet
  store.data.clear();
  store.data.set('pp.cache.pc', seal(key, { ...big(1), pending: [pend('v1')] }));
  assert.deepEqual((await loadCache(store, key, 'pc', 0))!.pending.map((x) => x.env.msg_id), ['v1']);
  // Stopped midway (cache cleared): nothing written to disk
  store.data.clear();
  assert.equal(await saveLedger(store, key, 'pc', big(5), { stop: () => true }), false);
  assert.equal(store.data.size, 0);
});

test('merging ledgers: when one item changed only that one is new; when nothing changed the whole list is still the original one', () => {
  const t = (id: string, project = 'shop') => ({ id, name: id, project, stage: 'doing', busy: false, window: 'open', tier: 'ask', last_activity: '2026-12-04T00:00:00Z' });
  const l: Ledger = { epoch: 'e', version: 1, computer: { label: 'm', quota: { h5: null, d7: null }, today_tokens: 0 }, cards: [{ id: 'c', kind: 'plan', task_id: 'a', title: 'x', since: '', choices: [] }], tasks: [t('a'), t('b')] as any, projects: [{ id: 'p', name: 'shop', path: '', git: true, exists: true, last_used: '' }] };
  const at = (ledger: Ledger) => [{ pc: 'pc', label: 'Mac', ledger, online: true, lastSeen: 1 }];
  const one = mergeLedgers(at(l)).ledger!;
  const same = mergeLedgers(at({ ...l, version: 2 }), one).ledger!;
  assert.ok(same.tasks === one.tasks && same.cards === one.cards && same.projects === one.projects);
  const next = mergeLedgers(at({ ...l, tasks: [l.tasks[0], { ...l.tasks[1], busy: true }] }), one).ledger!;
  assert.ok(next.tasks !== one.tasks && next.tasks[0] === one.tasks[0] && next.tasks[1] !== one.tasks[1] && next.cards === one.cards);
  assert.equal(next.tasks[1].busy, true);
  // A project archived or one more computer connected: even the same item must be replaced with a new one
  const arch = mergeLedgers(at({ ...l, computer: { ...l.computer!, archived_projects: ['shop'] } }), one).ledger!;
  assert.equal(arch.tasks[0].archived, true);
  assert.equal(mergeLedgers(at(l), arch).ledger!.tasks[0].archived, undefined);
  const two = mergeLedgers([...at(l), { pc: 'pc2', label: 'Home', ledger: { ...l, tasks: [t('a')] as any }, online: true, lastSeen: 1 }], one).ledger!;
  assert.deepEqual(two.tasks.map((x) => [x.id, x.pc_label]), [['pc::a', 'Mac'], ['pc::b', 'Mac'], ['pc2::a', 'Home']]);
});
