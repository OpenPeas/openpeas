// A few places where only the status code was compared; now the error code written in the docs is compared too.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { addAdmin, adminCall, adminLogin, makeAdminApp, resetAdmin } from './admin-helpers.ts'
import { Clock, call, emailSignup, makeIdToken, resetDb } from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeAdminApp>>
let cookie: string

before(async () => {
  await resetDb()
  await resetAdmin()
  app = await makeAdminApp(clock, { loginMethods: ['google', 'email'] })
  await addAdmin('codes')
  cookie = await adminLogin(app, 'codes')
})
after(async () => {
  await app?.close()
})

test('LT1-C1 changing the password of an account that signs in only with Google: 409 conflict', async () => {
  const g = makeIdToken('google', { sub: 'lt1-c1', email: 'lt1-c1@gmail.com', email_verified: true })
  const r = await call(app, 'POST', '/v1/auth/google', { body: { id_token: g } })
  assert.equal(r.status, 200, r.raw)
  const pw = await call(app, 'POST', '/v1/auth/password', {
    token: r.body.session.access_token,
    body: { current_password: 'x', new_password: 'brand-new-pass-1' },
  })
  assert.equal(pw.status, 409, pw.raw)
  assert.equal(pw.body.error.code, 'conflict')
})

test('LT1-C2 admin: suspending again is 409 conflict, restoring one that is not suspended is 409 conflict; a missing cross-site header is 403 forbidden', async () => {
  const u = await emailSignup(app, 'lt1-c2@example.com')
  assert.equal(
    (await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/enable`, { cookie })).body.error.code,
    'conflict',
  )
  assert.equal(
    (await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/disable`, { cookie, body: {} })).status,
    204,
  )
  const again = await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/disable`, { cookie, body: {} })
  assert.equal(again.status, 409)
  assert.equal(again.body.error.code, 'conflict')
  const csrf = await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/enable`, { cookie, csrf: null })
  assert.equal(csrf.status, 403)
  assert.equal(csrf.body.error.code, 'forbidden')
  assert.equal((await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/enable`, { cookie })).status, 204)
})

test('LT1-C3 admin changing the password with a wrong old password: 401 invalid_credentials', async () => {
  const r = await adminCall(app, 'POST', '/admin/api/password', {
    cookie,
    body: { old_password: 'not-the-password-0', new_password: 'another-pass-01234' },
  })
  assert.equal(r.status, 401, r.raw)
  assert.equal(r.body.error.code, 'invalid_credentials')
})

// The error log of a 500 does not record err.message (a PostgreSQL error may carry parameter values), only the error name, SQLSTATE and the error position
test('LT1-Q1 internal error: returns 500 internal with only request_id; the log has the SQLSTATE and not the original PostgreSQL error text', async () => {
  const { makeApp } = await import('./helpers.ts')
  const { dbQuery } = await import('./helpers.ts')
  const logs: string[] = []
  const a = await makeApp(clock, { logSink: (l: string) => logs.push(l) } as any)
  await dbQuery('ALTER TABLE idp_nonces RENAME TO idp_nonces_lt1_q1')
  try {
    const r = await call(a, 'POST', '/v1/auth/nonce')
    assert.equal(r.status, 500, r.raw)
    assert.equal(r.body.error.code, 'internal')
    const line = logs.find((l) => l.includes('Internal error'))
    assert.ok(line, 'an internal error must be logged')
    assert.match(line, /42P01/, 'the SQLSTATE was logged (relation does not exist)')
    assert.ok(!/does not exist|idp_nonces/.test(line), `the log must not hold the original error text: ${line}`)
  } finally {
    await dbQuery('ALTER TABLE idp_nonces_lt1_q1 RENAME TO idp_nonces')
    await a.close()
  }
})
