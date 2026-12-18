// Generates the fixed test data docs/protocol/vectors/envelope-v1.json.
// The keys are fixed test values, not real keys. Re-run only when the protocol changes; normally both ends' tests read this file.
// Usage: node apps/mobile/scripts/make-envelope-vectors.ts
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { x25519 } from '@noble/curves/ed25519';
import { b64encode, keyId, sealMessage } from '../src/sync/wire.ts';

const fill = (n: number) => new Uint8Array(32).map((_, i) => (i * 7 + n) & 0xff);
const phonePriv = fill(1);
const pcPriv = fill(2);
const phone = { id: 'd_phone_vector', agreePriv: phonePriv };
const pc = { id: 'd_pc_vector', agreePriv: pcPriv };
const phonePub = x25519.getPublicKey(phonePriv);
const pcPub = x25519.getPublicKey(pcPriv);
const now = Date.parse('2026-11-07T08:00:00Z');

const cases = [
  { name: 'Computer to phone: ack', from: pc, toPub: phonePub, to: phone.id, msgId: '11111111-1111-4111-8111-111111111111', plaintext: { type: 'msg.ack', schema: 1, device_id: pc.id, created_at: '2026-11-07T08:00:00.000Z', ack_of: '33333333-3333-4333-8333-333333333333' } },
  { name: 'Phone to computer: card answer (non-ASCII text)', from: phone, toPub: pcPub, to: pc.id, msgId: '44444444-4444-4444-8444-444444444444', plaintext: { type: 'card.answer', schema: 1, device_id: phone.id, created_at: '2026-11-07T08:00:00.000Z', card_id: 'c_1', choice: 'allow', note: 'Allow ✓ café' } },
];

const out = {
  note: 'Fixed test data, not real keys. Rules are in docs/protocol.md; both ends\' tests must be able to open every case.',
  phone: { id: phone.id, agree_priv: b64encode(phonePriv), agree_pub: b64encode(phonePub), key_id: keyId(phonePub) },
  pc: { id: pc.id, agree_priv: b64encode(pcPriv), agree_pub: b64encode(pcPub), key_id: keyId(pcPub) },
  cases: cases.map((c) => ({
    name: c.name,
    plaintext: c.plaintext,
    envelope: sealMessage(c.from, { id: c.to, agreePub: c.toPub }, c.plaintext, { now, ttlMs: 10 * 365 * 24 * 3600_000, msgId: c.msgId }),
  })),
};

const here = path.dirname(new URL(import.meta.url).pathname);
const file = path.join(here, '../../../docs/protocol/vectors/envelope-v1.json');
mkdirSync(path.dirname(file), { recursive: true });
writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
console.log('written', file);
