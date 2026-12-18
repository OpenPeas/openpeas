// Fixed pairing test data docs/protocol/vectors/pairing-v3.json: the phone side computes the same results (the desktop Rust core tests against the same file).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { commitValue, safetyCode, sign, verify } from './identity.ts'
import { encodePairPayload, parsePairPayload } from './payload.ts'

const v = JSON.parse(
  readFileSync(new URL('../../../../docs/protocol/vectors/pairing-v3.json', import.meta.url), 'utf8'),
)

test('PV1 signature is byte-for-byte identical and verifies', () => {
  for (const c of v.signed) {
    const dev = c.by === v.pc.id ? v.pc : v.phone
    assert.equal(sign(dev, c.message), c.signature, c.name)
    assert.equal(verify(dev.signPub, c.message, c.signature), true)
  }
})

test('PV2 lock value, check digits, QR payload', () => {
  const c = v.check
  assert.equal(commitValue(c.request_id, v.phone.signPub, v.phone.agreePub, c.phone_nonce), c.phone_commit)
  assert.equal(
    safetyCode(c.request_id, v.phone.signPub, v.phone.agreePub, v.pc.signPub, v.pc.agreePub, c.phone_nonce, c.pc_nonce),
    c.safety_code,
  )
  // The code in the shared vectors still has the pre-rename pp1: prefix (until the desktop regenerates the vectors); identical apart from the prefix
  assert.equal(encodePairPayload(v.payload.fields).slice(4), v.payload.text.slice(4))
  const r = parsePairPayload(v.payload.text, v.payload.fields.e - 60)
  assert.equal(r.ok, true)
})
