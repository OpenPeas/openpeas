// Group L: human login (matches test matrix 4.2).

import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { after, before, test } from 'node:test'
import {
  Clock,
  call,
  dbQuery,
  emailLogin,
  emailSignup,
  idpPrivateKey,
  lastEmailCode,
  makeApp,
  makeIdToken,
  resetDb,
  TEST_PASSWORD,
} from './helpers.ts'

const clock = new Clock()
let app: any

before(async () => {
  await resetDb()
  // Apple and Google sign-in are verified only when enabled in LOGIN_METHODS (BE-09)
  app = await makeApp(clock, { loginMethods: ['apple', 'google', 'email'] })
})
after(async () => {
  await app?.close()
})

test('L1 sign-up: the right code plus an acceptable password creates the account and logs in, returning the session and the account', async () => {
  const start = await call(app, 'POST', '/v1/auth/email/start', { body: { email: 'l1@example.com' } })
  assert.equal(start.status, 202)
  assert.ok(start.body.challenge_id)
  const code = lastEmailCode('l1@example.com')
  assert.match(code, /^\d{6}$/)
  const v = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: start.body.challenge_id, code, password: TEST_PASSWORD },
  })
  assert.equal(v.status, 200)
  assert.ok(v.body.session.access_token)
  assert.ok(v.body.session.refresh_token)
  assert.ok(v.body.session.access_expires_at)
  assert.ok(v.body.account.id)
})

test('L2 sign-up code: after 5 wrong attempts the challenge is void, even the right code does not work', async () => {
  const start = await call(app, 'POST', '/v1/auth/email/start', { body: { email: 'l2@example.com' } })
  const good = lastEmailCode('l2@example.com')
  const wrong = good === '000000' ? '111111' : '000000'
  for (let i = 0; i < 5; i++) {
    const r = await call(app, 'POST', '/v1/auth/email/verify', {
      body: { challenge_id: start.body.challenge_id, code: wrong, password: TEST_PASSWORD },
    })
    assert.equal(r.status, 401)
    assert.equal(r.body.error.code, 'invalid_code')
  }
  const after5 = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: start.body.challenge_id, code: good, password: TEST_PASSWORD },
  })
  assert.equal(after5.status, 410)
  assert.equal(after5.body.error.code, 'expired')
})

test('L3 sign-up code: expires after 10 minutes', async () => {
  const start = await call(app, 'POST', '/v1/auth/email/start', { body: { email: 'l3@example.com' } })
  const code = lastEmailCode('l3@example.com')
  clock.advance(10 * 60 * 1000 + 1000)
  const r = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: start.body.challenge_id, code, password: TEST_PASSWORD },
  })
  assert.equal(r.status, 410)
  assert.equal(r.body.error.code, 'expired')
  clock.advance(-(10 * 60 * 1000 + 1000))
})

test('L4 sending a code: an existing and a non-existing email return the same structure (anti-enumeration)', async () => {
  await emailLogin(app, 'l4-exists@example.com')
  clock.advance(60 * 1000) // two code requests for the same email must be at least 60 seconds apart (BE-02)
  const known = await call(app, 'POST', '/v1/auth/email/start', { body: { email: 'l4-exists@example.com' } })
  const unknown = await call(app, 'POST', '/v1/auth/email/start', { body: { email: 'l4-nobody@example.com' } })
  assert.equal(known.status, unknown.status)
  assert.deepEqual(Object.keys(known.body).sort(), Object.keys(unknown.body).sort())
})

test('L5 sending a code: more than 5 per hour for the same email returns 429', async () => {
  let last: any
  for (let i = 0; i < 6; i++) {
    last = await call(app, 'POST', '/v1/auth/email/start', { body: { email: 'l5@example.com' } })
  }
  assert.equal(last.status, 429)
  assert.equal(last.body.error.code, 'rate_limited')
})

test('L6 Apple login: a valid token passes; a wrong signature, expiry or wrong audience are all refused', async () => {
  const good = makeIdToken('apple', { sub: 'apple-sub-1', email: 'apple1@example.com', email_verified: 'true' })
  const ok = await call(app, 'POST', '/v1/auth/apple', { body: { id_token: good } })
  assert.equal(ok.status, 200)
  assert.ok(ok.body.session.access_token)

  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
  const badSig = makeIdToken('apple', { sub: 'apple-sub-2' }, { priv: other })
  assert.equal((await call(app, 'POST', '/v1/auth/apple', { body: { id_token: badSig } })).status, 401)

  const expired = makeIdToken('apple', { sub: 'apple-sub-3', exp: Math.floor(Date.now() / 1000) - 60 })
  assert.equal((await call(app, 'POST', '/v1/auth/apple', { body: { id_token: expired } })).status, 401)

  const wrongAud = makeIdToken('apple', { sub: 'apple-sub-4', aud: 'com.someone.else' })
  assert.equal((await call(app, 'POST', '/v1/auth/apple', { body: { id_token: wrongAud } })).status, 401)
})

test('L7 Google login: a valid token passes; a wrong issuer is refused', async () => {
  const good = makeIdToken('google', { sub: 'google-sub-1', email: 'google1@example.com', email_verified: true })
  const ok = await call(app, 'POST', '/v1/auth/google', { body: { id_token: good } })
  assert.equal(ok.status, 200)

  const wrongIss = makeIdToken('google', { sub: 'google-sub-2', iss: 'https://evil.example' })
  assert.equal((await call(app, 'POST', '/v1/auth/google', { body: { id_token: wrongIss } })).status, 401)
})

test('L8 the same email logging in two ways merges into the same account', async () => {
  // Only a trusted Google email (@gmail.com or with hd) merges automatically (BE-09)
  const g = makeIdToken('google', { sub: 'google-merge-1', email: 'merge@gmail.com', email_verified: true })
  const viaGoogle = await call(app, 'POST', '/v1/auth/google', { body: { id_token: g } })
  const viaEmail = await emailLogin(app, 'merge@gmail.com')
  assert.equal(viaGoogle.body.account.id, viaEmail.accountId)
})

test('L8b a hidden email (Apple private relay) does not merge automatically', async () => {
  const hidden = makeIdToken('apple', {
    sub: 'apple-hidden-1',
    email: 'abc123@privaterelay.appleid.com',
    email_verified: 'true',
    is_private_email: 'true',
  })
  const viaApple = await call(app, 'POST', '/v1/auth/apple', { body: { id_token: hidden } })
  const viaEmail = await emailLogin(app, 'abc123@privaterelay.appleid.com')
  assert.notEqual(viaApple.body.account.id, viaEmail.accountId)
})

test('L9 session refresh: an old refresh token can be used only once; using the old one again voids the whole session chain', async () => {
  const login = await emailLogin(app, 'l9@example.com')
  const r1 = await call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: login.refresh } })
  assert.equal(r1.status, 200)
  const newRefresh = r1.body.session.refresh_token
  assert.notEqual(newRefresh, login.refresh)

  const reuse = await call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: login.refresh } })
  assert.equal(reuse.status, 401)

  // Theft detection: after the old token is used again the new one must be invalid too
  const r2 = await call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: newRefresh } })
  assert.equal(r2.status, 401)
})

test('L10 the database stores only the hash of session tokens, no plain text can be found', async () => {
  const login = await emailLogin(app, 'l10@example.com')
  const rows = await dbQuery('SELECT * FROM sessions')
  const dump = JSON.stringify(rows)
  assert.ok(!dump.includes(login.access), 'the database must not hold the plain access token')
  assert.ok(!dump.includes(login.refresh), 'the database must not hold the plain refresh token')
})

test('L11 after logout the access token is invalid at once', async () => {
  const login = await emailLogin(app, 'l11@example.com')
  const before = await call(app, 'GET', '/v1/me', { token: login.access })
  assert.equal(before.status, 200)
  const out = await call(app, 'POST', '/v1/auth/logout', { token: login.access })
  assert.equal(out.status, 204)
  const after = await call(app, 'GET', '/v1/me', { token: login.access })
  assert.equal(after.status, 401)
})

// ---------- Email and password ----------

const login = (email: string, password: string, ip?: string) =>
  call(app, 'POST', '/v1/auth/email/login', {
    body: { email, password },
    ...(ip ? { headers: { 'x-forwarded-for': ip } } : {}),
  })

test('L12 after sign-up, email and password alone are enough to log in, no more codes; email case does not matter', async () => {
  const a = await emailSignup(app, 'l12@example.com', 'correct horse battery')
  const before = (await dbQuery('SELECT count(*)::int AS n FROM email_challenges')).at(0).n
  const r = await login('L12@Example.com', 'correct horse battery')
  assert.equal(r.status, 200)
  assert.equal(r.body.account.id, a.accountId)
  assert.ok(r.body.session.refresh_token)
  const after = (await dbQuery('SELECT count(*)::int AS n FROM email_challenges')).at(0).n
  assert.equal(after, before, 'logging in sends no code')
  // The first login is still valid (logging in does not push out other phones)
  assert.equal((await call(app, 'GET', '/v1/me', { token: a.access })).status, 200)
})

test('L13 wrong password, email not registered, signed in only with Google: always 401 invalid_credentials, no way to tell them apart', async () => {
  await emailSignup(app, 'l13@example.com')
  const g = makeIdToken('google', { sub: 'google-l13', email: 'l13-google@example.com', email_verified: true })
  await call(app, 'POST', '/v1/auth/google', { body: { id_token: g } })
  const wrong = await login('l13@example.com', 'not-the-password', '10.0.13.1')
  const nobody = await login('l13-nobody@example.com', 'whatever-password', '10.0.13.2')
  const googleOnly = await login('l13-google@example.com', 'whatever-password', '10.0.13.3')
  for (const r of [wrong, nobody, googleOnly]) {
    assert.equal(r.status, 401)
    assert.equal(r.body.error.code, 'invalid_credentials')
    assert.equal(r.body.error.message, 'Wrong email or password')
  }
})

test('L14 5 wrong attempts on the same email require waiting 1 minute, even the right password is refused for now; it logs in after the time passes (BE-05)', async () => {
  await emailSignup(app, 'l14@example.com')
  for (let i = 0; i < 5; i++)
    assert.equal((await login('l14@example.com', `wrong-${i}-password`, `10.0.14.${i}`)).status, 401)
  const locked = await login('l14@example.com', TEST_PASSWORD, '10.0.14.99')
  assert.equal(locked.status, 429)
  assert.equal(locked.body.error.code, 'rate_limited')
  // Other emails are unaffected
  await emailSignup(app, 'l14-other@example.com')
  assert.equal((await login('l14-other@example.com', TEST_PASSWORD, '10.0.14.98')).status, 200)
  clock.advance(60 * 1000 + 1000)
  assert.equal((await login('l14@example.com', TEST_PASSWORD, '10.0.14.97')).status, 200)
  clock.advance(-(60 * 1000 + 1000)) // wind back: the Apple and Google tokens later are signed with real time
})

test('L15 after 20 attempts per minute from the same IP, even another email has to wait (BE-05)', async () => {
  const ip = '10.0.15.1'
  for (let i = 0; i < 20; i++) assert.equal((await login(`l15-${i}@example.com`, 'some-password', ip)).status, 401)
  await emailSignup(app, 'l15-real@example.com')
  const r = await login('l15-real@example.com', TEST_PASSWORD, ip)
  assert.equal(r.status, 429)
})

test('L16 password too short or too common: verify returns 422 weak_password, the challenge is not voided, another password with the same code passes', async () => {
  const email = 'l16@example.com'
  const start = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  const code = lastEmailCode(email)
  const short = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: start.body.challenge_id, code, password: 'abc123' },
  })
  assert.equal(short.status, 422)
  assert.equal(short.body.error.code, 'weak_password')
  assert.equal(short.body.reason, 'too_short')
  const common = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: start.body.challenge_id, code, password: 'Password123' },
  })
  assert.equal(common.body.reason, 'too_common')
  const ok = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: start.body.challenge_id, code, password: '这是一个中文密码' }, // zh-ok a non-ASCII (Chinese) password is accepted
  })
  assert.equal(ok.status, 200)
  // The same code cannot be used again
  const again = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: start.body.challenge_id, code, password: '这是一个中文密码' }, // zh-ok a non-ASCII (Chinese) password is accepted
  })
  assert.equal(again.status, 401)
})

test('L17 password/check: ask whether the password is acceptable before sending a code', async () => {
  assert.equal(
    (await call(app, 'POST', '/v1/auth/password/check', { body: { password: 'good-enough-pw' } })).status,
    204,
  )
  const r = await call(app, 'POST', '/v1/auth/password/check', { body: { password: '12345678' } })
  assert.equal(r.status, 422)
  assert.equal(r.body.reason, 'too_common')
  assert.equal(
    (await call(app, 'POST', '/v1/auth/password/check', { body: { password: 'aaaaaaaaaa' } })).body.reason,
    'too_common',
  )
  assert.equal(
    (await call(app, 'POST', '/v1/auth/password/check', { body: { password: 'x'.repeat(129) } })).body.reason,
    'too_long',
  )
})

test('L18 forgot password (get a code again with a registered email and set a password): the password is replaced, all earlier logins are void, the account is unchanged', async () => {
  const email = 'l18@example.com'
  const phone1 = await emailSignup(app, email, 'first-password-1')
  const phone2 = await emailLogin(app, email, 'first-password-1')
  clock.advance(60 * 1000) // two code requests for the same email must be at least 60 seconds apart (BE-02)
  const start = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  const outbox = lastEmailCode(email)
  const reset = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: start.body.challenge_id, code: outbox, password: 'second-password-2' },
  })
  assert.equal(reset.status, 200)
  assert.equal(reset.body.account.id, phone1.accountId)
  for (const p of [phone1, phone2]) {
    assert.equal((await call(app, 'GET', '/v1/me', { token: p.access })).status, 401, 'other phones are logged out')
    assert.equal(
      (await call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: p.refresh } })).status,
      401,
      'refresh does not work either',
    )
  }
  assert.equal((await call(app, 'GET', '/v1/me', { token: reset.body.session.access_token })).status, 200)
  assert.equal((await login(email, 'first-password-1', '10.0.18.1')).status, 401)
  assert.equal((await login(email, 'second-password-2', '10.0.18.2')).status, 200)
})

test('L19 change password: needs the old password; afterwards this device works as usual, other logins are void', async () => {
  const email = 'l19@example.com'
  const me = await emailSignup(app, email, 'old-password-19')
  const other = await emailLogin(app, email, 'old-password-19')
  const wrong = await call(app, 'POST', '/v1/auth/password', {
    token: me.access,
    body: { current_password: 'nope-nope-nope', new_password: 'new-password-19' },
  })
  assert.equal(wrong.status, 401)
  assert.equal(wrong.body.error.code, 'invalid_credentials')
  const weak = await call(app, 'POST', '/v1/auth/password', {
    token: me.access,
    body: { current_password: 'old-password-19', new_password: 'short' },
  })
  assert.equal(weak.status, 422)
  const ok = await call(app, 'POST', '/v1/auth/password', {
    token: me.access,
    body: { current_password: 'old-password-19', new_password: 'new-password-19' },
  })
  assert.equal(ok.status, 204)
  assert.equal((await call(app, 'GET', '/v1/me', { token: me.access })).status, 200, 'the device that changed the password works as usual')
  assert.equal(
    (await call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: me.refresh } })).status,
    200,
    'this one can still renew',
  )
  assert.equal((await call(app, 'GET', '/v1/me', { token: other.access })).status, 401, 'other phones are logged out')
  assert.equal((await login(email, 'old-password-19', '10.0.19.1')).status, 401)
  assert.equal((await login(email, 'new-password-19', '10.0.19.2')).status, 200)
})

test('L20 an account that signs in only with Google changes the password: 409', async () => {
  const g = makeIdToken('google', { sub: 'google-l20', email: 'l20@example.com', email_verified: true })
  const r = await call(app, 'POST', '/v1/auth/google', { body: { id_token: g } })
  const c = await call(app, 'POST', '/v1/auth/password', {
    token: r.body.session.access_token,
    body: { current_password: 'whatever-1', new_password: 'whatever-2' },
  })
  assert.equal(c.status, 409)
})

test('L21 a Google user signs up with the same email: merges into the same account, does not push out the Google login', async () => {
  // Only a Google email with hd (a business domain) merges automatically (BE-09)
  const g = makeIdToken('google', {
    sub: 'google-l21',
    email: 'l21@example.com',
    email_verified: true,
    hd: 'example.com',
  })
  const viaGoogle = await call(app, 'POST', '/v1/auth/google', { body: { id_token: g } })
  const viaEmail = await emailSignup(app, 'l21@example.com')
  assert.equal(viaEmail.accountId, viaGoogle.body.account.id)
  assert.equal((await call(app, 'GET', '/v1/me', { token: viaGoogle.body.session.access_token })).status, 200)
})

test('L22 mail: an unregistered address gets sign-up wording, a registered one gets reset wording (the API response is the same)', async () => {
  await call(app, 'POST', '/v1/auth/email/start', { body: { email: 'l22@example.com' } })
  await emailSignup(app, 'l22-has@example.com')
  clock.advance(60 * 1000) // two code requests for the same email must be at least 60 seconds apart (BE-02)
  await call(app, 'POST', '/v1/auth/email/start', { body: { email: 'l22-has@example.com' } })
  const { readFileSync } = await import('node:fs')
  const mails = readFileSync(process.env.EMAIL_OUTBOX!, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  const last = (to: string) => mails.filter((m) => m.to === to).at(-1)
  assert.equal(last('l22@example.com').kind, 'signup')
  assert.equal(last('l22-has@example.com').kind, 'reset')
})

test('L23 the database holds only the scrypt result, no plain password', async () => {
  await emailSignup(app, 'l23@example.com', 'plain-text-never-stored')
  const dump = JSON.stringify(await dbQuery('SELECT * FROM account_identities'))
  assert.ok(!dump.includes('plain-text-never-stored'))
  assert.match(dump, /scrypt\$15\$8\$1\$/)
})
