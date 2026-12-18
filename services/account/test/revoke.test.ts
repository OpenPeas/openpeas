// Group R: revocation and account deletion (test matrix 4.5).

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import {
  brokerConnect,
  Clock,
  call,
  dbQuery,
  deviceCredentials,
  deviceRequest,
  emailLogin,
  makeApp,
  phoneFor,
  registerPc,
  resetDb,
  sleep,
} from './helpers.ts'

const clock = new Clock()
let app: any

before(async () => {
  await resetDb()
  app = await makeApp(clock)
})
after(async () => {
  await app?.close()
})

test('R1 removing a computer: sending works before, the broker disconnects it immediately after removal, and the phone can no longer reach it', async () => {
  const access = (await emailLogin(app, 'r1@example.com')).access
  const pc = await registerPc(app, access)
  const phone = await phoneFor(app, access)
  const pcCred = await deviceCredentials(app, pc)
  const phoneCred = await deviceCredentials(app, phone)
  const pcLive = await brokerConnect(pcCred.mqtt_username, pcCred.mqtt_password)
  const phoneLive = await brokerConnect(phoneCred.mqtt_username, phoneCred.mqtt_password)
  const topic = `pp/v1/d/${pc.id}/from/${phone.id}/ctl`
  const before = await phoneLive.publishAsync(topic, 'x', { qos: 1 }).then(
    () => 'sent',
    (e: Error) => e.message,
  )
  assert.equal(before, 'sent', 'after pairing the phone should be able to send to the computer inbox')
  const dropped = new Promise<string>((resolve) => pcLive.once('close', () => resolve('closed')))

  const del = await call(app, 'DELETE', `/v1/devices/${pc.id}`, { token: access })
  assert.equal(del.status, 204)
  const res = await Promise.race([dropped, sleep(2000).then(() => 'timeout')])
  assert.notEqual(res, 'timeout')

  const after = await phoneLive.publishAsync(topic, 'x', { qos: 1 }).then(
    () => 'sent',
    (e: Error) => e.message,
  )
  assert.notEqual(after, 'sent')
  const rows = await dbQuery('SELECT status FROM pairings WHERE pc_device_id = $1', [pc.id])
  assert.ok(rows.length > 0 && rows.every((r: any) => r.status === 'revoked'), 'all pairings should be marked revoked')
  await phoneLive.endAsync(true)
})

test('R2 deleting an account: devices are disabled, pairings and the account record are deleted', async () => {
  const login = await emailLogin(app, 'r2@example.com')
  const pc = await registerPc(app, login.access)
  const phone = await phoneFor(app, login.access)
  const phoneCred = await deviceCredentials(app, phone)
  const phoneLive = await brokerConnect(phoneCred.mqtt_username, phoneCred.mqtt_password)
  const dropped = new Promise<string>((resolve) => phoneLive.once('close', () => resolve('closed')))

  const del = await call(app, 'POST', '/v1/account/delete', { token: login.access, body: { confirm: 'DELETE' } })
  assert.equal(del.status, 204)
  const res = await Promise.race([dropped, sleep(2000).then(() => 'timeout')])
  assert.notEqual(res, 'timeout', 'the phone should be disconnected after deletion')

  const acct = await dbQuery('SELECT id FROM accounts WHERE id = $1', [login.accountId])
  assert.equal(acct.length, 0, 'the account record should be deleted')
  const pairs = await dbQuery('SELECT pc_device_id FROM pairings WHERE account_id = $1', [login.accountId])
  assert.equal(pairs.length, 0, 'pairings should be deleted')
  const devs = await dbQuery('SELECT id, status FROM devices WHERE account_id = $1', [login.accountId])
  assert.equal(devs.length, 0, 'devices no longer belong to the account')
  const pcRow = await dbQuery('SELECT status FROM devices WHERE id = $1', [pc.id])
  assert.equal(pcRow[0].status, 'revoked')
  await phoneLive.endAsync(true).catch(() => {})
})

test('R5 a computer’s "not me, disconnect": it removes itself with its own device signature, after which its signature is no longer valid', async () => {
  const access = (await emailLogin(app, 'r5@example.com')).access
  const pc = await registerPc(app, access)
  const noSign = await call(app, 'DELETE', `/v1/devices/${pc.id}`)
  assert.equal(noSign.status, 401, 'no device signature and no session, cannot delete')
  const gone = await deviceRequest(app, pc, 'DELETE', `/v1/devices/${pc.id}`)
  assert.equal(gone.status, 204)
  // A removed computer cannot even get a challenge (the challenge endpoint returns 403 for revoked), so its signed requests cannot pass.
  const challenge = await call(app, 'POST', `/v1/devices/${pc.id}/challenge`)
  assert.equal(challenge.status, 403, 'a removed computer must not get a challenge')
  await assert.rejects(deviceCredentials(app, pc), /403/)
})

test('R6 an existing phone removes a computer (device signature); a phone of another account cannot (404)', async () => {
  const mine = (await emailLogin(app, 'r6-a@example.com')).access
  const theirs = (await emailLogin(app, 'r6-b@example.com')).access
  const phone = await phoneFor(app, mine)
  const pc = await registerPc(app, mine)
  const theirPhone = await phoneFor(app, theirs)
  const r = await deviceRequest(app, theirPhone, 'DELETE', `/v1/devices/${pc.id}`)
  assert.equal(r.status, 404)
  const ok = await deviceRequest(app, phone, 'DELETE', `/v1/devices/${pc.id}`)
  assert.equal(ok.status, 204, 'a phone of the same account can remove the computer')
})

test('R3 after deletion, the old session token and old device credentials no longer work', async () => {
  const login = await emailLogin(app, 'r3@example.com')
  const pc = await registerPc(app, login.access)
  const cred = await deviceCredentials(app, pc)
  await call(app, 'POST', '/v1/account/delete', { token: login.access, body: { confirm: 'DELETE' } })

  const me = await call(app, 'GET', '/v1/me', { token: login.access })
  assert.equal(me.status, 401)
  await assert.rejects(brokerConnect(cred.mqtt_username, cred.mqtt_password))
})

test('R4 deletion needs a recent sign-in: after more than 5 minutes it returns 403', async () => {
  const login = await emailLogin(app, 'r4@example.com')
  clock.advance(6 * 60 * 1000)
  const late = await call(app, 'POST', '/v1/account/delete', { token: login.access, body: { confirm: 'DELETE' } })
  clock.advance(-6 * 60 * 1000)
  assert.equal(late.status, 403)
  assert.equal(late.body.error.code, 'reauth_required')
})
