// The encrypted local cache (architecture review items 5 and 6): only ciphertext on disk; after reopening the app the ledger is still there, undelivered answers keep being sent, and the PC executes only once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from '@noble/hashes/utils';
import { clearAllCache, loadCache, open, pruneCache, saveCache, seal, CACHE_V, type Storage } from './cache.ts';
import { SyncCore } from './core.ts';
import { createPcUnderTest } from './pcUnderTest.ts';
import { newKeyPair } from '../crypto/e2e.ts';

function memStore(): Storage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    get: async (k) => data.get(k) ?? null,
    set: async (k, v) => void data.set(k, v),
    remove: async (ks) => ks.forEach((k) => data.delete(k)),
    keys: async () => [...data.keys()],
  };
}

const ledger = { epoch: 'e1', version: 7, computer: null, cards: [{ id: 'c1', kind: 'permission', task_id: 't1', command: 'rm -rf build', since: '2026-11-07T08:00:00Z', choices: ['allow', 'deny'] }], tasks: [] } as any;

test('K1 only ciphertext is stored: the command text cannot be found in storage; with the wrong key it cannot be opened', async () => {
  const key = randomBytes(32);
  const store = memStore();
  await saveCache(store, key, 'd_pc1', { v: CACHE_V, ledger, lastSeen: 123, pending: [] });
  const raw = [...store.data.values()].join('');
  assert.ok(!raw.includes('rm -rf'), 'plaintext must not appear in storage');
  assert.ok(!raw.includes('permission'));
  assert.equal((await loadCache(store, key, 'd_pc1', 0))?.ledger?.version, 7);
  assert.equal(await loadCache(store, randomBytes(32), 'd_pc1', 0), null, 'a wrong key counts as no cache');
  assert.equal(open(key, 'not-base64!'), null);
  const tampered = seal(key, { v: CACHE_V, ledger, lastSeen: 1, pending: [] }).replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'));
  assert.equal(open(key, tampered), null, 'tampered data cannot be opened');
});

test('K2 expired messages are dropped when read; the cache of PCs no longer connected is cleared, and on sign-out too', async () => {
  const key = randomBytes(32);
  const store = memStore();
  const env = (exp: number) => ({ v: 1, msg_id: `m${exp}`, from: 'a', to: 'b', sent_at: 0, expires_at: exp, key_id: 'k', nonce: '', body: '' });
  await saveCache(store, key, 'd_pc1', { v: CACHE_V, ledger: null, lastSeen: 0, pending: [{ env: env(50), kind: 'card.answer', first: 0 }, { env: env(500), kind: 'card.answer', first: 0 }] });
  const c = await loadCache(store, key, 'd_pc1', 100);
  assert.deepEqual(c?.pending.map((p) => p.env.msg_id), ['m500']);
  await saveCache(store, key, 'd_pc2', { v: CACHE_V, ledger: null, lastSeen: 0, pending: [] });
  await pruneCache(store, ['d_pc2']);
  assert.deepEqual([...store.data.keys()].sort(), ['pp.cache.d_pc2', 'pp.cache.d_pc2.p'], 'one copy of the ledger, one of the undelivered answers');
  store.data.set('other', 'x');
  await clearAllCache(store);
  assert.deepEqual([...store.data.keys()], ['other'], 'clears only its own');
});

test('K3 reopen the app: the ledger shows first, answers given offline keep being sent, and the PC executes only once when it comes back', async () => {
  let now = 1_000_000;
  const phoneKeys = newKeyPair();
  const pcKeys = newKeyPair();
  const toPc: string[] = [];
  const toPhone: string[] = [];
  const mkPhone = () =>
    new SyncCore({
      me: { id: 'd_phone', agreePriv: phoneKeys.privateKey },
      myAgreePub: phoneKeys.publicKey,
      pc: { id: 'd_pc', agreePub: pcKeys.publicKey },
      topicToPc: 'pp/v1/d/d_pc/from/d_phone/ctl',
      publish: (_t, p) => (toPc.push(p), true),
      now: () => now,
    });
  // The PC is dealt with only through the interface in pcUnderTest.ts
  const pc = await createPcUnderTest({
    me: { id: 'd_pc', agreePriv: pcKeys.privateKey },
    myAgreePub: pcKeys.publicKey,
    phone: { id: 'd_phone', agreePub: phoneKeys.publicKey },
    topicToPhone: 'pp/v1/d/d_phone/from/d_pc/ctl',
    publish: (_t: string, p: string) => void toPhone.push(p),
    now: () => now,
  });
  await pc.given({ cards: [ledger.cards[0]] });
  const flush = async (phone: SyncCore) => {
    for (let i = 0; i < 10 && (toPc.length || toPhone.length); i++) {
      for (const m of toPc.splice(0)) await pc.receive(m);
      for (const m of toPhone.splice(0)) phone.receive('pp/v1/d/d_phone/from/d_pc/ctl', m);
    }
  };

  // First open: get the ledger
  const a = mkPhone();
  a.onConnected();
  await flush(a);
  assert.equal(a.ledger.cards.length, 1);
  // The PC is offline (messages cannot reach it), the phone answers "allow", then the app is killed
  const id = a.answer('c1', 'allow');
  toPc.length = 0;
  const saved = a.exportState();
  assert.equal(saved.pending.length, 1);
  const key = randomBytes(32);
  const store = memStore();
  await saveCache(store, key, 'd_pc', { v: CACHE_V, ...saved });

  // Reopen: restore from the cache
  now += 60_000;
  const b = mkPhone();
  b.importState((await loadCache(store, key, 'd_pc', now))!);
  assert.equal(b.ledger.cards.length, 1, 'the PC has not come back, the ledger still shows');
  assert.equal(b.pcOnline(), false);
  assert.ok(b.lastSeenPc() > 0, 'has a last-online time');
  assert.deepEqual(b.pendingFor('card.answer', 'c1'), { msgId: id, choice: 'allow' }, 'the card knows this answer is still on its way');
  // The PC comes back: keep sending the same one, the PC executes once; sending it again does not execute it twice
  b.tick();
  await flush(b);
  b.resendNow(id);
  await flush(b);
  assert.equal((await pc.handled('card.answer')).length, 1);
  assert.equal(b.statusOf(id)?.kind === 'done' || b.statusOf(id)?.kind === 'acked', true);
});
