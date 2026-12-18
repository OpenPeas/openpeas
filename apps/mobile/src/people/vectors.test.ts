// Compared byte for byte against the same fixed test data as the computer core and the test bench (docs/protocol/vectors/people-envelope-v1.json):
// key ids, envelopes (ciphertext and signature sealed with the same random number are identical), the three rejection kinds, the canonical form of the device list, fingerprints and signatures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keyIdOf, openEnvelope, sealEnvelope, type Envelope } from './envelope.ts';
import { accountFingerprint, canonical, checkDeviceList, signDeviceList, type DeviceList } from './keys.ts';

type Dev = { device_id: string; box_priv: string; box_pub: string; sign_priv: string; sign_pub: string; key_id: string };
const V = JSON.parse(readFileSync(new URL('../../../../docs/protocol/vectors/people-envelope-v1.json', import.meta.url), 'utf8')) as {
  devices: Record<string, Dev>;
  envelopes: { name: string; from: string; to: string; plain_json: string; envelope: Envelope; nonce_hex: string }[];
  refuse: { name: string; from: string; to: string; envelope: Envelope; code: string }[];
  device_list: { account_sign_priv: string; account_fpr: string; canonical: string; signed: DeviceList };
};
const dev = (id: string) => Object.values(V.devices).find((d) => d.device_id === id)!;
const hex = (h: string) => Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16)));

test('fixed data: each device key id matches', () => {
  for (const d of Object.values(V.devices)) assert.equal(keyIdOf(d.box_pub), d.key_id, d.device_id);
});

test('fixed data: an envelope sealed with the same random number is byte-identical; the receiver can decrypt it and the plaintext is identical', () => {
  for (const v of V.envelopes) {
    const from = dev(v.from);
    const to = dev(v.to);
    const { v: _v, key_id: _k, nonce: _n, body: _b, sig: _s, ...head } = v.envelope;
    const plain = JSON.parse(v.plain_json);
    assert.equal(JSON.stringify(plain), v.plain_json, `${v.name}: plaintext JSON form matches`);
    const mine = sealEnvelope(head, plain, { boxPriv: from.box_priv, signPriv: from.sign_priv }, to.box_pub, hex(v.nonce_hex));
    assert.deepEqual(mine, v.envelope, v.name);
    const r = openEnvelope(v.envelope, { boxPriv: to.box_priv, boxPub: to.box_pub }, { box_pub: from.box_pub, sign_pub: from.sign_pub });
    assert.ok(r.ok, v.name);
    if (r.ok) assert.deepEqual(r.plain, plain);
  }
});

test('fixed data: the three rejection kinds (kind mismatch, id altered so the signature is wrong, key is not this device)', () => {
  for (const v of V.refuse) {
    const from = dev(v.from);
    const to = dev(v.to);
    const r = openEnvelope(v.envelope, { boxPriv: to.box_priv, boxPub: to.box_pub }, { box_pub: from.box_pub, sign_pub: from.sign_pub });
    assert.equal(r.ok, false, v.name);
    if (!r.ok) assert.equal(r.why, v.code, v.name);
  }
});

test('fixed data: canonical device list form, account fingerprint and signature are identical', () => {
  const { sig, ...unsigned } = V.device_list.signed;
  assert.equal(canonical(unsigned), V.device_list.canonical);
  assert.equal(accountFingerprint(V.device_list.signed.account_sign_pub), V.device_list.account_fpr);
  assert.deepEqual(checkDeviceList(V.device_list.signed), { ok: true });
  const { type: _t, schema: _s, ...body } = unsigned;
  assert.equal(signDeviceList(body, V.device_list.account_sign_priv).sig, sig);
});
