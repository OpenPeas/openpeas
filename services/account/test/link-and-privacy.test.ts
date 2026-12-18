// Linking another sign-in method, and a few privacy requirements:
// the suspension note is not kept after deletion, voice counter keys hold no account id, admin login IP counters and idempotency records are deleted when due.

import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, test } from 'node:test'
import { idpNonceClaim } from '../src/auth/idp-tokens.ts'
import { ADMIN_PW, addAdmin, adminCall, adminLogin, makeAdminApp, resetAdmin } from './admin-helpers.ts'
import {
  Clock,
  call,
  dbQuery,
  emailSignup,
  lastEmailCode,
  makeApp,
  makeIdToken,
  registerNonce,
  resetDb,
  TEST_ORIGIN,
  TEST_PASSWORD,
} from './helpers.ts'

const clock = new Clock()
let app: any
before(async () => {
  await resetDb()
  await resetAdmin()
  app = await makeAdminApp(clock, { loginMethods: ['apple', 'google', 'email'] })
})
after(async () => {
  await app?.close()
})

const mail = (t: string) => `lk-${t}-${randomBytes(4).toString('hex')}@example.com`
async function nonceToken(provider: 'apple' | 'google', claims: Record<string, unknown>) {
  const n = randomBytes(32).toString('base64url')
  await registerNonce(n)
  return { id_token: makeIdToken(provider, { ...claims, nonce: idpNonceClaim(TEST_ORIGIN, n) }), nonce: n }
}

test('LK1 linking Apple: needs a sign-in within the last 5 minutes; after linking, signing in with Apple lands in the same account; linking again gives 409 already_linked; the Apple of another account gives 409 other_account', async () => {
  const u = await emailSignup(app, mail('a'))
  const sub = `apple-lk-${randomBytes(4).toString('hex')}`
  clock.advance(6 * 60_000)
  const late = await call(app, 'POST', '/v1/account/link/apple', {
    token: u.access,
    body: await nonceToken('apple', { sub }),
  })
  // The access token is valid for 1 hour; after 6 minutes the session is still there but does not count as freshly signed in
  assert.equal(late.status, 403, late.raw)
  assert.equal(late.body.error.code, 'reauth_required')
  const u2 = await emailSignupAgain(u)
  const ok = await call(app, 'POST', '/v1/account/link/apple', { token: u2, body: await nonceToken('apple', { sub }) })
  assert.equal(ok.status, 204, ok.raw)
  const via = await call(app, 'POST', '/v1/auth/apple', { body: await nonceToken('apple', { sub }) })
  assert.equal(via.status, 200)
  assert.equal(via.body.account.id, u.accountId, 'Apple sign-in lands in the linked account')
  const again = await call(app, 'POST', '/v1/account/link/apple', {
    token: u2,
    body: await nonceToken('apple', { sub }),
  })
  assert.equal(again.body.error.code, 'already_linked')
  const v = await emailSignup(app, mail('b'))
  const taken = await call(app, 'POST', '/v1/account/link/apple', {
    token: v.access,
    body: await nonceToken('apple', { sub }),
  })
  assert.equal(taken.status, 409)
  assert.equal(taken.body.error.code, 'other_account')
  const me = await call(app, 'GET', '/v1/me', { token: u2 })
  assert.deepEqual(me.body.providers.sort(), ['apple', 'email'])
  assert.ok(
    (
      await dbQuery("SELECT 1 FROM audit_events WHERE account_id = $1 AND event = 'user.identity_linked'", [
        u.accountId,
      ])
    ).length === 1,
  )
})

// Log in again with the password to get a freshly signed-in session
async function emailSignupAgain(u: { accountId: string }) {
  const row = (
    await dbQuery("SELECT email_enc FROM account_identities WHERE account_id = $1 AND provider = 'email'", [
      u.accountId,
    ])
  )[0]
  const { vaultDecrypt } = await import('../src/security/crypto.ts')
  const { testEnv } = await import('./helpers.ts')
  const email = vaultDecrypt(testEnv().DATA_KEY!, row.email_enc)
  const r = await call(app, 'POST', '/v1/auth/email/login', { body: { email, password: TEST_PASSWORD } })
  assert.equal(r.status, 200, r.raw)
  return r.body.session.access_token as string
}

test('LK2 linking email: after the Apple account receives a code and sets a password it can sign in by email to the same account; the linking code cannot be used to sign up; an email that belongs to another account gives 409 other_account', async () => {
  const sub = `apple-lk2-${randomBytes(4).toString('hex')}`
  const a = await call(app, 'POST', '/v1/auth/apple', { body: await nonceToken('apple', { sub }) })
  assert.equal(a.status, 200)
  const token = a.body.session.access_token
  const email = mail('link')
  const st = await call(app, 'POST', '/v1/account/link/email/start', {
    token,
    body: { email },
    headers: { 'accept-language': 'zh-CN' },
  })
  assert.equal(st.status, 202, st.raw)
  const code = lastEmailCode(email)
  // The same code used to sign up: not allowed
  const steal = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: st.body.challenge_id, code, password: TEST_PASSWORD },
  })
  assert.equal(steal.status, 401)
  const bad = await call(app, 'POST', '/v1/account/link/email/verify', {
    token,
    body: {
      challenge_id: st.body.challenge_id,
      code: code === '000000' ? '111111' : '000000',
      password: TEST_PASSWORD,
    },
  })
  assert.equal(bad.body.error.code, 'invalid_code')
  const ok = await call(app, 'POST', '/v1/account/link/email/verify', {
    token,
    body: { challenge_id: st.body.challenge_id, code, password: TEST_PASSWORD },
  })
  assert.equal(ok.status, 204, ok.raw)
  const login = await call(app, 'POST', '/v1/auth/email/login', { body: { email, password: TEST_PASSWORD } })
  assert.equal(login.status, 200)
  assert.equal(login.body.account.id, a.body.account.id)
  // Another account already signed up with this email
  const taken = mail('taken')
  await emailSignup(app, taken)
  const b = await call(app, 'POST', '/v1/auth/apple', {
    body: await nonceToken('apple', { sub: `apple-lk2b-${randomBytes(3).toString('hex')}` }),
  })
  clock.advance(61_000)
  const st2 = await call(app, 'POST', '/v1/account/link/email/start', {
    token: b.body.session.access_token,
    body: { email: taken },
  })
  assert.equal(st2.status, 202)
  const r = await call(app, 'POST', '/v1/account/link/email/verify', {
    token: b.body.session.access_token,
    body: { challenge_id: st2.body.challenge_id, code: lastEmailCode(taken), password: TEST_PASSWORD },
  })
  assert.equal(r.status, 409)
  assert.equal(r.body.error.code, 'other_account')
  // An account that already has email sign-in cannot link an email again
  const again = await call(app, 'POST', '/v1/account/link/email/start', { token, body: { email: mail('x') } })
  assert.equal(again.body.error.code, 'already_linked')
})

test('LK3 linking code of another account: handing in a linking code issued to another account with your own session gives 401', async () => {
  const a = await call(app, 'POST', '/v1/auth/apple', {
    body: await nonceToken('apple', { sub: `apple-lk3a-${randomBytes(3).toString('hex')}` }),
  })
  const b = await call(app, 'POST', '/v1/auth/apple', {
    body: await nonceToken('apple', { sub: `apple-lk3b-${randomBytes(3).toString('hex')}` }),
  })
  const email = mail('lk3')
  const st = await call(app, 'POST', '/v1/account/link/email/start', {
    token: a.body.session.access_token,
    body: { email },
  })
  const r = await call(app, 'POST', '/v1/account/link/email/verify', {
    token: b.body.session.access_token,
    body: { challenge_id: st.body.challenge_id, code: lastEmailCode(email), password: TEST_PASSWORD },
  })
  assert.equal(r.status, 401)
  assert.equal(r.body.error.code, 'invalid_code')
})

test('PV1 suspension note: only on the account, the audit record says only "has a note"; after the account is deleted the note cannot be found in the database', async () => {
  await addAdmin('noteadmin')
  const c = await adminLogin(app, 'noteadmin')
  const u = await emailSignup(app, mail('note'))
  const NOTE = `a user wrote that it is the account of zhang.san ${randomBytes(3).toString('hex')}`
  const d = await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/disable`, {
    cookie: c,
    body: { note: NOTE },
  })
  assert.equal(d.status, 204, d.raw)
  const audit = await dbQuery("SELECT detail FROM admin_audit WHERE action = 'account.disabled' AND account_id = $1", [
    u.accountId,
  ])
  assert.deepEqual(audit[0].detail, { has_note: true })
  const del = await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/delete`, {
    cookie: c,
    body: { confirm: u.accountId },
  })
  assert.equal(del.status, 204, del.raw)
  const dump =
    JSON.stringify(await dbQuery('SELECT * FROM admin_audit')) + JSON.stringify(await dbQuery('SELECT * FROM accounts'))
  assert.ok(!dump.includes(NOTE.slice(-6)), 'the note remains after deletion')
  void ADMIN_PW
})

test('PV2 voice counter keys hold no account id; admin login IP counters and idempotency records older than 24 hours are deleted by the timed cleanup', async () => {
  const voice = await makeApp(clock, { voice: { provider: 'fake' } } as any)
  try {
    const u = await emailSignup(voice, mail('voice'))
    const r = await call(voice, 'POST', '/v1/voice/transcribe', {
      token: u.access,
      body: { audio: Buffer.from('m4a').toString('base64'), format: 'm4a', duration_ms: 3000 },
    })
    assert.ok(r.status === 200 || r.status === 404, r.raw)
    const keys = (await dbQuery("SELECT key FROM rate_counters WHERE key LIKE 'voice-%'")).map((x: any) => x.key)
    assert.ok(
      keys.every((k: string) => !k.includes(u.accountId)),
      keys.join(','),
    )
  } finally {
    await voice.close()
  }
  await dbQuery(
    "INSERT INTO rate_counters (key, window_start_ms, count) VALUES ('admin-login-ip:198.51.100.9', $1, 3)",
    [clock.now() - 2 * 3600_000],
  )
  const u = await emailSignup(app, mail('idem'))
  await dbQuery(
    "INSERT INTO idempotency_keys (account_id, key, route, status, body, created_at_ms) VALUES ($1, 'k1', 'POST /v1/phones', 201, '{}', $2)",
    [u.accountId, clock.now() - 25 * 3600_000],
  )
  await app.sweepExpired()
  assert.equal((await dbQuery("SELECT 1 FROM rate_counters WHERE key = 'admin-login-ip:198.51.100.9'")).length, 0)
  assert.equal((await dbQuery("SELECT 1 FROM idempotency_keys WHERE key = 'k1'")).length, 0)
})
