// Behaviour of a few endpoints that had no tests.
import assert from 'node:assert/strict'
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { verifyEd25519 } from '../src/security/crypto.ts'
import {
  actionMessage,
  commitMessage,
  pcallowMessage,
  challengeMessage as srvChallenge,
} from '../src/security/messages.ts'
import { addAdmin, adminCall, adminLogin, makeAdminApp, resetAdmin } from './admin-helpers.ts'
import { Clock, call, challengeMessage, emailSignup, newPcOffer, resetDb, safetyDigits, signWith } from './helpers.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const VEC = JSON.parse(
  readFileSync(join(HERE, '..', '..', '..', 'docs', 'protocol', 'vectors', 'pairing-v3.json'), 'utf8'),
)

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeAdminApp>>

before(async () => {
  await resetDb()
  await resetAdmin()
  app = await makeAdminApp(clock)
})
after(async () => {
  await app?.close()
})

// GET /v1/me → { account: { id }, providers: [...] }
test('LT1-01 GET /v1/me: the body is { account: { id }, providers }, the id is your own account, an email sign-up has the email provider', async () => {
  const s = await emailSignup(app, 'lt1-me@example.com')
  const r = await call(app, 'GET', '/v1/me', { token: s.access })
  assert.equal(r.status, 200)
  assert.equal(r.body.account.id, s.accountId)
  assert.ok(Array.isArray(r.body.providers))
  assert.ok(r.body.providers.includes('email'), JSON.stringify(r.body))
  // Nothing extra: the response has no plain email
  assert.ok(!r.raw.includes('lt1-me@example.com'), 'the response must not contain the plain email')
})

// server-config carries Cache-Control: public, max-age=300
test('LT1-02 GET /v1/server-config: carries Cache-Control public, max-age=300', async () => {
  const r = await call(app, 'GET', '/v1/server-config')
  assert.equal(r.status, 200)
  assert.equal(r.headers['cache-control'], 'public, max-age=300')
})

// password/check: 60 per hour per IP, beyond that 429 with only Retry-After, no RateLimit-*
test('LT1-03 POST /v1/auth/password/check: 60 per hour per IP, the 61st gets 429 with Retry-After and without RateLimit-*; other IPs are unaffected; it recovers after an hour', async () => {
  const ip = '10.0.81.1'
  const check = (pw: string, from = ip) =>
    call(app, 'POST', '/v1/auth/password/check', { body: { password: pw }, headers: { 'x-forwarded-for': from } })
  for (let i = 0; i < 60; i++) {
    const r = await check(`good-password-${i}-x`)
    assert.equal(r.status, 204, `attempt ${i + 1} should be 204, actual ${r.status}`)
    assert.equal(r.headers['ratelimit-limit'], undefined, 'RateLimit-Limit is absent normally')
  }
  const over = await check('good-password-over')
  assert.equal(over.status, 429)
  assert.equal(over.body.error.code, 'rate_limited')
  assert.ok(Number(over.headers['retry-after']) > 0, 'a 429 must carry Retry-After')
  assert.equal(over.headers['ratelimit-limit'], undefined, 'a 429 has no RateLimit-Limit either')
  assert.equal(over.headers['ratelimit-remaining'], undefined)
  assert.equal((await check('good-password-other', '10.0.81.2')).status, 204, 'other IPs are unaffected')
  clock.advance(60 * 60 * 1000 + 1000)
  assert.equal((await check('good-password-later')).status, 204, 'recovers after an hour')
  clock.advance(-(60 * 60 * 1000 + 1000))
})

// A computer not yet connected to an account (only showed a code, nobody scanned) exchanging for a relay credential gets 403 forbidden
test('LT1-04 POST /v1/devices/{id}/token: a computer that only showed a code and has not joined an account cannot get credentials even with a correct signature (403 forbidden)', async () => {
  const pc = await newPcOffer(app, 'lt1 unbound')
  const c = await call(app, 'POST', `/v1/devices/${pc.id}/challenge`)
  assert.equal(c.status, 200)
  const sig = signWith(pc.keys.signPriv, challengeMessage(pc.id, c.body.nonce))
  const t = await call(app, 'POST', `/v1/devices/${pc.id}/token`, { body: { nonce: c.body.nonce, signature: sig } })
  assert.equal(t.status, 403, t.raw)
  assert.equal(t.body.error.code, 'forbidden')
  assert.equal(t.body.mqtt_password, undefined)
})

// docs/protocol/vectors/pairing-v3.json: the server message-to-sign and signature verification match the fixed test data byte for byte
test('LT1-05 fixed test data pairing-v3.json: the message to sign built by the server equals the vector, the signatures in the vector verify on the server, and changing one character fails verification', () => {
  const by: Record<string, any> = { [VEC.pc.id]: VEC.pc, [VEC.phone.id]: VEC.phone }
  for (const s of VEC.signed) {
    const signer = by[s.by]
    assert.ok(signer, `unknown signer ${s.by}`)
    const parts = String(s.message).split('\n')
    let built: string
    if (parts[0] === 'pp-action-v1') {
      const [method, path] = parts[3].split(' ')
      built = actionMessage(parts[1], parts[2], method, path)
    } else if (parts[0] === 'pp-challenge-v1') {
      built = srvChallenge(parts[1], parts[2])
    } else if (parts[0] === 'pp-pcallow-v1') {
      built = pcallowMessage(parts[1], parts[2], parts[3], parts[4], parts[5])
    } else {
      assert.fail(`the vector has a signature type the server does not know ${parts[0]}`)
    }
    assert.equal(built, s.message, `${s.name}: the message to sign built by the server differs from the vector`)
    assert.ok(verifyEd25519(signer.signPub, built, s.signature), `${s.name}: the signature in the vector does not verify on the server`)
    assert.ok(!verifyEd25519(signer.signPub, `${built}x`, s.signature), `${s.name}: still verifies after the content was changed`)
  }
  // Verification digits step 1: commit value = SHA-256(pp-commit-v1 ...), checked against it when the server presents it
  const ch = VEC.check
  const commit = createHash('sha256')
    .update(commitMessage(ch.request_id, VEC.phone.signPub, VEC.phone.agreePub, ch.phone_nonce))
    .digest('base64')
  assert.equal(commit, ch.phone_commit, 'the commit value differs from the vector')
  // The 6 digits (the server does not compute them, but the test tool safetyDigits must agree with the vector and both ends)
  const d = safetyDigits({
    requestId: ch.request_id,
    phoneSign: VEC.phone.signPub,
    phoneAgree: VEC.phone.agreePub,
    pcSign: VEC.pc.signPub,
    pcAgree: VEC.pc.agreePub,
    phoneNonce: ch.phone_nonce,
    pcNonce: ch.pc_nonce,
  })
  assert.equal(`${d.slice(0, 3)} ${d.slice(3)}`, ch.safety_code)
  // The public and private keys of the vector match (guards against a mistake in the vector itself)
  for (const k of [VEC.pc, VEC.phone]) {
    const priv = createPrivateKey({
      key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(k.signPriv, 'base64')]),
      format: 'der',
      type: 'pkcs8',
    })
    const pub = createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(12).toString('base64')
    assert.equal(pub, k.signPub)
  }
})

// GET /admin/api/audit/admins -> { items: [username...] }, includes deleted admins and cli, not '-'; needs a session
test('LT1-06 GET /admin/api/audit/admins: lists the actors that appear in the audit log (including cli), 401 without login', async () => {
  await addAdmin('lt1alice')
  // Admin now requires two-step verification: adminLogin completes the second step by computing the code from the test secret
  const cookie = await adminLogin(app, 'lt1alice')
  const r = await adminCall(app, 'GET', '/admin/api/audit/admins', { cookie })
  assert.equal(r.status, 200, r.raw)
  assert.ok(Array.isArray(r.body.items))
  assert.ok(r.body.items.includes('lt1alice'), JSON.stringify(r.body))
  assert.ok(r.body.items.includes('cli'), 'an admin created on the command line: the actor cli is there too')
  assert.ok(!r.body.items.includes('-'))
  assert.equal(new Set(r.body.items).size, r.body.items.length, 'no duplicates')
  assert.equal((await adminCall(app, 'GET', '/admin/api/audit/admins')).status, 401)
})
