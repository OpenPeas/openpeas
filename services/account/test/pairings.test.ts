// Group P: issuing a code, viewing it, scanning it to connect (pairing protocol v3).
// A new phone joining an account, PC approval, switches, login alerts and sign-out cleanup are in access.test.ts (S1-S17).

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { actionMessage } from '../src/security/messages.ts'
import {
  Clock,
  call,
  claimPc,
  dbQuery,
  deviceCredentials,
  deviceRequest,
  emailLogin,
  makeApp,
  makeDeviceKeys,
  newPcOffer,
  offerFor,
  phoneFor,
  registerPhone,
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

const FIVE_MIN = 5 * 60 * 1000

async function login(email: string) {
  return emailLogin(app, email)
}

// The account already has one PC and one phone.
async function accountWithPc(email: string) {
  const l = await login(email)
  const phone = await phoneFor(app, l.access)
  const pc = await claimPc(app, l.access, phone, 'Study Mac')
  return { ...l, phone, pc }
}

// ---------- PC issues a code (no login) ----------

test('P1 a PC issues a code without logging in: 201, the code is valid for 5 minutes, returns the code id', async () => {
  const pc = makeDeviceKeys()
  const id = uid('d')
  const r = await offerFor(app, { id, keys: pc }, 'My Mac')
  assert.equal(r.status, 201)
  assert.match(r.body.offer_id, /^o_[a-f0-9]{24}$/)
  assert.equal(Date.parse(r.body.expires_at) - clock.now(), FIVE_MIN)
})

test('P2 replacing a code: when the same PC issues another, the earlier unscanned code is invalidated and the new one is valid', async () => {
  const pc = await newPcOffer(app)
  const oldId = pc.offer.offer_id
  const again = await offerFor(app, pc)
  assert.equal(again.status, 201)
  const old = await deviceRequest(app, pc, 'GET', `/v1/pc-offers/${oldId}`)
  assert.equal(old.status, 200)
  assert.equal(old.body.status, 'cancelled')
  const fresh = await deviceRequest(app, pc, 'GET', `/v1/pc-offers/${again.body.offer_id}`)
  assert.equal(fresh.body.status, 'open')
})

test('P3 the same PC id with a different public key: 409, nobody can take over this PC', async () => {
  const pc = await newPcOffer(app)
  const r = await offerFor(app, { id: pc.id, keys: makeDeviceKeys() })
  assert.equal(r.status, 409)
  assert.equal(r.body.error.code, 'conflict')
})

test('P4 after a PC is removed from the account it cannot issue codes with its old id (409)', async () => {
  const { access, pc } = await accountWithPc('p4@example.com')
  const del = await call(app, 'DELETE', `/v1/devices/${pc.id}`, { token: access })
  assert.equal(del.status, 204)
  const r = await offerFor(app, pc)
  assert.equal(r.status, 409)
})

test('P5 each IP may issue at most 30 codes per hour, the 31st returns 429', async () => {
  let last: any
  for (let i = 0; i < 31; i++) {
    const k = makeDeviceKeys()
    last = await app.inject({
      method: 'POST',
      url: '/v1/pc-offers',
      payload: JSON.stringify({
        pc_device_id: uid('d'),
        sign_public_key: k.signPub,
        agree_public_key: k.agreePub,
        label: 'spam',
      }),
      headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.77' },
    })
    if (i < 30) assert.equal(last.statusCode, 201, `request ${i + 1} should pass`)
  }
  assert.equal(last.statusCode, 429)
  assert.equal(JSON.parse(last.body).error.code, 'rate_limited')
  assert.ok(last.headers['retry-after'] !== undefined)
})

// ---------- PC views its own code (device signature) ----------

test('P6 PC views a code: without a device signature 401; a signature valid for another PC\'s code 404', async () => {
  const pc = await newPcOffer(app)
  const noAuth = await call(app, 'GET', `/v1/pc-offers/${pc.offer.offer_id}`)
  assert.equal(noAuth.status, 401)
  const other = await newPcOffer(app)
  const theirs = await deviceRequest(app, other, 'GET', `/v1/pc-offers/${pc.offer.offer_id}`)
  assert.equal(theirs.status, 404)
})

test('P7 a device-signature nonce can be used only once: the second use is 401; a signature over a different path also fails', async () => {
  const pc = await newPcOffer(app)
  const c = await call(app, 'POST', `/v1/devices/${pc.id}/challenge`)
  const path = `/v1/pc-offers/${pc.offer.offer_id}`
  const sig = signWith(pc.keys.signPriv, actionMessage(pc.id, c.body.nonce, 'GET', path))
  const headers = { 'x-device-id': pc.id, 'x-nonce': c.body.nonce, 'x-signature': sig }
  const first = await call(app, 'GET', path, { headers })
  assert.equal(first.status, 200)
  const replay = await call(app, 'GET', path, { headers })
  assert.equal(replay.status, 401)

  const c2 = await call(app, 'POST', `/v1/devices/${pc.id}/challenge`)
  const wrongPath = signWith(pc.keys.signPriv, actionMessage(pc.id, c2.body.nonce, 'GET', '/v1/devices'))
  const bad = await call(app, 'GET', path, {
    headers: { 'x-device-id': pc.id, 'x-nonce': c2.body.nonce, 'x-signature': wrongPath },
  })
  assert.equal(bad.status, 401)
})

test('P8 PC long-poll: if someone scans the code within wait, it returns claimed immediately', async () => {
  const l = await login('p8@example.com')
  const phone = await phoneFor(app, l.access)
  const pc = await newPcOffer(app)
  const waiting = deviceRequest(app, pc, 'GET', `/v1/pc-offers/${pc.offer.offer_id}?wait=10`)
  setTimeout(() => {
    call(app, 'POST', `/v1/pc-offers/${pc.offer.offer_id}/claim`, {
      token: l.access,
      body: { phone_device_id: phone.id },
    }).catch(() => {})
  }, 300)
  const started = Date.now()
  const r = await waiting
  assert.equal(r.body.status, 'claimed')
  assert.ok(Date.now() - started < 8000, 'should return soon after the scan, not wait the full 10 seconds')
  // Regression: when the long-poll starts the PC is not yet in an account; if it is scanned while waiting, the account email must still be returned (it used to return null)
  assert.equal(r.body.claimed.account_email, 'p8@example.com')
})

// ---------- phone scans to connect ----------

test('P9 phone scans to connect: no further confirmation; the PC sees claimed and the account email; when the account has no other phones other_phones is empty and there is no v2 approval', async () => {
  const l = await login('p9-owner@example.com')
  const phone = await phoneFor(app, l.access)
  assert.equal(phone.status, 'active', 'the first phone in the account is active right away')
  const pc = await newPcOffer(app, 'Living room Mac')
  const r = await call(app, 'POST', `/v1/pc-offers/${pc.offer.offer_id}/claim`, {
    token: l.access,
    body: { phone_device_id: phone.id },
  })
  assert.equal(r.status, 200)
  assert.equal(r.body.status, 'claimed')
  assert.equal(r.body.pc.id, pc.id)
  assert.equal(r.body.pc.status, 'active')

  const view = await deviceRequest(app, pc, 'GET', `/v1/pc-offers/${pc.offer.offer_id}`)
  assert.equal(view.body.status, 'claimed')
  assert.equal(view.body.claimed.phone_device_id, phone.id)
  assert.equal(view.body.claimed.phone_sign_public_key, phone.keys.signPub)
  assert.equal(view.body.claimed.phone_agree_public_key, phone.keys.agreePub)
  assert.ok(!('approval' in view.body.claimed), 'the v2 approval field is gone')
  assert.deepEqual(view.body.claimed.other_phones, [])
  assert.equal(view.body.claimed.account_email, 'p9-owner@example.com')

  const cred = await deviceCredentials(app, pc)
  assert.equal(cred.mqtt_username, pc.id, 'the PC gets credentials once connected')
})

test('P10 a code can be scanned only once: the second scan is 409', async () => {
  const l = await login('p10@example.com')
  const phone = await phoneFor(app, l.access)
  const pc = await newPcOffer(app)
  const first = await call(app, 'POST', `/v1/pc-offers/${pc.offer.offer_id}/claim`, {
    token: l.access,
    body: { phone_device_id: phone.id },
  })
  assert.equal(first.status, 200)
  const again = await call(app, 'POST', `/v1/pc-offers/${pc.offer.offer_id}/claim`, {
    token: l.access,
    body: { phone_device_id: phone.id },
  })
  assert.equal(again.status, 409)
  assert.equal(again.body.error.code, 'conflict')
})

test('P11 the PC is already in the same account: 409 already_linked (APE5)', async () => {
  const { access, phone, pc } = await accountWithPc('p11@example.com')
  const again = await offerFor(app, pc)
  assert.equal(again.status, 201)
  const r = await call(app, 'POST', `/v1/pc-offers/${again.body.offer_id}/claim`, {
    token: access,
    body: { phone_device_id: phone.id },
  })
  assert.equal(r.status, 409)
  assert.equal(r.body.error.code, 'already_linked')
})

test('P12 the PC is in another account: 409 other_account (APE2), the original account is unaffected', async () => {
  const mine = await accountWithPc('p12-a@example.com')
  const theirs = await login('p12-b@example.com')
  const theirPhone = await phoneFor(app, theirs.access)
  const again = await offerFor(app, mine.pc)
  const r = await call(app, 'POST', `/v1/pc-offers/${again.body.offer_id}/claim`, {
    token: theirs.access,
    body: { phone_device_id: theirPhone.id },
  })
  assert.equal(r.status, 409)
  assert.equal(r.body.error.code, 'other_account')
  const view = await deviceRequest(app, mine.pc, 'GET', `/v1/pc-offers/${again.body.offer_id}`)
  assert.equal(view.body.status, 'open')
})

test('P13 scanning after the code expires (5 minutes): 410 expired (APE1); the PC sees expired', async () => {
  const l = await login('p13@example.com')
  const phone = await phoneFor(app, l.access)
  const pc = await newPcOffer(app)
  clock.advance(FIVE_MIN + 1000)
  const r = await call(app, 'POST', `/v1/pc-offers/${pc.offer.offer_id}/claim`, {
    token: l.access,
    body: { phone_device_id: phone.id },
  })
  assert.equal(r.status, 410)
  assert.equal(r.body.error.code, 'expired')
  const view = await deviceRequest(app, pc, 'GET', `/v1/pc-offers/${pc.offer.offer_id}`)
  assert.equal(view.body.status, 'expired')
})

test('P14 a phone already removed from the account cannot scan to connect: 403', async () => {
  const l = await login('p14@example.com')
  const phone = await phoneFor(app, l.access)
  const removed = await registerPhone(app, (await login('p14@example.com')).access, 'Phone to remove')
  assert.equal((await call(app, 'DELETE', `/v1/devices/${removed.id}`, { token: l.access })).status, 204)
  const pc = await newPcOffer(app)
  const r = await call(app, 'POST', `/v1/pc-offers/${pc.offer.offer_id}/claim`, {
    token: l.access,
    body: { phone_device_id: removed.id },
  })
  assert.equal(r.status, 403)
  assert.equal(r.body.error.code, 'forbidden')
  const ok = await call(app, 'POST', `/v1/pc-offers/${pc.offer.offer_id}/claim`, {
    token: l.access,
    body: { phone_device_id: phone.id },
  })
  assert.equal(ok.status, 200, 'the code was not consumed, a phone in the account can still scan it')
})

test('P15 the account already has 5 PCs: the 6th scan gets 422 limit_reached (APE4)', async () => {
  const l = await login('p15@example.com')
  const phone = await phoneFor(app, l.access)
  for (let i = 0; i < 5; i++) await claimPc(app, l.access, phone, `PC ${i + 1}`)
  const sixth = await newPcOffer(app, 'Sixth PC')
  const r = await call(app, 'POST', `/v1/pc-offers/${sixth.offer.offer_id}/claim`, {
    token: l.access,
    body: { phone_device_id: phone.id },
  })
  assert.equal(r.status, 422)
  assert.equal(r.body.error.code, 'limit_reached')
})

test('P16 the phone id does not belong to this account: 404 (does not leak other people\'s devices)', async () => {
  const mine = await login('p16-a@example.com')
  const theirs = await login('p16-b@example.com')
  const theirPhone = await phoneFor(app, theirs.access)
  const pc = await newPcOffer(app)
  const r = await call(app, 'POST', `/v1/pc-offers/${pc.offer.offer_id}/claim`, {
    token: mine.access,
    body: { phone_device_id: theirPhone.id },
  })
  assert.equal(r.status, 404)
})

test('P17 scanning to connect requires login: no session is 401', async () => {
  const pc = await newPcOffer(app)
  const r = await call(app, 'POST', `/v1/pc-offers/${pc.offer.offer_id}/claim`, { body: { phone_device_id: uid('d') } })
  assert.equal(r.status, 401)
})
