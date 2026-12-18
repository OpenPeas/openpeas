// The user’s own activity records in audit_events (BE-54, BE-55: the account’s activity log on the account details page).
// Sign-in, sign-out, adding a device, removing a device, changing "a new phone needs my approval", allow and deny each log one entry; only the account id, event name and time are recorded, never the e-mail or device name.
// A token refresh is not a sign-in; renaming alone is not a setting change; other accounts are unaffected.
import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import {
  allowSignature,
  Clock,
  call,
  claimPc,
  dbQuery,
  deviceRequest,
  emailLogin,
  emailSignup,
  makeApp,
  registerPhone,
  resetDb,
} from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  app = await makeApp(clock)
})
after(async () => {
  await app?.close()
})
beforeEach(async () => {
  await resetDb()
})

const eventsOf = async (accountId: string) =>
  (
    await dbQuery<{ event: string }>('SELECT event FROM audit_events WHERE account_id = $1 ORDER BY id', [accountId])
  ).map((r) => r.event)

async function pendingRequestFor(pc: { id: string; keys: any }, phoneId: string) {
  const r = await deviceRequest(app, pc, 'GET', '/v1/access-requests')
  assert.equal(r.status, 200, r.raw)
  const req = r.body.requests.find((x: any) => x.phone_device_id === phoneId)
  assert.ok(req, 'the computer should have a request for this phone')
  return req
}

test('UA1 sign-in, adding a device, allow, deny, changing the setting, removing a device and sign-out each log one entry; a refresh and a rename alone log nothing; other accounts are unaffected', async () => {
  const email = 'ua1@example.com'
  const u = await emailSignup(app, email)
  const other = await emailSignup(app, 'ua1-other@example.com')
  const otherBefore = await eventsOf(other.accountId)
  assert.deepEqual(await eventsOf(u.accountId), ['user.login'])

  const phone1 = await registerPhone(app, u.access, 'Phone one')
  const pc = await claimPc(app, u.access, phone1, 'Study Mac')
  assert.deepEqual(await eventsOf(u.accountId), ['user.login', 'user.device_added', 'user.device_added'])

  // a token refresh is not a new sign-in
  const r = await call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: u.refresh } })
  assert.equal(r.status, 200, r.raw)
  assert.equal((await eventsOf(u.accountId)).length, 3)

  // second phone: sign in again (logs login), register (logs device_added), the computer taps allow (logs access_allowed)
  const s2 = await emailLogin(app, email)
  const phone2 = await registerPhone(app, s2.access, 'Phone two')
  const req2 = await pendingRequestFor(pc, phone2.id)
  const allowed = await deviceRequest(app, pc, 'POST', `/v1/access-requests/${req2.request_id}/allow`, {
    signature: allowSignature(pc, req2.request_id, phone2),
  })
  assert.equal(allowed.status, 200, allowed.raw)

  // third phone: the computer taps deny
  const s3 = await emailLogin(app, email)
  const phone3 = await registerPhone(app, s3.access, 'Phone three')
  const req3 = await pendingRequestFor(pc, phone3.id)
  assert.equal((await deviceRequest(app, pc, 'POST', `/v1/access-requests/${req3.request_id}/deny`, {})).status, 200)

  // a rename alone logs nothing; changing the setting does
  assert.equal((await deviceRequest(app, pc, 'PATCH', `/v1/devices/${pc.id}`, { label: 'New name' })).status, 200)
  assert.equal((await deviceRequest(app, pc, 'PATCH', `/v1/devices/${pc.id}`, { require_approval: false })).status, 200)

  // remove one; removing an already removed one again does not log twice
  assert.equal((await call(app, 'DELETE', `/v1/devices/${phone3.id}`, { token: u.access })).status, 204)
  assert.equal(
    (await call(app, 'DELETE', `/v1/devices/${phone3.id}`, { token: u.access })).status,
    204,
    'removing again is still 204',
  )

  // sign out
  assert.equal((await call(app, 'POST', '/v1/auth/logout', { token: s2.access })).status, 204)

  assert.deepEqual(await eventsOf(u.accountId), [
    'user.login',
    'user.device_added',
    'user.device_added',
    'user.login',
    'user.device_added',
    'user.access_allowed',
    'user.login',
    'user.device_added',
    'user.access_denied',
    'user.approval_switch_changed',
    'user.device_removed',
    'user.logout',
  ])
  assert.deepEqual(await eventsOf(other.accountId), otherBefore, 'other accounts are unaffected')

  // only the account id, event name and time, never the e-mail or device name
  const cols = (
    await dbQuery<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'audit_events' ORDER BY column_name",
    )
  ).map((c) => c.column_name)
  assert.deepEqual(cols, ['account_id', 'at_ms', 'event', 'id'])
  const rows = await dbQuery<any>('SELECT * FROM audit_events WHERE account_id = $1', [u.accountId])
  for (const row of rows) {
    const text = JSON.stringify(row)
    assert.ok(!text.includes(email) && !text.includes('Phone') && !text.includes('Mac'), `must not record the e-mail or device name: ${text}`)
    assert.equal(Number(row.at_ms), clock.now())
  }
})

test('UA2 failures are not logged: a login with the wrong password, a bad approval signature, removing a device of another account', async () => {
  const email = 'ua2@example.com'
  const u = await emailSignup(app, email)
  const phone1 = await registerPhone(app, u.access, 'Phone one')
  const pc = await claimPc(app, u.access, phone1)
  const before = await eventsOf(u.accountId)
  assert.equal(
    (await call(app, 'POST', '/v1/auth/email/login', { body: { email, password: 'wrong-password-123' } })).status,
    401,
  )
  const s2 = await emailLogin(app, email)
  const phone2 = await registerPhone(app, s2.access, 'Phone two')
  const afterJoin = await eventsOf(u.accountId)
  assert.deepEqual(afterJoin, [...before, 'user.login', 'user.device_added'])
  const req2 = await pendingRequestFor(pc, phone2.id)
  const bad = await deviceRequest(app, pc, 'POST', `/v1/access-requests/${req2.request_id}/allow`, {
    signature: 'A'.repeat(86),
  })
  assert.equal(bad.status, 401)
  const v = await emailSignup(app, 'ua2-other@example.com')
  assert.equal((await call(app, 'DELETE', `/v1/devices/${phone2.id}`, { token: v.access })).status, 404)
  assert.deepEqual(await eventsOf(u.accountId), afterJoin)
})

test('UA3 changing the setting: an unchanged value is not logged; flipping back and forth logs at most 30 entries per computer per hour, beyond that it still changes but is not logged', async () => {
  const u = await emailSignup(app, 'ua3@example.com')
  const phone = await registerPhone(app, u.access, 'Phone')
  const pc = await claimPc(app, u.access, phone)
  const switches = async () => (await eventsOf(u.accountId)).filter((e) => e === 'user.approval_switch_changed').length
  // on by default, setting it to on again is not a change
  assert.equal((await deviceRequest(app, pc, 'PATCH', `/v1/devices/${pc.id}`, { require_approval: true })).status, 200)
  assert.equal(await switches(), 0)
  for (let i = 0; i < 40; i++) {
    const r = await deviceRequest(app, pc, 'PATCH', `/v1/devices/${pc.id}`, {
      require_approval: i % 2 === 0 ? false : true,
    })
    assert.equal(r.status, 200, r.raw)
    assert.equal(r.body.require_approval, i % 2 === 0 ? false : true, 'beyond the limit it still changes')
  }
  assert.equal(await switches(), 30)
})
