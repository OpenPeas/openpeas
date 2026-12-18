// BE-07: changing the password requires the old one; after the change (or a forgot-password reset) other phones are signed out, their device credentials are revoked and removed from the account, the PC is unaffected.
// After a password change or forgot-password reset,
// all other phones in the account are signed out, their device credentials are revoked and removed from the account, they must be added to the account again on next login, and the PC is unaffected.
// Requiring the old password is tested in login.test.ts L19; the thief's phone being kicked out is tested in be-07-password-revokes-phones.test.ts.
// This file tests "the PC is unaffected": after a password change (and forgot-password reset) the PC's device signature, relay credential, connections already open on the relay,
// and pending long polls all work as before and the PC is still in the account; the pairing between the phone that changed the password and the PC stays. A removed phone logging in again with the new password:
// the old device id gets 409, a new id joins the account again, and a PC with "new phone needs approval" on must approve again before it works.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import {
  allowSignature,
  brokerConnect,
  Clock,
  call,
  claimPc,
  dbQuery,
  deviceCredentials,
  deviceRequest,
  emailLogin,
  emailSignup,
  makeApp,
  type Pc,
  type Phone,
  registerPhone,
  resetDb,
  sleep,
} from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  await resetDb()
  app = await makeApp(clock)
})
after(async () => {
  await app?.close()
})

type Live = Awaited<ReturnType<typeof brokerConnect>>

// One account: phone A scanned the code and connected to the PC (paired), phone B is another login. The PC and phone A are both connected to the relay.
async function setup(email: string, password: string) {
  const a = await emailSignup(app, email, password)
  const phoneA = await registerPhone(app, a.access, 'Phone A')
  const pc = await claimPc(app, a.access, phoneA)
  const b = await emailLogin(app, email, password)
  const phoneB = await registerPhone(app, b.access, 'Phone B')
  const pcCred = await deviceCredentials(app, pc)
  const pcLive = await brokerConnect(pcCred.mqtt_username, pcCred.mqtt_password)
  const pcState = { closed: false }
  pcLive.on('close', () => {
    pcState.closed = true
  })
  const aCred = await deviceCredentials(app, phoneA)
  const aLive = await brokerConnect(aCred.mqtt_username, aCred.mqtt_password)
  const aGot: string[] = []
  aLive.on('message', (_t: string, m: Buffer) => aGot.push(m.toString()))
  await aLive.subscribeAsync(`pp/v1/d/${phoneA.id}/#`, { qos: 1 })
  // The PC hangs a long poll (with since: unchanged content hangs until timeout) to see whether the password change interrupts it
  const first = await deviceRequest(app, pc, 'GET', '/v1/access-requests')
  assert.equal(first.status, 200, first.raw)
  return { a, b, phoneA, phoneB, pc, pcLive, pcState, aLive, aGot, version: first.body.version as string }
}

// Everything the PC can still do after the password change. phoneAKept: whether phone A stays in the account (A is the one that sent the request on a change; on a reset all phones are removed)
async function assertPcUnaffected(
  x: Awaited<ReturnType<typeof setup>>,
  poll: Promise<{ status: number; raw: string }>,
  phoneAKept: boolean,
) {
  const { pc, phoneA, pcLive, pcState, aGot } = x
  const polled = await poll
  assert.equal(polled.status, 200, `the long poll pending before the password change returns as usual: ${polled.raw}`)
  await sleep(300)
  assert.equal(pcState.closed, false, 'the PC connection on the relay was not closed')
  // Connections already open still send as usual: with A kept, sends to A and A receives; with A removed, the pairing to A is revoked and it cannot be delivered
  const sent = await pcLive.publishAsync(`pp/v1/d/${phoneA.id}/from/${pc.id}/ctl`, 'after-password', { qos: 1 }).then(
    () => 'sent',
    (e: Error) => e.message,
  )
  if (phoneAKept) {
    assert.equal(sent, 'sent', 'the PC can still send to the paired phone inbox')
    for (let i = 0; i < 20 && !aGot.includes('after-password'); i++) await sleep(100)
    assert.ok(aGot.includes('after-password'), 'the phone received the message the PC sent after the password change')
  } else {
    assert.notEqual(sent, 'sent', 'the PC cannot deliver to a removed phone')
    assert.equal(pcState.closed, false, 'failing to deliver does not close the PC connection either')
  }
  // Device signature works as usual: view access requests, view login alerts
  assert.equal((await deviceRequest(app, pc, 'GET', '/v1/access-requests')).status, 200, 'the PC device signature works as usual')
  assert.equal((await deviceRequest(app, pc, 'GET', '/v1/notices')).status, 200)
  // A long poll started after the password change works too
  const v = (await deviceRequest(app, pc, 'GET', '/v1/access-requests')).body.version
  assert.equal((await deviceRequest(app, pc, 'GET', `/v1/access-requests?since=${v}&wait=1`)).status, 200)
  // The relay credential can be renewed as usual, and the renewed one can connect
  const cred = await deviceCredentials(app, pc)
  const again = await brokerConnect(cred.mqtt_username, cred.mqtt_password)
  await again.endAsync(true)
  // Devices and pairings are untouched
  const dev = await dbQuery('SELECT status, account_id FROM devices WHERE id = $1', [pc.id])
  assert.equal(dev[0].status, 'active')
  assert.equal(dev[0].account_id, x.a.accountId)
  const pairs = await dbQuery('SELECT status FROM pairings WHERE pc_device_id = $1 AND phone_device_id = $2', [
    pc.id,
    phoneA.id,
  ])
  assert.deepEqual(
    pairs.map((p) => p.status),
    [phoneAKept ? 'active' : 'revoked'],
    phoneAKept ? 'the pairing between the PC and the phone that changed the password remains' : 'the removed phone\'s pairing with the PC is revoked',
  )
}

// A removed phone logs in again with the new password (S14): the old device id gets 409; with a new id it rejoins the account, a PC with the switch on must approve again, and only then can it send to the PC
async function assertPhoneRejoins(email: string, password: string, old: Phone, pc: Pc) {
  clock.advance(61 * 1000)
  const again = await emailLogin(app, email, password)
  const r = await call(app, 'POST', '/v1/phones', {
    token: again.access,
    body: {
      device_id: old.id,
      sign_public_key: old.keys.signPub,
      agree_public_key: old.keys.agreePub,
      label: old.label,
      platform: 'ios',
    },
  })
  assert.equal(r.status, 409, r.raw)
  assert.equal(r.body.error.code, 'device_revoked', 'the old device id can no longer get in')
  const fresh = await registerPhone(app, again.access, old.label)
  const list = await deviceRequest(app, pc, 'GET', '/v1/access-requests')
  const req = list.body.requests.find((q: { phone_device_id: string }) => q.phone_device_id === fresh.id)
  assert.ok(req, 'the PC has a request from the new phone')
  assert.equal(req.origin, 'phone_join')
  const allowed = await deviceRequest(app, pc, 'POST', `/v1/access-requests/${req.request_id}/allow`, {
    signature: allowSignature(pc, req.request_id, fresh),
  })
  assert.equal(allowed.status, 200, allowed.raw)
  const cred = await deviceCredentials(app, fresh)
  const live = await brokerConnect(cred.mqtt_username, cred.mqtt_password)
  try {
    const sent = await live.publishAsync(`pp/v1/d/${pc.id}/from/${fresh.id}/ctl`, 'x', { qos: 1 }).then(
      () => 'sent',
      (e: Error) => e.message,
    )
    assert.equal(sent, 'sent', 'after the PC approves, it can send to the PC')
  } finally {
    await live.endAsync(true).catch(() => {})
  }
}

async function close(...lives: Live[]) {
  for (const l of lives) await l.endAsync(true).catch(() => {})
}

test('BE-07 after a password change: other phones are signed out and removed; the PC signature, credentials, connections and long polls are unaffected and the pairing with the changing phone stays; removed phones log in again with a new id and work only after the PC approves', async () => {
  const email = 'be07-change@example.com'
  const x = await setup(email, 'old-password-07')
  try {
    const poll = deviceRequest(app, x.pc, 'GET', `/v1/access-requests?since=${x.version}&wait=2`)
    await sleep(200) // let the long poll hang first
    // Phone A (the one paired with the PC) changes the password
    const ok = await call(app, 'POST', '/v1/auth/password', {
      token: x.a.access,
      body: { current_password: 'old-password-07', new_password: 'new-password-07' },
    })
    assert.equal(ok.status, 204, ok.raw)
    assert.equal((await call(app, 'GET', '/v1/me', { token: x.a.access })).status, 200, 'the phone that changed the password works as usual')
    assert.equal((await call(app, 'GET', '/v1/me', { token: x.b.access })).status, 401, 'other phones are signed out')
    assert.equal((await call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: x.b.refresh } })).status, 401)
    assert.equal((await dbQuery('SELECT status FROM devices WHERE id = $1', [x.phoneB.id]))[0].status, 'revoked')
    assert.equal((await dbQuery('SELECT status FROM devices WHERE id = $1', [x.phoneA.id]))[0].status, 'active')
    await assertPcUnaffected(x, poll, true)
    await assertPhoneRejoins(email, 'new-password-07', x.phoneB, x.pc)
  } finally {
    await close(x.pcLive, x.aLive)
  }
})

test('BE-07 after a forgot-password reset: all earlier logins are signed out and all phones removed; the PC is likewise unaffected; phones log in again with a new id and work only after the PC approves', async () => {
  const email = 'be07-reset@example.com'
  const x = await setup(email, 'old-password-07r')
  try {
    const poll = deviceRequest(app, x.pc, 'GET', `/v1/access-requests?since=${x.version}&wait=2`)
    await sleep(200)
    // Receive the code and set a new password (for a registered e-mail, emailSignup is a forgot-password reset); two sends for one e-mail must be at least 60 s apart
    clock.advance(61 * 1000)
    await emailSignup(app, email, 'new-password-07r')
    assert.equal((await call(app, 'GET', '/v1/me', { token: x.a.access })).status, 401, 'earlier logins are signed out')
    assert.equal((await call(app, 'GET', '/v1/me', { token: x.b.access })).status, 401)
    for (const p of [x.phoneA, x.phoneB])
      assert.equal((await dbQuery('SELECT status FROM devices WHERE id = $1', [p.id]))[0].status, 'revoked')
    await assertPcUnaffected(x, poll, false)
    await assertPhoneRejoins(email, 'new-password-07r', x.phoneA, x.pc)
  } finally {
    await close(x.pcLive, x.aLive)
  }
})
