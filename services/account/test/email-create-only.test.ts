// Registering on the new server when moving: only a new account is created; if the email already has an account it returns 409 and does not reset (api-account.md 3.3).
// It used to change the password of the existing account, revoke sessions and remove all phones as soon as the code was right, so the phone could only afterwards say "already have an account".
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, test } from 'node:test'
import {
  Clock,
  call,
  dbQuery,
  emailSignup,
  lastEmailCode,
  makeApp,
  registerPhone,
  resetDb,
  TEST_PASSWORD,
} from './helpers.ts'

const clock = new Clock(Date.UTC(2026, 11, 15, 12, 0, 0))
let app: Awaited<ReturnType<typeof makeApp>>
before(async () => {
  await resetDb()
  app = await makeApp(clock)
})
after(async () => {
  await app?.close()
})

const verify = async (email: string, password: string, more: Record<string, unknown> = {}) => {
  const start = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  assert.equal(start.status, 202, start.raw)
  return call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: start.body.challenge_id, code: lastEmailCode(email), password, ...more },
  })
}

test('MV-01 create_only: an email that already has an account returns 409 account_exists, password, sessions and phones are untouched; the code is used up', async () => {
  clock.advance(120_000)
  const email = `has-${randomBytes(3).toString('hex')}@gmail.com`
  const a = await emailSignup(app, email)
  const phone = await registerPhone(app, a.access, 'Original phone')
  const pwBefore = (
    await dbQuery<{ password_hash: string }>(
      "SELECT password_hash FROM account_identities WHERE provider = 'email' AND account_id = $1",
      [a.accountId],
    )
  )[0].password_hash
  clock.advance(120_000)
  const start = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  const body = {
    challenge_id: start.body.challenge_id,
    code: lastEmailCode(email),
    password: 'another-password-9',
    create_only: true,
  }
  const r = await call(app, 'POST', '/v1/auth/email/verify', { body })
  assert.equal(r.status, 409, r.raw)
  assert.equal(r.body.error.code, 'account_exists')
  const pwAfter = (
    await dbQuery<{ password_hash: string }>(
      "SELECT password_hash FROM account_identities WHERE provider = 'email' AND account_id = $1",
      [a.accountId],
    )
  )[0].password_hash
  assert.equal(pwAfter, pwBefore, 'the password is unchanged')
  assert.equal(
    (await call(app, 'GET', '/v1/devices', { headers: { authorization: `Bearer ${a.access}` } })).status,
    200,
    'the original session still works',
  )
  assert.equal(
    (await dbQuery<{ status: string }>('SELECT status FROM devices WHERE id = $1', [phone.id]))[0].status,
    'active',
    'the original phone is still in the account',
  )
  assert.equal(
    (await call(app, 'POST', '/v1/auth/email/login', { body: { email, password: TEST_PASSWORD } })).status,
    200,
    'the original password still logs in',
  )
  // The same code cannot be used again to reset
  assert.equal(
    (await call(app, 'POST', '/v1/auth/email/verify', { body: { ...body, create_only: false } })).status,
    401,
  )
})

test('MV-02 create_only: an email without an account creates a new account as usual; the old path without create_only (forgot-password reset) is unchanged', async () => {
  clock.advance(120_000)
  const fresh = `new-${randomBytes(3).toString('hex')}@gmail.com`
  const r = await verify(fresh, TEST_PASSWORD, { create_only: true })
  assert.equal(r.status, 200, r.raw)
  assert.ok(r.body.account.id)
  clock.advance(120_000)
  const reset = await verify(fresh, 'reset-password-7')
  assert.equal(reset.status, 200, reset.raw)
  assert.equal(reset.body.account.id, r.body.account.id)
  // create_only accepts only a boolean
  clock.advance(120_000)
  assert.equal((await verify(fresh, TEST_PASSWORD, { create_only: 'yes' })).status, 400)
})
