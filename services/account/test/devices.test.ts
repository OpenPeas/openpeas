// Group D: devices (matches test matrix 4.3).
// Note: D7 needs the app to provide app.sweepExpiredCredentials(), used in tests to trigger the check "disable the device after its credential expires".

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import {
  brokerConnect,
  Clock,
  call,
  actionMessage,
  challengeMessage,
  deviceCredentials,
  deviceRequest,
  emailLogin,
  makeApp,
  makeDeviceKeys,
  newPcOffer,
  phoneFor,
  registerPc,
  resetDb,
  signWith,
  uid,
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

test('D1 phone registration needs an account session; a malformed public key is rejected (computers do not register here)', async () => {
  const keys = makeDeviceKeys()
  const noAuth = await call(app, 'POST', '/v1/phones', {
    body: { device_id: uid('d'), sign_public_key: keys.signPub, agree_public_key: keys.agreePub, label: 'Phone' },
  })
  assert.equal(noAuth.status, 401)

  const access = (await emailLogin(app, 'd1@example.com')).access
  const badKey = await call(app, 'POST', '/v1/phones', {
    token: access,
    body: {
      device_id: uid('d'),
      sign_public_key: 'not-base64-32-bytes',
      agree_public_key: keys.agreePub,
      label: 'Phone',
    },
  })
  assert.equal(badKey.status, 400)
  assert.equal(badKey.body.error.code, 'invalid_request')
  const pcTry = await call(app, 'POST', '/v1/devices', {
    token: access,
    body: {
      device_id: uid('d'),
      kind: 'pc',
      sign_public_key: keys.signPub,
      agree_public_key: keys.agreePub,
      label: 'Computer',
    },
  })
  assert.equal(pcTry.status, 404, 'a computer can no longer register directly with a login session')
})

test('D2 computer count over the limit (5): the 6th scan returns 422', async () => {
  const access = (await emailLogin(app, 'd2@example.com')).access
  for (let i = 0; i < 5; i++) await registerPc(app, access)
  const phone = await phoneFor(app, access)
  const sixth = await newPcOffer(app, 'Sixth')
  const r = await call(app, 'POST', `/v1/pc-offers/${sixth.offer.offer_id}/claim`, {
    token: access,
    body: { phone_device_id: phone.id },
  })
  assert.equal(r.status, 422)
  assert.equal(r.body.error.code, 'limit_reached')
})

test('D3 signed challenge: a correct signature gets MQTT credentials; the refresh time is 2 to 6 hours before expiry', async () => {
  const access = (await emailLogin(app, 'd3@example.com')).access
  const pc = await registerPc(app, access)
  const c = await call(app, 'POST', `/v1/devices/${pc.id}/challenge`)
  assert.equal(c.status, 200)
  const sig = signWith(pc.keys.signPriv, challengeMessage(pc.id, c.body.nonce))
  const t = await call(app, 'POST', `/v1/devices/${pc.id}/token`, { body: { nonce: c.body.nonce, signature: sig } })
  assert.equal(t.status, 200)
  assert.equal(t.body.mqtt_username, pc.id)
  assert.ok(t.body.mqtt_password.length >= 32)
  const expires = Date.parse(t.body.expires_at)
  const refresh = Date.parse(t.body.refresh_after)
  const hours = (expires - clock.now()) / 3600000
  assert.ok(hours > 23 && hours <= 24.01, `validity should be about 24 hours, actual ${hours}`)
  const before2 = (expires - refresh) / 3600000
  assert.ok(before2 >= 2 && before2 <= 6, `refresh should be 2 to 6 hours before expiry, actual ${before2} hours ahead`)
})

test('D4 a challenge can be used only once; unusable after it expires (60 seconds)', async () => {
  const access = (await emailLogin(app, 'd4@example.com')).access
  const pc = await registerPc(app, access)
  const c = await call(app, 'POST', `/v1/devices/${pc.id}/challenge`)
  const sig = signWith(pc.keys.signPriv, challengeMessage(pc.id, c.body.nonce))
  assert.equal(
    (await call(app, 'POST', `/v1/devices/${pc.id}/token`, { body: { nonce: c.body.nonce, signature: sig } })).status,
    200,
  )
  assert.equal(
    (await call(app, 'POST', `/v1/devices/${pc.id}/token`, { body: { nonce: c.body.nonce, signature: sig } })).status,
    401,
    'a used challenge cannot be used again',
  )

  const c2 = await call(app, 'POST', `/v1/devices/${pc.id}/challenge`)
  const sig2 = signWith(pc.keys.signPriv, challengeMessage(pc.id, c2.body.nonce))
  clock.advance(61_000)
  const late = await call(app, 'POST', `/v1/devices/${pc.id}/token`, {
    body: { nonce: c2.body.nonce, signature: sig2 },
  })
  clock.advance(-61_000)
  assert.equal(late.status, 401, 'an expired challenge cannot be used')
})

test('D5 a wrong signature returns 401 without saying why', async () => {
  const access = (await emailLogin(app, 'd5@example.com')).access
  const pc = await registerPc(app, access)
  const impostor = makeDeviceKeys()
  const c = await call(app, 'POST', `/v1/devices/${pc.id}/challenge`)
  const sig = signWith(impostor.signPriv, challengeMessage(pc.id, c.body.nonce))
  const r = await call(app, 'POST', `/v1/devices/${pc.id}/token`, { body: { nonce: c.body.nonce, signature: sig } })
  assert.equal(r.status, 401)
  assert.equal(r.body.error.code, 'unauthenticated')
  assert.ok(!/signature|public|key/i.test(r.body.error.message), 'the error message must not reveal a signature or public key problem')
})

test('D6 after getting credentials, the broker accepts them; a wrong password cannot connect', async () => {
  const access = (await emailLogin(app, 'd6@example.com')).access
  const pc = await registerPc(app, access)
  const cred = await deviceCredentials(app, pc)
  const ok = await brokerConnect(cred.mqtt_username, cred.mqtt_password)
  assert.ok(ok.connected)
  await ok.endAsync(true)
  await assert.rejects(brokerConnect(cred.mqtt_username, 'wrong-password'))
})

test('D7 after credentials expire: the device is disabled and needs a new challenge to connect again', async () => {
  const access = (await emailLogin(app, 'd7@example.com')).access
  const pc = await registerPc(app, access)
  const cred = await deviceCredentials(app, pc)
  clock.advance(25 * 3600 * 1000)
  await app.sweepExpiredCredentials()
  clock.advance(-25 * 3600 * 1000)
  await assert.rejects(brokerConnect(cred.mqtt_username, cred.mqtt_password), 'the old credentials cannot connect after expiry')

  // New challenge, get new credentials, then it can connect
  const again = await deviceCredentials(app, pc)
  const ok = await brokerConnect(again.mqtt_username, again.mqtt_password)
  assert.ok(ok.connected)
  await ok.endAsync(true)
})

test('D8 disable (delete) a device: the broker disconnects it at once, it cannot connect afterwards, status becomes revoked', async () => {
  const access = (await emailLogin(app, 'd8@example.com')).access
  const pc = await registerPc(app, access)
  const cred = await deviceCredentials(app, pc)
  const live = await brokerConnect(cred.mqtt_username, cred.mqtt_password)
  const dropped = new Promise<string>((resolve) => {
    live.once('close', () => resolve('closed'))
    live.once('disconnect', () => resolve('disconnect'))
  })
  const del = await call(app, 'DELETE', `/v1/devices/${pc.id}`, { token: access })
  assert.equal(del.status, 204)
  const result = await Promise.race([dropped, new Promise((r) => setTimeout(() => r('timeout'), 2000))])
  assert.notEqual(result, 'timeout', 'the broker should disconnect the device within 2 seconds')
  await assert.rejects(brokerConnect(cred.mqtt_username, cred.mqtt_password))

  const list = await call(app, 'GET', '/v1/devices', { token: access })
  const row = list.body.devices.find((d: any) => d.id === pc.id)
  assert.equal(row?.status, 'revoked')
  const token = await call(app, 'POST', `/v1/devices/${pc.id}/challenge`)
  assert.equal(token.status, 403, 'a revoked device cannot get credentials again')
})

test('D8b the 403 for a device removed from the account carries error.reason = device_removed (code stays forbidden); an expired credential does not', async () => {
  const access = (await emailLogin(app, 'd8b@example.com')).access
  const pc = await registerPc(app, access)
  // Before removal take a challenge, after removal sign a device request with it: it reaches "this device has been removed from the account"
  const c = await call(app, 'POST', `/v1/devices/${pc.id}/challenge`)
  assert.equal(c.status, 200)
  assert.equal((await call(app, 'DELETE', `/v1/devices/${pc.id}`, { token: access })).status, 204)
  const signed = await call(app, 'GET', '/v1/access-requests', {
    headers: {
      'x-device-id': pc.id,
      'x-nonce': c.body.nonce,
      'x-signature': signWith(pc.keys.signPriv, actionMessage(pc.id, c.body.nonce, 'GET', '/v1/access-requests')),
    },
  })
  assert.equal(signed.status, 403)
  assert.equal(signed.body.error.code, 'forbidden', 'code unchanged, old clients keep working')
  assert.equal(signed.body.error.reason, 'device_removed')
  const challenge = await call(app, 'POST', `/v1/devices/${pc.id}/challenge`)
  assert.equal(challenge.status, 403)
  assert.equal(challenge.body.error.code, 'forbidden')
  assert.equal(challenge.body.error.reason, 'device_removed')

  // A computer with an expired credential (disabled) was not removed: the device signature still gets 403 "not in the account yet", but without reason, so the client must not delete the local identity
  const pc2 = await registerPc(app, access)
  await deviceCredentials(app, pc2)
  clock.advance(25 * 3600 * 1000)
  await app.sweepExpiredCredentials()
  clock.advance(-25 * 3600 * 1000)
  const expired = await deviceRequest(app, pc2, 'GET', '/v1/access-requests')
  assert.equal(expired.status, 403)
  assert.equal(expired.body.error.code, 'forbidden')
  assert.equal(expired.body.error.reason, undefined, 'an expired credential does not count as removal')
  // Other 403s do not carry it either
  const other = await call(app, 'GET', '/v1/access', {})
  assert.equal(other.body.error.reason, undefined)
})

test('D9 rename: only devices of your own account, another account gets 404', async () => {
  const mine = (await emailLogin(app, 'd9a@example.com')).access
  const theirs = (await emailLogin(app, 'd9b@example.com')).access
  const pc = await registerPc(app, mine)
  const ok = await call(app, 'PATCH', `/v1/devices/${pc.id}`, { token: mine, body: { label: 'New name' } })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.label, 'New name')
  const other = await call(app, 'PATCH', `/v1/devices/${pc.id}`, { token: theirs, body: { label: 'Hijack rename' } })
  assert.equal(other.status, 404)
})

test('D10 the device list returns only the agreed fields, no public keys', async () => {
  const access = (await emailLogin(app, 'd10@example.com')).access
  const pc = await registerPc(app, access)
  const list = await call(app, 'GET', '/v1/devices', { token: access })
  assert.equal(list.status, 200)
  const row = list.body.devices.find((d: any) => d.id === pc.id)
  assert.ok(row)
  for (const k of ['id', 'kind', 'label', 'platform', 'status']) assert.ok(k in row, `missing field ${k}`)
  for (const k of ['sign_public_key', 'agree_public_key', 'mqtt_password']) assert.ok(!(k in row), `${k} must not be returned`)
})
