// BE-53: disabling an account (APB1).
// At the moment of disabling: all sessions are revoked and devices disconnected at once, keys and pairings kept; login, refresh, credential issuing and device-signed requests all return 403 account_disabled;
// a wrong password still returns 401 (does not reveal whether the account is disabled); sending a code works as usual; after re-enabling, devices can get credentials and reconnect to the broker, and the phone works after logging in again.
import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { addAdmin, adminCall, adminLogin, makeAdminApp, resetAdmin } from './admin-helpers.ts'
import {
  brokerConnect,
  Clock,
  call,
  dbQuery,
  deviceCredentials,
  deviceRequest,
  emailSignup,
  lastEmailCode,
  type makeApp,
  makeIdToken,
  registerPc,
  resetDb,
  sleep,
  TEST_PASSWORD,
} from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>
let cookie: string

before(async () => {
  app = await makeAdminApp(clock, { loginMethods: ['apple', 'google', 'email'] })
})
after(async () => {
  await app?.close()
})
beforeEach(async () => {
  await resetDb()
  await resetAdmin()
  await addAdmin('alice')
  cookie = await adminLogin(app, 'alice')
})

const disable = (id: string, body: unknown = {}) =>
  adminCall(app, 'POST', `/admin/api/accounts/${id}/disable`, { cookie, body })
const enable = (id: string) => adminCall(app, 'POST', `/admin/api/accounts/${id}/enable`, { cookie })
const isDisabled = (r: { status: number; body: any }, what: string) => {
  assert.equal(r.status, 403, `${what}: expected 403, got ${r.status} ${JSON.stringify(r.body)}`)
  assert.equal(r.body.error.code, 'account_disabled', what)
}

test('BE-53 disable: all sessions revoked; devices, pairings and public keys kept; records account.disabled (with reason); disabling again returns 409', async () => {
  const u = await emailSignup(app, 'be53-a@example.com')
  const pc = await registerPc(app, u.access)
  const before = await dbQuery(
    'SELECT id, status, sign_public_key, agree_public_key FROM devices WHERE account_id = $1 ORDER BY id',
    [u.accountId],
  )
  const pairsBefore = await dbQuery("SELECT * FROM pairings WHERE account_id = $1 AND status = 'active'", [u.accountId])
  assert.ok(pairsBefore.length > 0)
  const r = await disable(u.accountId, { note: 'user emailed that the phone was lost' })
  assert.equal(r.status, 204, r.raw)
  const acct = (
    await dbQuery('SELECT status, disabled_at_ms, disabled_note FROM accounts WHERE id = $1', [u.accountId])
  )[0]
  assert.equal(acct.status, 'disabled')
  assert.equal(Number(acct.disabled_at_ms), clock.now())
  assert.equal(acct.disabled_note, 'user emailed that the phone was lost')
  // a session from before disabling calling a normal endpoint: 403 account_disabled (used to be 401)
  isDisabled(await call(app, 'GET', '/v1/me', { token: u.access }), 'old session calling /v1/me after disabling')
  const live = await dbQuery('SELECT 1 FROM sessions WHERE account_id = $1 AND revoked_at_ms IS NULL', [u.accountId])
  assert.equal(live.length, 0)
  assert.deepEqual(
    await dbQuery(
      'SELECT id, status, sign_public_key, agree_public_key FROM devices WHERE account_id = $1 ORDER BY id',
      [u.accountId],
    ),
    before,
  )
  assert.equal(
    (await dbQuery("SELECT * FROM pairings WHERE account_id = $1 AND status = 'active'", [u.accountId])).length,
    pairsBefore.length,
  )
  const a = await dbQuery("SELECT admin_name, account_id, detail FROM admin_audit WHERE action = 'account.disabled'")
  assert.equal(a.length, 1)
  assert.equal(a[0].account_id, u.accountId)
  // the note text does not go into the audit log (not kept after account deletion), only that a note exists; the text is in the account detail
  assert.deepEqual(a[0].detail, { has_note: true })
  const detail = await adminCall(app, 'GET', `/admin/api/accounts/${u.accountId}`, { cookie })
  assert.equal(detail.body.status, 'disabled')
  assert.equal(detail.body.disabled_note, 'user emailed that the phone was lost')
  const again = await disable(u.accountId)
  assert.equal(again.status, 409)
  assert.equal(again.body.error.code, 'conflict')
  void pc
})

test('BE-53 after disabling, normal endpoints with a session always return 403 account_disabled (checked in the session-validation layer); revoked sessions of non-disabled accounts still return 401; old sessions return 401 after re-enabling', async () => {
  const u = await emailSignup(app, 'be53-403@example.com')
  const other = await emailSignup(app, 'be53-403b@example.com')
  await disable(u.accountId)
  isDisabled(await call(app, 'GET', '/v1/me', { token: u.access }), 'GET /v1/me')
  isDisabled(await call(app, 'GET', '/v1/devices', { token: u.access }), 'GET /v1/devices')
  isDisabled(await call(app, 'POST', '/v1/auth/logout', { token: u.access }), 'POST /v1/auth/logout')
  isDisabled(
    await call(app, 'POST', '/v1/account/delete', { token: u.access, body: { confirm: 'DELETE' } }),
    'POST /v1/account/delete',
  )
  // no token or a wrong token: still 401, unchanged by anyone being disabled
  assert.equal((await call(app, 'GET', '/v1/me')).status, 401)
  assert.equal((await call(app, 'GET', '/v1/me', { token: 'x'.repeat(43) })).status, 401)
  // other accounts are unaffected
  assert.equal((await call(app, 'GET', '/v1/me', { token: other.access })).status, 200)
  // old token of a non-disabled account after logout: 401
  assert.equal((await call(app, 'POST', '/v1/auth/logout', { token: other.access })).status, 204)
  assert.equal((await call(app, 'GET', '/v1/me', { token: other.access })).status, 401)
  // after re-enabling, sessions from before disabling are revoked: plain 401
  await enable(u.accountId)
  assert.equal((await call(app, 'GET', '/v1/me', { token: u.access })).status, 401)
})

test('BE-53 user side after disabling: correct password 403 account_disabled, wrong password still 401; old session refresh 403; sending a code works as usual; entering the right code 403', async () => {
  const u = await emailSignup(app, 'be53-b@example.com')
  await disable(u.accountId)
  isDisabled(
    await call(app, 'POST', '/v1/auth/email/login', { body: { email: 'be53-b@example.com', password: TEST_PASSWORD } }),
    'password login',
  )
  const wrong = await call(app, 'POST', '/v1/auth/email/login', {
    body: { email: 'be53-b@example.com', password: 'not-the-password' },
  })
  assert.equal(wrong.status, 401)
  assert.equal(wrong.body.error.code, 'invalid_credentials')
  isDisabled(await call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: u.refresh } }), 'old session refresh')
  await dbQuery('TRUNCATE rate_counters')
  const start = await call(app, 'POST', '/v1/auth/email/start', { body: { email: 'be53-b@example.com' } })
  assert.equal(start.status, 202, 'sending a code does not reveal the status')
  const code = lastEmailCode('be53-b@example.com')
  isDisabled(
    await call(app, 'POST', '/v1/auth/email/verify', {
      body: { challenge_id: start.body.challenge_id, code, password: 'brand-new-pass-1' },
    }),
    'entering the right code',
  )
  assert.equal(
    (await dbQuery('SELECT 1 FROM sessions WHERE account_id = $1 AND revoked_at_ms IS NULL', [u.accountId])).length,
    0,
    'no session issued',
  )
})

test('BE-53 Apple login after disabling returns 403 account_disabled', async () => {
  const sub = `apple-be53-${Date.now()}`
  const first = await call(app, 'POST', '/v1/auth/apple', { body: { id_token: makeIdToken('apple', { sub }) } })
  assert.equal(first.status, 200, first.raw)
  await disable(first.body.account.id)
  isDisabled(await call(app, 'POST', '/v1/auth/apple', { body: { id_token: makeIdToken('apple', { sub }) } }), 'Apple')
})

test('BE-53 devices after disabling: getting MQTT credentials 403 account_disabled; device-signed requests 403; connected ones are dropped at once; after re-enabling they can get credentials and reconnect', async () => {
  const u = await emailSignup(app, 'be53-c@example.com')
  const pc = await registerPc(app, u.access)
  const cred = await deviceCredentials(app, pc)
  const client = await brokerConnect(cred.mqtt_username, cred.mqtt_password)
  let closed = false
  client.on('close', () => (closed = true))
  assert.equal((await deviceRequest(app, pc, 'GET', '/v1/access-requests')).status, 200, 'works before disabling')

  assert.equal((await disable(u.accountId)).status, 204)
  for (let i = 0; i < 40 && !closed; i++) await sleep(50)
  assert.ok(closed, 'broker drops the device right after disabling')
  await assert.rejects(brokerConnect(cred.mqtt_username, cred.mqtt_password), 'cannot connect while disabled')
  const c = await call(app, 'POST', `/v1/devices/${pc.id}/challenge`)
  assert.equal(c.status, 200)
  await assert.rejects(deviceCredentials(app, pc), /token 403 .*account_disabled/)
  isDisabled(await deviceRequest(app, pc, 'GET', '/v1/access-requests'), 'device-signed request')

  assert.equal((await enable(u.accountId)).status, 204)
  // credentials that have not expired can reconnect with the original password (the computer just reconnects by itself)
  const back = await brokerConnect(cred.mqtt_username, cred.mqtt_password)
  await back.endAsync()
  const fresh = await deviceCredentials(app, pc)
  const again = await brokerConnect(fresh.mqtt_username, fresh.mqtt_password)
  await again.endAsync()
  assert.equal((await deviceRequest(app, pc, 'GET', '/v1/access-requests')).status, 200)
  await client.endAsync(true)
})

test('BE-53 re-enable: status back to active, reason cleared; old sessions are not revived, logging in again works; records account.enabled; re-enabling a non-disabled account returns 409', async () => {
  const u = await emailSignup(app, 'be53-d@example.com')
  const notDisabled = await enable(u.accountId)
  assert.equal(notDisabled.status, 409)
  assert.equal(notDisabled.body.error.code, 'conflict')
  await disable(u.accountId, { note: 'check it' })
  assert.equal((await enable(u.accountId)).status, 204)
  const acct = (
    await dbQuery('SELECT status, disabled_at_ms, disabled_note FROM accounts WHERE id = $1', [u.accountId])
  )[0]
  assert.deepEqual(acct, { status: 'active', disabled_at_ms: null, disabled_note: null })
  assert.equal((await call(app, 'GET', '/v1/me', { token: u.access })).status, 401, 'old session is not revived')
  assert.equal(
    (await call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: u.refresh } })).status,
    401,
    'old refresh token is plainly invalid',
  )
  const login = await call(app, 'POST', '/v1/auth/email/login', {
    body: { email: 'be53-d@example.com', password: TEST_PASSWORD },
  })
  assert.equal(login.status, 200)
  assert.equal((await call(app, 'GET', '/v1/me', { token: login.body.session.access_token })).status, 200)
  const a = await dbQuery("SELECT account_id FROM admin_audit WHERE action = 'account.enabled'")
  assert.deepEqual(
    a.map((x: any) => x.account_id),
    [u.accountId],
  )
})

test('BE-53 disable input: reason at most 200 characters, no control characters; unknown account 404; cross-site header required', async () => {
  const u = await emailSignup(app, 'be53-e@example.com')
  assert.equal((await disable(u.accountId, { note: 'x'.repeat(201) })).status, 400)
  assert.equal((await disable(u.accountId, { note: 'a\u0000b' })).status, 400)
  assert.equal((await disable(u.accountId, { note: 1 })).status, 400)
  assert.equal((await disable('a_000000000000000000000000')).status, 404)
  assert.equal(
    (await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/disable`, { cookie, body: {}, csrf: null }))
      .status,
    403,
  )
  assert.equal((await dbQuery('SELECT status FROM accounts WHERE id = $1', [u.accountId]))[0].status, 'active')
  assert.equal((await disable(u.accountId, { note: 'x'.repeat(200) })).status, 204)
})

test('BE-53 disabled accounts are not counted as online computers on the dashboard, and the account list can filter by disabled', async () => {
  const u = await emailSignup(app, 'be53-f@example.com')
  const pc = await registerPc(app, u.access)
  await dbQuery('UPDATE devices SET last_seen_ms = $1 WHERE id = $2', [clock.now(), pc.id])
  assert.equal((await adminCall(app, 'GET', '/admin/api/stats', { cookie })).body.pcs_online, 1)
  await disable(u.accountId)
  assert.equal((await adminCall(app, 'GET', '/admin/api/stats', { cookie })).body.pcs_online, 0)
  const list = await adminCall(app, 'GET', '/admin/api/accounts?status=disabled', { cookie })
  assert.deepEqual(
    list.body.items.map((x: any) => x.id),
    [u.accountId],
  )
})

test('BE-53 disabling concurrent with credential issuing and refresh: after disabling finishes nothing can connect to the broker and no valid session remains', async () => {
  for (let round = 0; round < 3; round++) {
    await resetDb()
    const u = await emailSignup(app, `be53-race-${round}@example.com`)
    const pc = await registerPc(app, u.access)
    const creds: { mqtt_username: string; mqtt_password: string }[] = []
    let refresh = u.refresh
    const tokens = Array.from({ length: 8 }, () =>
      deviceCredentials(app, pc)
        .then((c) => creds.push(c))
        .catch(() => {}),
    )
    const refreshes = (async () => {
      for (let i = 0; i < 6; i++) {
        const r = await call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: refresh } })
        if (r.status !== 200) break
        refresh = r.body.session.refresh_token
      }
    })()
    const d = disable(u.accountId)
    await Promise.all([...tokens, refreshes, d])
    assert.equal((await d).status, 204)
    const live = await dbQuery('SELECT 1 FROM sessions WHERE account_id = $1 AND revoked_at_ms IS NULL', [u.accountId])
    assert.equal(live.length, 0, `round ${round + 1}: valid sessions remain after disabling`)
    for (const c of creds)
      await assert.rejects(
        brokerConnect(c.mqtt_username, c.mqtt_password),
        `round ${round + 1}: could still connect to the broker with credentials after disabling`,
      )
  }
})
