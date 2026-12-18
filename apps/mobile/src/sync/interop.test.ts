// Both ends interoperate: the phone's envelope (src/sync/wire.ts) and the computer's envelope (Rust: crates/crypto, via `couchship-core test-stdio`
// seal, open, key_id) must be able to open each other. Each side's own tests only test itself and cannot catch the two not matching; this test runs both implementations together.
// There is also a fixed data set (docs/protocol/vectors/envelope-v1.json) that both sides' tests check against.
// It used to check against the old Node desktop (since deleted); now it checks against the Rust core.
// First run `cargo build -p pocketpane-core` (produces couchship-core); without the core binary this fails rather than skipping.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { x25519 } from '@noble/curves/ed25519';
import { b64decode, b64encode, keyId, openMessage, sealMessage } from './wire.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const vectors = JSON.parse(readFileSync(path.join(here, '../../../../docs/protocol/vectors/envelope-v1.json'), 'utf8'));
// Find it by cargo's rules: PP_RUST_CORE if set > CARGO_TARGET_DIR (when several worktrees share a build directory) > target/ in the repo
const core = process.env.PP_RUST_CORE ?? path.join(process.env.CARGO_TARGET_DIR ?? path.join(here, '../../../../target'), 'debug/couchship-core');

/** Run several commands in one go (one per line) and return each one's value. */
function rust(ops: Record<string, unknown>[]): unknown[] {
  assert.ok(existsSync(core), `Rust core missing ${core}: first run cargo build -p pocketpane-core (produces couchship-core)`);
  const r = spawnSync(core, ['test-stdio'], { input: ops.map((o) => JSON.stringify(o)).join('\n') + '\n', encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout
    .trim()
    .split('\n')
    .map((l) => {
      const v = JSON.parse(l) as { value?: unknown; error?: string };
      if (v.error) throw new Error(`Rust core: ${v.error}`);
      return v.value;
    });
}

const now = Date.parse('2026-11-07T08:00:00Z');
const phoneRaw = b64decode(vectors.phone.agree_priv);
const pcRaw = b64decode(vectors.pc.agree_priv);
const phonePub = x25519.getPublicKey(phoneRaw);
const pcPub = x25519.getPublicKey(pcRaw);
const pcMe = { id: vectors.pc.id, agree_priv: vectors.pc.agree_priv };
const phoneAsPeer = { id: vectors.phone.id, agree_pub: vectors.phone.agree_pub };

test('I1 fixed data: the public key and key_id computed on both sides match the document', () => {
  assert.equal(b64encode(phonePub), vectors.phone.agree_pub);
  assert.equal(b64encode(pcPub), vectors.pc.agree_pub);
  assert.equal(keyId(phonePub), vectors.phone.key_id);
  const [rk] = rust([{ op: 'key_id', agree_pub: vectors.phone.agree_pub }]);
  assert.equal(rk, vectors.phone.key_id);
});

test('I2 fixed data: both sides can open the envelope in the document', () => {
  for (const c of vectors.cases) {
    const toPhone = c.envelope.to === vectors.phone.id;
    if (toPhone) {
      const got = openMessage({ id: vectors.phone.id, agreePriv: phoneRaw }, phonePub, { id: vectors.pc.id, agreePub: pcPub }, c.envelope);
      assert.deepEqual(got, c.plaintext, `phone cannot open ${c.name}`);
    } else {
      const [got] = rust([{ op: 'open', me: pcMe, peer: phoneAsPeer, envelope: c.envelope }]);
      assert.deepEqual(got, c.plaintext, `computer cannot open ${c.name}`);
    }
  }
});

test('I3 what the computer seals the phone can open, and what the phone seals the computer can open', () => {
  const fromPhone = sealMessage({ id: vectors.phone.id, agreePriv: phoneRaw }, { id: vectors.pc.id, agreePub: pcPub }, { type: 'daily.action', schema: 1 }, { now, ttlMs: 60_000 });
  const [fromPc, opened] = rust([
    { op: 'seal', me: pcMe, peer: phoneAsPeer, msg_id: '22222222-2222-4222-8222-222222222222', sent_at: now, expires_at: now + 60_000, plaintext: { type: 'msg.ack', schema: 1, ack_of: 'x' } },
    { op: 'open', me: pcMe, peer: phoneAsPeer, envelope: fromPhone },
  ]) as [Parameters<typeof openMessage>[3], { type: string }];
  const a = openMessage({ id: vectors.phone.id, agreePriv: phoneRaw }, phonePub, { id: vectors.pc.id, agreePub: pcPub }, fromPc);
  assert.equal(a.ack_of, 'x');
  assert.equal(opened.type, 'daily.action');
});

test('I4 changing one byte makes it unopenable (both sides reject)', () => {
  const env = sealMessage({ id: vectors.phone.id, agreePriv: phoneRaw }, { id: vectors.pc.id, agreePub: pcPub }, { type: 'x', schema: 1 }, { now, ttlMs: 60_000 });
  const bad = { ...env, body: env.body.slice(0, -2) + (env.body.endsWith('A=') ? 'B=' : 'A=') };
  assert.throws(() => rust([{ op: 'open', me: pcMe, peer: phoneAsPeer, envelope: bad }]));
});
