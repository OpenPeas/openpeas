// Unified ID block 3: request signing between servers (architecture-identity 7.1).
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { test } from 'node:test'
import { parseSignature, signRequest, verifyRequest } from '../src/peer/sign.ts'

const kp = generateKeyPairSync('ed25519')
const der = kp.publicKey.export({ format: 'der', type: 'spki' }) as Buffer
const pub = der.subarray(der.length - 32).toString('base64')
const other = (() => {
  const k = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }) as Buffer
  return k.subarray(k.length - 32).toString('base64')
})()
const now = Date.UTC(2026, 11, 14, 9, 0, 0)
const body = Buffer.from('{"x":1}')
const h = signRequest({ method: 'POST', path: '/v1/peer/deliver', authority: 'api.couchship.com', body, keyid: 'https://chat.acme.com', key: kp.privateKey, now })
const parts = parseSignature(h)!

test('PS-01 a signed request verifies; a different key, changed body, changed path, changed recipient, or older than 5 minutes all fail', () => {
  assert.equal(parts.keyid, 'https://chat.acme.com')
  const v = (o: Partial<Parameters<typeof verifyRequest>[0]>) => verifyRequest({ parts, method: 'POST', path: '/v1/peer/deliver', authority: 'api.couchship.com', body, keys: [pub], now, ...o })
  assert.equal(v({}), 'ok')
  assert.equal(v({ keys: [other, pub] }), 'ok', 'during the 7 days when old and new keys are published together, either is accepted')
  assert.equal(v({ keys: [other] }), 'signature')
  assert.equal(v({ body: Buffer.from('{"x":2}') }), 'digest')
  assert.equal(v({ path: '/v1/peer/requests' }), 'signature')
  assert.equal(v({ authority: 'evil.example.com' }), 'signature', 'a request sent to someone else and forwarded is rejected')
  assert.equal(v({ method: 'GET' }), 'signature')
  assert.equal(v({ now: now + 301_000 }), 'stale')
  assert.equal(v({ now: now - 301_000 }), 'stale')
})

test('PS-02 malformed headers are not verified further: one missing, multiple values, keyid not https, signature coverage missing an item', () => {
  assert.equal(parseSignature({ ...h, signature: undefined }), null)
  assert.equal(parseSignature({ ...h, 'signature-input': [h['signature-input'], h['signature-input']] }), null)
  assert.equal(parseSignature({ ...h, 'signature-input': h['signature-input'].replace('https://chat.acme.com', 'http://chat.acme.com') }), null)
  assert.equal(parseSignature({ ...h, 'signature-input': h['signature-input'].replace(' "content-digest"', '') }), null)
  // the nonce differs each time
  const h2 = signRequest({ method: 'POST', path: '/v1/peer/deliver', authority: 'api.couchship.com', body, keyid: 'https://chat.acme.com', key: kp.privateKey, now })
  assert.notEqual(parseSignature(h2)!.nonce, parts.nonce)
})
