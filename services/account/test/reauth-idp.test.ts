// Re-confirming the user with Apple or Google (api_version 9).
// Before, the phone signed in again with Apple / Google before account deletion (POST /v1/auth/apple), and picking the wrong Apple / Google account made the server create a new account first (phone test SS-6).
// This endpoint only confirms and never creates: if it is not a login method of this account it returns 409 other_account and writes nothing; if it is, the session counts as freshly signed in and deletion can continue.

import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, test } from 'node:test'
import { idpNonceClaim } from '../src/auth/idp-tokens.ts'
import { Clock, call, dbQuery, makeApp, makeIdToken, registerNonce, resetDb, TEST_ORIGIN } from './helpers.ts'

const clock = new Clock()
let app: any
before(async () => {
  await resetDb()
  app = await makeApp(clock, { loginMethods: ['apple', 'google', 'email'] })
})
after(async () => {
  await app?.close()
})

async function nonceToken(provider: 'apple' | 'google', claims: Record<string, unknown>) {
  const n = randomBytes(32).toString('base64url')
  await registerNonce(n)
  // The test clock moves forward, so the credential’s issue and expiry times follow it (by default real time is used and it would expire after 10 minutes)
  const iat = Math.floor(clock.now() / 1000)
  return {
    id_token: makeIdToken(provider, { iat, exp: iat + 600, ...claims, nonce: idpNonceClaim(TEST_ORIGIN, n) }),
    nonce: n,
  }
}
const sub = (p: string) => `${p}-ra-${randomBytes(4).toString('hex')}`
const accounts = async () => Number((await dbQuery('SELECT count(*)::int AS n FROM accounts'))[0].n)

async function providerUser(provider: 'apple' | 'google') {
  const s = sub(provider)
  const r = await call(app, 'POST', `/v1/auth/${provider}`, { body: await nonceToken(provider, { sub: s }) })
  assert.equal(r.status, 200, r.raw)
  return {
    sub: s,
    accountId: r.body.account.id as string,
    access: r.body.session.access_token as string,
    refresh: r.body.session.refresh_token as string,
  }
}

for (const provider of ['apple', 'google'] as const) {
  test(`RA1 ${provider}: after 5 minutes deletion needs re-confirmation; confirming with another ${provider} account gives 409 other_account and creates no account; confirming with the right one allows deletion`, async () => {
    const u = await providerUser(provider)
    clock.advance(6 * 60_000)
    const late = await call(app, 'POST', '/v1/account/delete', { token: u.access, body: { confirm: 'DELETE' } })
    assert.equal(late.status, 403, late.raw)
    assert.equal(late.body.error.code, 'reauth_required')

    const before = await accounts()
    const other = sub(provider)
    const wrong = await call(app, 'POST', `/v1/account/reauth/${provider}`, {
      token: u.access,
      body: await nonceToken(provider, { sub: other, email: `${other}@gmail.com`, email_verified: true }),
    })
    assert.equal(wrong.status, 409, wrong.raw)
    assert.equal(wrong.body.error.code, 'other_account')
    assert.equal(await accounts(), before, 'confirming with another account created a new account')
    assert.equal((await dbQuery('SELECT 1 FROM account_identities WHERE subject = $1', [other])).length, 0)
    const still = await call(app, 'POST', '/v1/account/delete', { token: u.access, body: { confirm: 'DELETE' } })
    assert.equal(still.body.error.code, 'reauth_required', 'confirmation failed, must not count as a fresh sign-in')

    const ok = await call(app, 'POST', `/v1/account/reauth/${provider}`, {
      token: u.access,
      body: await nonceToken(provider, { sub: u.sub }),
    })
    assert.equal(ok.status, 204, ok.raw)
    const del = await call(app, 'POST', '/v1/account/delete', { token: u.access, body: { confirm: 'DELETE' } })
    assert.equal(del.status, 204, del.raw)
  })
}

test('RA2 after confirmation a rotated token still counts as freshly signed in (the sign-in time of the whole refresh chain changes together)', async () => {
  const u = await providerUser('apple')
  clock.advance(10 * 60_000)
  const ok = await call(app, 'POST', '/v1/account/reauth/apple', {
    token: u.access,
    body: await nonceToken('apple', { sub: u.sub }),
  })
  assert.equal(ok.status, 204, ok.raw)
  const r = await call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: u.refresh } })
  assert.equal(r.status, 200, r.raw)
  const del = await call(app, 'POST', '/v1/account/delete', {
    token: r.body.access_token ?? r.body.session?.access_token,
    body: { confirm: 'DELETE' },
  })
  assert.equal(del.status, 204, del.raw)
})

test('RA3 bad credential: a mismatched or reused nonce gives 401 invalid_credentials (not a dead session); no session gives 401 unauthenticated', async () => {
  const u = await providerUser('google')
  const n = randomBytes(32).toString('base64url')
  await registerNonce(n)
  const mismatch = await call(app, 'POST', '/v1/account/reauth/google', {
    token: u.access,
    body: {
      id_token: makeIdToken('google', {
        iat: Math.floor(clock.now() / 1000),
        exp: Math.floor(clock.now() / 1000) + 600,
        sub: u.sub,
        nonce: idpNonceClaim(TEST_ORIGIN, 'x'.repeat(43)),
      }),
      nonce: n,
    },
  })
  assert.equal(mismatch.status, 401)
  assert.equal(mismatch.body.error.code, 'invalid_credentials')
  const once = await nonceToken('google', { sub: u.sub })
  assert.equal((await call(app, 'POST', '/v1/account/reauth/google', { token: u.access, body: once })).status, 204)
  const reused = await call(app, 'POST', '/v1/account/reauth/google', { token: u.access, body: once })
  assert.equal(reused.status, 401)
  assert.equal(reused.body.error.code, 'invalid_credentials')
  const anon = await call(app, 'POST', '/v1/account/reauth/google', {
    body: await nonceToken('google', { sub: u.sub }),
  })
  assert.equal(anon.status, 401)
  assert.equal(anon.body.error.code, 'unauthenticated')
})

test('RA4 a Google account confirming with Apple (the account has no Apple login) gives 409 other_account and creates no account', async () => {
  const u = await providerUser('google')
  const before = await accounts()
  const r = await call(app, 'POST', '/v1/account/reauth/apple', {
    token: u.access,
    body: await nonceToken('apple', { sub: u.sub }),
  })
  assert.equal(r.status, 409, r.raw)
  assert.equal(r.body.error.code, 'other_account')
  assert.equal(await accounts(), before)
})
