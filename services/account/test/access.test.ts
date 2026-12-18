// Group S: pairing protocol v3, the various account and pairing cases S1-S17.
// Group E: error codes of the access request, switch and sign-out-and-clear endpoints.
// Endpoints: POST /v1/phones, POST /v1/pc-offers/:id/claim, GET /v1/pc-offers/:id (other_phones),
// GET/POST /v1/access-requests, POST /v1/access-requests/:id/allow, /deny, PATCH /v1/devices/:id (require_approval),
// GET /v1/access, GET /v1/notices, POST /v1/auth/logout (forget_device_id), DELETE /v1/devices/:id, GET /v1/devices (access).
// "PC auto-approves" and "one prompt at a time" are PC client rules; the server side here only tests: request and switch state on the server is right, and a PC that signs approves.

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import {
  allowSignature,
  brokerConnect,
  Clock,
  call,
  claimPc,
  commitValue,
  dbQuery,
  deviceCredentials,
  deviceRequest,
  emailLogin,
  makeApp,
  makeDeviceKeys,
  type Pc,
  type Phone,
  pcallowMessage,
  randomNonce,
  registerPhone,
  resetDb,
  safetyDigits,
  sleep,
  uid,
  verifyWith,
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

const MIN = 60 * 1000
const DAY = 24 * 3600 * 1000

// ---------- small helpers ----------

// New phone: log in with this e-mail and register a new device (v3: straight to active)
async function newPhone(
  email: string,
  label = 'New phone',
  platform = 'ios',
): Promise<Phone & { access: string; refresh: string }> {
  const l = await emailLogin(app, email)
  const p = await registerPhone(app, l.access, label, platform)
  assert.equal(p.status, 'active', 'v3: logging in joins the account')
  return { ...p, access: l.access, refresh: l.refresh }
}

// A removed phone acts with its original session: registering with a new device id and refreshing the token should both be 401
async function assertSessionDead(phone: { access: string; refresh: string }) {
  const k = makeDeviceKeys()
  const again = await call(app, 'POST', '/v1/phones', {
    token: phone.access,
    body: {
      device_id: uid('d'),
      sign_public_key: k.signPub,
      agree_public_key: k.agreePub,
      label: 'new id',
      platform: 'ios',
    },
  })
  assert.equal(again.status, 401, 'the original session cannot register again with a new id')
  assert.equal((await call(app, 'GET', '/v1/me', { token: phone.access })).status, 401)
  assert.equal(
    (await call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: phone.refresh } })).status,
    401,
    'the refresh token is void too',
  )
}

// The account has one phone (the first) and one PC (the one it scanned)
async function account(email: string, pcLabel = 'Study Mac') {
  const a = await newPhone(email, 'My iPhone')
  const pc = await claimPc(app, a.access, a, pcLabel)
  return { a, pc }
}

async function accessOf(phone: Phone): Promise<Record<string, any>> {
  const r = await deviceRequest(app, phone, 'GET', '/v1/access')
  assert.equal(r.status, 200, r.raw)
  return Object.fromEntries(r.body.pcs.map((p: any) => [p.pc_device_id, p]))
}

async function pendingOf(pc: Pc) {
  const r = await deviceRequest(app, pc, 'GET', '/v1/access-requests')
  assert.equal(r.status, 200, r.raw)
  return r.body as { requests: any[]; require_approval: boolean }
}

async function requestFor(pc: Pc, phone: Phone) {
  const r = (await pendingOf(pc)).requests.find((x) => x.phone_device_id === phone.id)
  assert.ok(r, 'the PC should have a request from this phone')
  return r
}

const allow = (pc: Pc, requestId: string, phone: Phone) =>
  deviceRequest(app, pc, 'POST', `/v1/access-requests/${requestId}/allow`, {
    signature: allowSignature(pc, requestId, phone),
  })
const deny = (pc: Pc, requestId: string) => deviceRequest(app, pc, 'POST', `/v1/access-requests/${requestId}/deny`, {})
const setSwitch = (pc: Pc, on: boolean) =>
  deviceRequest(app, pc, 'PATCH', `/v1/devices/${pc.id}`, { require_approval: on })

async function pairStatus(pc: Pc, phone: Phone): Promise<string | undefined> {
  return (
    await dbQuery('SELECT status FROM pairings WHERE pc_device_id = $1 AND phone_device_id = $2', [pc.id, phone.id])
  )[0]?.status
}

async function noticesOf(dev: { id: string; keys: any }, after = '0') {
  const r = await deviceRequest(app, dev, 'GET', `/v1/notices?after=${after}`)
  assert.equal(r.status, 200, r.raw)
  return r.body as { notices: any[]; next: string }
}

// The phone sends one message to the PC's inbox with its own MQTT credential: it only goes through if the broker has the ACL for this pair
async function canPublish(phone: Phone, pc: Pc): Promise<string> {
  const cred = await deviceCredentials(app, phone)
  const c = await brokerConnect(cred.mqtt_username, cred.mqtt_password)
  try {
    return await c.publishAsync(`pp/v1/d/${pc.id}/from/${phone.id}/ctl`, 'x', { qos: 1 }).then(
      () => 'sent',
      (e: Error) => e.message,
    )
  } finally {
    await c.endAsync(true).catch(() => {})
  }
}

// The same phone (the same device id and key) registers once more with a new session
const reRegister = (access: string, phone: Phone) =>
  call(app, 'POST', '/v1/phones', {
    token: access,
    body: {
      device_id: phone.id,
      sign_public_key: phone.keys.signPub,
      agree_public_key: phone.keys.agreePub,
      label: phone.label,
      platform: 'ios',
    },
  })

// ---------- S1-S17 ----------

test('S1 first phone: after login no PC and no request; scan the PC code, the PC joins the account and this phone can use it right away (pairing, ACL, /v1/access is active, no approval signature)', async () => {
  const a = await newPhone('s1@example.com', 'iPhone 15')
  assert.deepEqual(Object.keys(await accessOf(a)), [])
  const pc = await claimPc(app, a.access, a, 'Study Mac')
  assert.equal(await pairStatus(pc, a), 'active')
  const row = (await accessOf(a))[pc.id]
  assert.equal(row.state, 'active')
  assert.equal(row.request_id, null)
  assert.equal(row.pc_signature, null, 'trust from scanning comes from the QR code, there is no approval signature')
  assert.equal(row.pc_sign_public_key, pc.keys.signPub)
  assert.equal(row.pc_agree_public_key, pc.keys.agreePub)
  assert.equal(row.label, 'Study Mac')
  assert.equal(row.require_approval, true, 'the switch is on by default for a new PC')
  // Can also be read with the login session (found by the phone registered by this login)
  const bySession = await call(app, 'GET', '/v1/access', { token: a.access })
  assert.equal(bySession.status, 200)
  assert.equal(bySession.body.pcs[0].state, 'active')
  const reqs = await pendingOf(pc)
  assert.deepEqual(reqs.requests, [])
  assert.equal(reqs.require_approval, true)
  assert.equal(await canPublish(a, pc), 'sent', 'the broker has the ACL for this pair')
})

test('S2 a phone already in use adds a new PC (scans its code): the new PC joins the account and the scanning phone can use it right away', async () => {
  const { a, pc } = await account('s2@example.com')
  const pc2 = await claimPc(app, a.access, a, 'Living room Mac')
  assert.equal(await pairStatus(pc2, a), 'active')
  const rows = await accessOf(a)
  assert.equal(rows[pc.id].state, 'active')
  assert.equal(rows[pc2.id].state, 'active')
  assert.equal(await canPublish(a, pc2), 'sent')
})

test('S3 when adding a new PC and the account has other phones: "connected" lists them (other_phones, with request id and public key), no pairing yet (same with the switch off); ticked ones work after approval, unticked ones count as not allowed', async () => {
  const { a } = await account('s3@example.com')
  const b = await newPhone('s3@example.com', 'Old iPhone', 'ios')
  const c = await newPhone('s3@example.com', 'Pixel 9', 'android')
  const pc2 = await claimPc(app, a.access, a, 'New Mac')
  const view = await deviceRequest(app, pc2, 'GET', `/v1/pc-offers/${pc2.offerId}`)
  assert.equal(view.body.claimed.phone_device_id, a.id)
  const others = view.body.claimed.other_phones
  assert.deepEqual(
    others.map((o: any) => o.phone_device_id).sort(),
    [b.id, c.id].sort(),
    'lists the other two, not the one that scanned',
  )
  const ob = others.find((o: any) => o.phone_device_id === b.id)
  const oc = others.find((o: any) => o.phone_device_id === c.id)
  assert.match(ob.request_id, /^ar_[a-f0-9]{24}$/)
  assert.equal(ob.phone_label, 'Old iPhone')
  assert.equal(oc.phone_platform, 'android')
  assert.equal(ob.phone_sign_public_key, b.keys.signPub)
  assert.equal(ob.phone_agree_public_key, b.keys.agreePub)
  assert.ok('last_seen_at' in ob)
  // Not ticked yet: not paired; the pending request is pc_join
  assert.equal(await pairStatus(pc2, b), undefined)
  assert.equal((await requestFor(pc2, b)).origin, 'pc_join')
  assert.equal((await accessOf(b))[pc2.id].state, 'waiting')
  // pc_join is not auto-approved: even with the PC switch off it stays waiting (needs ticking on the "connected" screen)
  assert.equal((await setSwitch(pc2, false)).status, 200)
  assert.equal((await accessOf(b))[pc2.id].state, 'waiting')
  // Tap "Done": ticked b is approved (signature), unticked c is refused
  assert.equal((await allow(pc2, ob.request_id, b)).status, 200)
  assert.equal((await deny(pc2, oc.request_id)).status, 200)
  const rb = (await accessOf(b))[pc2.id]
  assert.equal(rb.state, 'active')
  assert.ok(
    verifyWith(
      pc2.keys.signPub,
      pcallowMessage(ob.request_id, pc2.id, b.id, b.keys.signPub, b.keys.agreePub),
      rb.pc_signature,
    ),
    'the phone can verify the approval signature with the PC public key',
  )
  assert.equal((await accessOf(c))[pc2.id].state, 'denied')
  assert.equal(await pairStatus(pc2, c), undefined, 'unticked ones are not paired')
  const again = await deviceRequest(app, pc2, 'GET', `/v1/pc-offers/${pc2.offerId}`)
  assert.deepEqual(again.body.claimed.other_phones, [], 'handled ones are no longer listed')
  assert.equal(await canPublish(b, pc2), 'sent')
  assert.notEqual(await canPublish(c, pc2), 'sent')
})

test('S4 new phone logs in, PC switch on, person at the PC: the phone sees waiting, the PC has a request (model, platform, login method, public key); both sides compute the same check number; works after tapping allow', async () => {
  const { pc } = await account('s4@example.com')
  await pendingOf(pc) // the PC is on (long poll), counts as online
  const b = await newPhone('s4@example.com', 'Pixel 9', 'android')
  const mine = (await accessOf(b))[pc.id]
  assert.equal(mine.state, 'waiting')
  assert.equal(mine.online, true)
  assert.equal(mine.require_approval, true)
  assert.equal(mine.pc_signature, null)
  const r = await requestFor(pc, b)
  assert.equal(r.request_id, mine.request_id)
  assert.equal(r.origin, 'phone_join')
  assert.equal(r.phone_label, 'Pixel 9')
  assert.equal(r.phone_platform, 'android')
  assert.equal(r.login_method, 'email')
  assert.match(r.requested_at, /^\d{4}-\d\d-\d\dT/)
  // Check number (lock first, then reveal; details in safety.test.ts): phone locks -> PC reveals a random number -> phone reveals
  const np = randomNonce()
  const nc = randomNonce()
  assert.equal(
    (
      await deviceRequest(app, b, 'POST', `/v1/access-requests/${mine.request_id}/commit`, {
        phone_commit: commitValue(mine.request_id, b.keys.signPub, b.keys.agreePub, np),
      })
    ).status,
    200,
  )
  assert.equal(
    (await deviceRequest(app, pc, 'POST', `/v1/access-requests/${r.request_id}/pc-nonce`, { pc_nonce: nc })).status,
    200,
  )
  const seen = (await accessOf(b))[pc.id]
  assert.equal(seen.pc_nonce, nc)
  assert.equal(
    (await deviceRequest(app, b, 'POST', `/v1/access-requests/${mine.request_id}/reveal`, { phone_nonce: np })).status,
    200,
  )
  const r2 = await requestFor(pc, b)
  // The phone uses its own public key + the PC public key from the server, the PC uses its own public key + the phone public key in the request
  const onPhone = safetyDigits({
    requestId: mine.request_id,
    phoneSign: b.keys.signPub,
    phoneAgree: b.keys.agreePub,
    pcSign: seen.pc_sign_public_key,
    pcAgree: seen.pc_agree_public_key,
    phoneNonce: np,
    pcNonce: seen.pc_nonce,
  })
  const onPc = safetyDigits({
    requestId: r2.request_id,
    phoneSign: r2.phone_sign_public_key,
    phoneAgree: r2.phone_agree_public_key,
    pcSign: pc.keys.signPub,
    pcAgree: pc.keys.agreePub,
    phoneNonce: r2.phone_nonce,
    pcNonce: nc,
  })
  assert.equal(onPhone, onPc)
  assert.match(onPhone, /^\d{6}$/)
  // Before allowing: the phone is in the account and can get credentials, but the broker has no ACL with this PC
  assert.equal(await pairStatus(pc, b), undefined)
  assert.notEqual(await canPublish(b, pc), 'sent')
  const ok = await allow(pc, r.request_id, b)
  assert.equal(ok.status, 200)
  assert.deepEqual(ok.body, { request_id: r.request_id, status: 'allowed', phone_device_id: b.id })
  const after = (await accessOf(b))[pc.id]
  assert.equal(after.state, 'active')
  assert.equal(after.request_id, r.request_id)
  assert.ok(
    verifyWith(
      pc.keys.signPub,
      pcallowMessage(r.request_id, pc.id, b.id, b.keys.signPub, b.keys.agreePub),
      after.pc_signature,
    ),
  )
  assert.deepEqual((await pendingOf(pc)).requests, [])
  assert.equal(await canPublish(b, pc), 'sent')
})

test('S4b a request pending in the PC long poll: a new phone logging in within wait returns at once', async () => {
  const { pc } = await account('s4b@example.com')
  const waiting = deviceRequest(app, pc, 'GET', '/v1/access-requests?wait=10')
  setTimeout(() => newPhone('s4b@example.com', 'Late phone').catch(() => {}), 300)
  const started = Date.now()
  const r = await waiting
  assert.equal(r.status, 200)
  assert.equal(r.body.requests.length, 1)
  assert.equal(r.body.requests[0].phone_label, 'Late phone')
  assert.ok(Date.now() - started < 8000, 'returns as soon as there is a request, without waiting the full 10 seconds')
})

test('S5 switch on, person not at the PC: the request stays pending without expiring (still there after 30 days), and can be allowed on return to the PC', async () => {
  const { pc } = await account('s5@example.com')
  const b = await newPhone('s5@example.com', 'Borrowed phone')
  clock.advance(30 * DAY)
  const mine = (await accessOf(b))[pc.id]
  assert.equal(mine.state, 'waiting')
  assert.equal(mine.online, false, 'the PC has not called the API for 30 days, not online')
  const r = await requestFor(pc, b)
  assert.equal(r.request_id, mine.request_id)
  assert.equal((await allow(pc, r.request_id, b)).status, 200)
  assert.equal((await accessOf(b))[pc.id].state, 'active')
})

test('S6 switch off: a new phone sees waiting_pc_online (works once the PC is online); while the PC is offline the request waits, and once online it is approved and works', async () => {
  const { pc } = await account('s6@example.com')
  const sw = await setSwitch(pc, false)
  assert.equal(sw.status, 200)
  assert.equal(sw.body.require_approval, false)
  clock.advance(2 * MIN) // the PC is shut down: no API call for 2 minutes
  const b = await newPhone('s6@example.com', 'New phone')
  const offline = (await accessOf(b))[pc.id]
  assert.equal(offline.state, 'waiting_pc_online')
  assert.equal(offline.online, false)
  assert.equal(offline.require_approval, false)
  // The PC comes online: gets the pending request, the switch is off, auto-approve (client rule: allow after signing)
  const list = await pendingOf(pc)
  assert.equal(list.require_approval, false)
  const r = list.requests.find((x) => x.phone_device_id === b.id)
  assert.equal((await accessOf(b))[pc.id].online, true)
  assert.equal((await allow(pc, r.request_id, b)).status, 200)
  assert.equal((await accessOf(b))[pc.id].state, 'active')
})

test('S6b online in the device list and /v1/access use the same rule: a PC that called the API with a device signature within 90 seconds is online (HTTP long poll alone counts too); last_seen_at follows signed calls too', async () => {
  const { a, pc } = await account('s6b@example.com')
  const before = (await call(app, 'GET', '/v1/devices', { token: a.access })).body.devices.find(
    (d: any) => d.id === pc.id,
  )
  assert.equal(before.online, false, 'after scanning the PC has not called the API yet')
  assert.equal(before.last_seen_at, null)
  await pendingOf(pc) // the PC long-polls once
  const list = (await call(app, 'GET', '/v1/devices', { token: a.access })).body.devices
  const row = list.find((d: any) => d.id === pc.id)
  assert.equal(row.online, true)
  assert.match(row.last_seen_at, /^\d{4}-\d\d-\d\dT\d\d:00:00/)
  assert.equal(row.online, (await accessOf(a))[pc.id].online, 'both sides agree')
  clock.advance(2 * MIN)
  const later = (await call(app, 'GET', '/v1/devices', { token: a.access })).body.devices.find(
    (d: any) => d.id === pc.id,
  )
  assert.equal(later.online, false)
  assert.equal(later.online, (await accessOf(a))[pc.id].online)
})

test('S7 two PCs in the account, one with the switch on and one off: the one that is off works once approved, the one that is on still waits for allow; each on its own', async () => {
  const { a, pc } = await account('s7@example.com', 'Switch-on Mac')
  const pcOff = await claimPc(app, a.access, a, 'Switch-off Mac')
  await setSwitch(pcOff, false)
  const b = await newPhone('s7@example.com', 'New phone')
  let rows = await accessOf(b)
  assert.equal(rows[pc.id].state, 'waiting')
  assert.equal(rows[pcOff.id].state, 'waiting_pc_online')
  assert.notEqual(rows[pc.id].request_id, rows[pcOff.id].request_id, 'one request per PC')
  assert.equal((await allow(pcOff, rows[pcOff.id].request_id, b)).status, 200)
  rows = await accessOf(b)
  assert.equal(rows[pcOff.id].state, 'active')
  assert.equal(rows[pc.id].state, 'waiting')
  assert.equal((await deny(pc, rows[pc.id].request_id)).status, 200)
  rows = await accessOf(b)
  assert.equal(rows[pc.id].state, 'denied')
  assert.equal(rows[pcOff.id].state, 'active', 'not allowing one does not affect the other')
})

test('S8 any new phone login: other phones and PCs in the account get a login alert (model, platform, login method, time), the new phone itself does not; cursor, long poll, 7 days', async () => {
  const { a, pc } = await account('s8@example.com')
  const before = await noticesOf(a)
  assert.deepEqual(before.notices, [], 'when the first phone joined the account there was no other device to alert')
  const polling = deviceRequest(app, pc, 'GET', `/v1/notices?after=0&wait=10`)
  let b!: Awaited<ReturnType<typeof newPhone>>
  setTimeout(() => newPhone('s8@example.com', 'Pixel 9', 'android').then((x) => (b = x)), 300)
  const started = Date.now()
  const got = await polling
  assert.ok(Date.now() - started < 8000, 'returns as soon as there is an alert')
  assert.equal(got.body.notices.length, 1)
  const n = got.body.notices[0]
  assert.match(n.notice_id, /^n_[a-f0-9]{24}$/)
  assert.equal(n.kind, 'login')
  assert.equal(n.phone_label, 'Pixel 9')
  assert.equal(n.phone_platform, 'android')
  assert.equal(n.login_method, 'email')
  assert.match(n.at, /^\d{4}-\d\d-\d\dT/)
  while (!b) await sleep(20)
  assert.equal(n.phone_device_id, b.id)
  // Other phones: both the device signature and the login session can fetch
  const onA = await noticesOf(a)
  assert.equal(onA.notices.length, 1)
  assert.equal(onA.notices[0].phone_device_id, b.id)
  const bySession = await call(app, 'GET', '/v1/notices', { token: a.access })
  assert.equal(bySession.body.notices[0].phone_device_id, b.id)
  assert.deepEqual((await noticesOf(b)).notices, [], 'the new phone itself does not get it')
  // Cursor: nothing new after after=next
  const later = await noticesOf(a, onA.next)
  assert.deepEqual(later.notices, [])
  assert.equal(later.next, onA.next)
  // Not given any more after 7 days
  clock.advance(8 * DAY)
  assert.deepEqual((await noticesOf(a)).notices, [])
})

test('S9 tapping "not me, remove" on a login alert: the new phone is removed from the account, all PCs cannot be used, its pending requests are void (cancelled), credentials cannot be obtained', async () => {
  const { a, pc } = await account('s9@example.com')
  const pc2 = await claimPc(app, a.access, a, 'Second Mac')
  const b = await newPhone('s9@example.com', 'Unknown phone')
  const r1 = await requestFor(pc, b)
  const r2 = await requestFor(pc2, b)
  assert.equal((await allow(pc, r1.request_id, b)).status, 200) // one has already tapped allow
  // The login alert pops up on the PC -> "not me, remove" (the PC's device signature)
  const n = (await noticesOf(pc)).notices.find((x) => x.phone_device_id === b.id)
  assert.ok(n)
  assert.equal((await deviceRequest(app, pc, 'DELETE', `/v1/devices/${n.phone_device_id}`)).status, 204)
  assert.equal(await pairStatus(pc, b), 'revoked')
  const row = (await dbQuery('SELECT status FROM access_requests WHERE id = $1', [r2.request_id]))[0]
  assert.equal(row.status, 'cancelled', 'the pending request is void')
  assert.deepEqual((await pendingOf(pc2)).requests, [])
  const late = await allow(pc2, r2.request_id, b)
  assert.equal(late.status, 410)
  assert.equal(late.body.error.code, 'expired')
  await assert.rejects(deviceCredentials(app, b), /403/)
  const list = await call(app, 'GET', '/v1/devices', { token: a.access })
  assert.equal(list.body.devices.find((d: any) => d.id === b.id).status, 'revoked')
  await assertSessionDead(b)
})

test('S9b removing a phone (session or device signature) voids its login session too: the original session registering with a new id gets 401, refresh 401, no more login alerts; the remover\'s own session works as usual; logging in again afterwards still works (S14)', async () => {
  const { a, pc } = await account('s9b@example.com')
  const b = await newPhone('s9b@example.com', 'Removed by phone')
  const c = await newPhone('s9b@example.com', 'Removed by PC')
  assert.equal((await call(app, 'DELETE', `/v1/devices/${b.id}`, { token: a.access })).status, 204)
  assert.equal((await deviceRequest(app, pc, 'DELETE', `/v1/devices/${c.id}`)).status, 204)
  const before = (await noticesOf(a)).notices.length
  await assertSessionDead(b)
  await assertSessionDead(c)
  assert.equal((await noticesOf(a)).notices.length, before, 'no more login alerts')
  assert.equal((await call(app, 'GET', '/v1/me', { token: a.access })).status, 200, 'the remover\'s own session is unaffected')
  assert.equal(
    (
      await dbQuery(
        "SELECT count(*)::int AS n FROM devices WHERE account_id = (SELECT account_id FROM devices WHERE id = $1) AND kind = 'phone' AND status = 'active'",
        [a.id],
      )
    )[0].n,
    1,
  )
  // Logging in again (a new session) can still get in by the rules and must go through allow again
  const back = await newPhone('s9b@example.com', 'Logged in again')
  assert.equal((await accessOf(back))[pc.id].state, 'waiting')
})

test('S10 tapping "not allowed" on the PC: the new phone cannot use this PC (denied) and stays in the account; other PCs follow the rules; in the PC\'s device list this phone is denied', async () => {
  const { a, pc } = await account('s10@example.com')
  const pc2 = await claimPc(app, a.access, a, 'Second Mac')
  const b = await newPhone('s10@example.com', 'New phone')
  const r = await requestFor(pc, b)
  const no = await deny(pc, r.request_id)
  assert.equal(no.status, 200)
  assert.deepEqual(no.body, { request_id: r.request_id, status: 'denied' })
  let rows = await accessOf(b)
  assert.equal(rows[pc.id].state, 'denied')
  assert.equal(rows[pc.id].request_id, r.request_id)
  assert.equal(rows[pc2.id].state, 'waiting')
  assert.equal(await pairStatus(pc, b), undefined)
  // Still in the account: active, can get credentials
  const list = await call(app, 'GET', '/v1/devices', { token: a.access })
  assert.equal(list.body.devices.find((d: any) => d.id === b.id).status, 'active')
  assert.ok(!('access' in list.body.devices.find((d: any) => d.id === b.id)), 'a session call has no access field')
  assert.equal((await deviceCredentials(app, b)).mqtt_username, b.id)
  // The PC's device list (APDM2): whether this PC can be used
  const onPc = await deviceRequest(app, pc, 'GET', '/v1/devices')
  assert.equal(onPc.body.devices.find((d: any) => d.id === b.id).access, 'denied')
  assert.equal(onPc.body.devices.find((d: any) => d.id === a.id).access, 'active')
  assert.equal(onPc.body.devices.find((d: any) => d.id === pc.id).require_approval, true)
  assert.ok(!('require_approval' in onPc.body.devices.find((d: any) => d.id === b.id)), 'a phone has no switch')
  const onPc2 = await deviceRequest(app, pc2, 'GET', '/v1/devices')
  assert.equal(onPc2.body.devices.find((d: any) => d.id === b.id).access, 'waiting')
  // Other PCs follow the rules
  assert.equal((await allow(pc2, rows[pc2.id].request_id, b)).status, 200)
  rows = await accessOf(b)
  assert.equal(rows[pc2.id].state, 'active')
  assert.equal(rows[pc.id].state, 'denied')
})

test('S11 switch turned from off to on: phones that already work keep working (pairing untouched); ones added afterwards need approval', async () => {
  const { pc } = await account('s11@example.com')
  await setSwitch(pc, false)
  const b = await newPhone('s11@example.com', 'Earlier phone')
  assert.equal((await allow(pc, (await requestFor(pc, b)).request_id, b)).status, 200)
  const on = await setSwitch(pc, true)
  assert.equal(on.body.require_approval, true)
  assert.equal((await accessOf(b))[pc.id].state, 'active')
  assert.equal(await pairStatus(pc, b), 'active')
  const c = await newPhone('s11@example.com', 'Later phone')
  assert.equal((await accessOf(c))[pc.id].state, 'waiting')
})

test('S12 switch turned from on to off: pending requests become waiting_pc_online and the PC approves them; so do new phones afterwards; ones tapped "not allowed" still cannot be used and are not in the pending list', async () => {
  const { pc } = await account('s12@example.com')
  const b = await newPhone('s12@example.com', 'Pending phone')
  const c = await newPhone('s12@example.com', 'Not-allowed phone')
  assert.equal((await deny(pc, (await requestFor(pc, c)).request_id)).status, 200)
  assert.equal((await setSwitch(pc, false)).status, 200)
  assert.equal((await accessOf(b))[pc.id].state, 'waiting_pc_online')
  assert.equal((await accessOf(c))[pc.id].state, 'denied')
  const list = await pendingOf(pc)
  assert.equal(list.require_approval, false)
  assert.deepEqual(
    list.requests.map((r) => r.phone_device_id),
    [b.id],
    'ones tapped not allowed are not in the pending list',
  )
  // The PC approves everything pending (client rule)
  for (const r of list.requests) assert.equal((await allow(pc, r.request_id, b)).status, 200)
  assert.equal((await accessOf(b))[pc.id].state, 'active')
  assert.equal((await accessOf(c))[pc.id].state, 'denied', 'turning the switch off does not release it')
  const d = await newPhone('s12@example.com', 'Later phone')
  assert.equal((await accessOf(d))[pc.id].state, 'waiting_pc_online')
})

test('S13 an allowed phone signs out and logs in to the same account again: the same device 200 new:false, usable right away; no login alert, no new request; requests pending before sign-out keep waiting', async () => {
  const { a, pc } = await account('s13@example.com')
  const pc2 = await claimPc(app, a.access, a, 'Second Mac')
  const b = await newPhone('s13@example.com', 'My new phone')
  const r1 = await requestFor(pc, b)
  const r2 = await requestFor(pc2, b)
  assert.equal((await allow(pc, r1.request_id, b)).status, 200)
  assert.equal((await call(app, 'POST', '/v1/auth/logout', { token: b.access, body: {} })).status, 204)
  assert.equal((await call(app, 'GET', '/v1/me', { token: b.access })).status, 401, 'session void')
  assert.equal(await pairStatus(pc, b), 'active', 'signing out does not touch pairings')
  const noticesBefore = (await noticesOf(a)).notices.length
  const requestsBefore = (
    await dbQuery('SELECT count(*)::int AS n FROM access_requests WHERE phone_device_id = $1', [b.id])
  )[0].n
  const again = await emailLogin(app, 's13@example.com')
  const r = await reRegister(again.access, b)
  assert.equal(r.status, 200)
  assert.equal(r.body.new, false)
  assert.equal(r.body.device.status, 'active')
  assert.ok(!('approval' in r.body), 'the v2 approval field is gone')
  assert.equal((await noticesOf(a)).notices.length, noticesBefore, 'logging in again sends no login alert')
  assert.equal(
    (await dbQuery('SELECT count(*)::int AS n FROM access_requests WHERE phone_device_id = $1', [b.id]))[0].n,
    requestsBefore,
    'no new request',
  )
  const rows = (await call(app, 'GET', '/v1/access', { token: again.access })).body.pcs
  const byPc = Object.fromEntries(rows.map((p: any) => [p.pc_device_id, p]))
  assert.equal(byPc[pc.id].state, 'active', 'usable right away, no need to allow again')
  assert.equal(byPc[pc2.id].state, 'waiting')
  assert.equal(byPc[pc2.id].request_id, r2.request_id, 'the request pending before sign-out keeps waiting')
})

test('S14 a removed phone logs in again: the old device id cannot get in (409); with a new id it rejoins the account, every PC goes through the process again, login alerts are sent as usual', async () => {
  const { a, pc } = await account('s14@example.com')
  const b = await newPhone('s14@example.com', 'Phone to remove')
  assert.equal((await allow(pc, (await requestFor(pc, b)).request_id, b)).status, 200)
  assert.equal((await call(app, 'DELETE', `/v1/devices/${b.id}`, { token: a.access })).status, 204)
  const l = await emailLogin(app, 's14@example.com')
  const old = await reRegister(l.access, b)
  assert.equal(old.status, 409)
  assert.equal(old.body.error.code, 'device_revoked')
  const b2 = await registerPhone(app, l.access, 'Phone to remove')
  assert.equal((await accessOf(b2))[pc.id].state, 'waiting', 'a PC with the switch on must allow again')
  assert.equal((await requestFor(pc, b2)).origin, 'phone_join')
  assert.ok(
    (await noticesOf(a)).notices.some((n) => n.phone_device_id === b2.id),
    'counts as a new device, sends a login alert',
  )
})

test('S15 a borrowed phone, when done, "signs out and clears everything": session void, phone removed from the account, pairings revoked, pending requests void; a phone registered by another session cannot be cleared this way (404, nothing happens)', async () => {
  const { a, pc } = await account('s15@example.com')
  const pc2 = await claimPc(app, a.access, a, 'Second Mac')
  const b = await newPhone('s15@example.com', 'Borrowed phone')
  assert.equal((await allow(pc, (await requestFor(pc, b)).request_id, b)).status, 200)
  const r2 = await requestFor(pc2, b)
  // Another session cannot clear this phone
  const wrong = await call(app, 'POST', '/v1/auth/logout', { token: a.access, body: { forget_device_id: b.id } })
  assert.equal(wrong.status, 404)
  assert.equal((await call(app, 'GET', '/v1/me', { token: a.access })).status, 200, 'on 404 the session is untouched')
  const badFmt = await call(app, 'POST', '/v1/auth/logout', { token: b.access, body: { forget_device_id: 'x' } })
  assert.equal(badFmt.status, 400)
  // The borrowed phone signs out and clears itself
  const out = await call(app, 'POST', '/v1/auth/logout', { token: b.access, body: { forget_device_id: b.id } })
  assert.equal(out.status, 204)
  await assertSessionDead(b)
  const list = await call(app, 'GET', '/v1/devices', { token: a.access })
  assert.equal(list.body.devices.find((d: any) => d.id === b.id).status, 'revoked')
  assert.equal(await pairStatus(pc, b), 'revoked')
  assert.equal(
    (await dbQuery('SELECT status FROM access_requests WHERE id = $1', [r2.request_id]))[0].status,
    'cancelled',
  )
  await assert.rejects(deviceCredentials(app, b), /403/)
})

test('S16 new phone logs in when the account already has 5 phones: 422 limit_reached with a phones list (longest offline first); after the new phone removes one with its own session, retrying with the same Idempotency-Key gets in', async () => {
  const phones = []
  for (let i = 0; i < 5; i++) phones.push(await newPhone('s16@example.com', `Phone ${i + 1}`))
  clock.advance(61 * MIN) // one e-mail may request at most 5 verification codes per hour (L5), the 6th login goes into the next hour
  await deviceRequest(app, phones[0], 'GET', '/v1/access') // phone 1 was online most recently
  const l = await emailLogin(app, 's16@example.com')
  const keys = makeDeviceKeys()
  const body = {
    device_id: uid('d'),
    sign_public_key: keys.signPub,
    agree_public_key: keys.agreePub,
    label: 'Sixth',
    platform: 'ios',
  }
  const headers = { 'idempotency-key': 's16-key' }
  const full = await call(app, 'POST', '/v1/phones', { token: l.access, body, headers })
  assert.equal(full.status, 422)
  assert.equal(full.body.error.code, 'limit_reached')
  assert.equal(full.body.phones.length, 5)
  for (const p of full.body.phones) assert.deepEqual(Object.keys(p).sort(), ['id', 'label', 'last_seen_at'])
  assert.equal(full.body.phones.at(-1).id, phones[0].id, 'the most recently online is last')
  assert.ok(full.body.phones.at(-1).last_seen_at)
  const del = await call(app, 'DELETE', `/v1/devices/${full.body.phones[0].id}`, { token: l.access })
  assert.equal(del.status, 204)
  const ok = await call(app, 'POST', '/v1/phones', { token: l.access, body, headers })
  assert.equal(ok.status, 201)
  assert.equal(ok.body.new, true)
})

test('S17 a phone tapped "not allowed", then "allow it to use this PC" on the PC: reopen starts again and then approves, and it works', async () => {
  const { pc } = await account('s17@example.com')
  const b = await newPhone('s17@example.com', 'Refused phone')
  assert.equal((await deny(pc, (await requestFor(pc, b)).request_id)).status, 200)
  const re = await deviceRequest(app, pc, 'POST', '/v1/access-requests', { phone_device_id: b.id })
  assert.equal(re.status, 201)
  assert.equal(re.body.origin, 'reopen')
  assert.equal(re.body.phone_device_id, b.id)
  assert.equal(re.body.phone_sign_public_key, b.keys.signPub)
  assert.equal((await accessOf(b))[pc.id].state, 'waiting')
  assert.equal((await allow(pc, re.body.request_id, b)).status, 200)
  assert.equal((await accessOf(b))[pc.id].state, 'active')
  assert.equal(await pairStatus(pc, b), 'active')
  const dup = await deviceRequest(app, pc, 'POST', '/v1/access-requests', { phone_device_id: b.id })
  assert.equal(dup.status, 409)
  assert.equal(dup.body.error.code, 'already_linked')
})

test('S17b "allow later" with the switch off: reopen is waiting too (the number must be checked on the PC before allow), not waiting_pc_online; in the PC\'s pending list it is reopen', async () => {
  const { pc } = await account('s17b@example.com')
  const b = await newPhone('s17b@example.com', 'Refused phone')
  assert.equal((await deny(pc, (await requestFor(pc, b)).request_id)).status, 200)
  assert.equal((await setSwitch(pc, false)).status, 200)
  const re = await deviceRequest(app, pc, 'POST', '/v1/access-requests', { phone_device_id: b.id })
  assert.equal(re.status, 201, re.raw)
  assert.equal(re.body.origin, 'reopen')
  const mine = (await accessOf(b))[pc.id]
  assert.equal(mine.state, 'waiting')
  assert.equal(mine.origin, 'reopen')
  const list = await pendingOf(pc)
  assert.equal(list.require_approval, false)
  assert.deepEqual(
    list.requests.map((r) => [r.phone_device_id, r.origin]),
    [[b.id, 'reopen']],
  )
})

// ---------- error codes ----------

test('E1 a bad approval signature: 401, the request stays pending; signed with another key, a swapped phone public key, or another request id all fail', async () => {
  const { pc } = await account('e1@example.com')
  const b = await newPhone('e1@example.com')
  const r = await requestFor(pc, b)
  const path = `/v1/access-requests/${r.request_id}/allow`
  const otherKey = await deviceRequest(app, pc, 'POST', path, {
    signature: allowSignature({ id: pc.id, keys: makeDeviceKeys() }, r.request_id, b),
  })
  assert.equal(otherKey.status, 401)
  assert.equal(otherKey.body.error.code, 'unauthenticated')
  const swapped = await deviceRequest(app, pc, 'POST', path, {
    signature: allowSignature(pc, r.request_id, { id: b.id, keys: makeDeviceKeys() }),
  })
  assert.equal(swapped.status, 401, 'the signature is bound to the phone public key: it fails if the server swaps the key')
  const otherId = await deviceRequest(app, pc, 'POST', path, { signature: allowSignature(pc, uid('ar'), b) })
  assert.equal(otherId.status, 401)
  const noSig = await deviceRequest(app, pc, 'POST', path, {})
  assert.equal(noSig.status, 400)
  assert.equal((await requestFor(pc, b)).request_id, r.request_id, 'still pending')
  assert.equal((await allow(pc, r.request_id, b)).status, 200)
})

test('E2 someone else\'s PC: another PC of the same account and PCs of other accounts can neither be seen nor handled (404); a phone cannot handle requests (403); a session alone cannot (401)', async () => {
  const { a, pc } = await account('e2@example.com')
  const pc2 = await claimPc(app, a.access, a, 'Second Mac')
  const theirs = await account('e2-other@example.com')
  const b = await newPhone('e2@example.com')
  const r = await requestFor(pc, b)
  for (const other of [pc2, theirs.pc]) {
    const al = await deviceRequest(app, other, 'POST', `/v1/access-requests/${r.request_id}/allow`, {
      signature: allowSignature(other, r.request_id, b),
    })
    assert.equal(al.status, 404)
    assert.equal((await deny(other, r.request_id)).status, 404)
  }
  assert.ok(!(await pendingOf(theirs.pc)).requests.some((x) => x.request_id === r.request_id))
  assert.equal((await deviceRequest(app, a, 'GET', '/v1/access-requests')).status, 403, 'a phone cannot see the PC\'s requests')
  assert.equal(
    (
      await deviceRequest(app, a, 'POST', `/v1/access-requests/${r.request_id}/allow`, {
        signature: allowSignature(a, r.request_id, b),
      })
    ).status,
    403,
  )
  assert.equal((await call(app, 'GET', '/v1/access-requests', { token: a.access })).status, 401, 'an account session alone cannot approve')
  assert.equal((await deviceRequest(app, pc, 'POST', '/v1/access-requests/nope/deny', {})).status, 404)
  // Reopen: another account\'s phone and a nonexistent phone are both 404
  assert.equal(
    (await deviceRequest(app, pc, 'POST', '/v1/access-requests', { phone_device_id: theirs.a.id })).status,
    404,
  )
  assert.equal((await deviceRequest(app, pc, 'POST', '/v1/access-requests', { phone_device_id: uid('d') })).status, 404)
  assert.equal((await requestFor(pc, b)).request_id, r.request_id)
})

test('E3 repeated handling: allowing after allowing, or not allowing after allowing, is 409; allowing after not allowing is 409 too', async () => {
  const { pc } = await account('e3@example.com')
  const b = await newPhone('e3@example.com')
  const c = await newPhone('e3@example.com')
  const rb = await requestFor(pc, b)
  const rc = await requestFor(pc, c)
  assert.equal((await allow(pc, rb.request_id, b)).status, 200)
  const twice = await allow(pc, rb.request_id, b)
  assert.equal(twice.status, 409)
  assert.equal(twice.body.error.code, 'conflict')
  assert.equal((await deny(pc, rb.request_id)).status, 409)
  assert.equal((await deny(pc, rc.request_id)).status, 200)
  assert.equal((await allow(pc, rc.request_id, c)).status, 409)
  assert.equal((await deny(pc, rc.request_id)).status, 409)
  assert.equal((await accessOf(b))[pc.id].state, 'active')
  assert.equal((await accessOf(c))[pc.id].state, 'denied')
})

test('E4 the phone was already removed: allow and not allow both give 410 expired; reopen 404', async () => {
  const { a, pc } = await account('e4@example.com')
  const b = await newPhone('e4@example.com')
  const r = await requestFor(pc, b)
  assert.equal((await call(app, 'DELETE', `/v1/devices/${b.id}`, { token: a.access })).status, 204)
  const al = await allow(pc, r.request_id, b)
  assert.equal(al.status, 410)
  assert.equal(al.body.error.code, 'expired')
  assert.equal((await deny(pc, r.request_id)).status, 410)
  assert.equal((await deviceRequest(app, pc, 'POST', '/v1/access-requests', { phone_device_id: b.id })).status, 404)
})

test('E5 only the PC itself can change the switch: changing another PC 403, using a session 403, a phone changing itself 403, another account\'s PC 404; a non-boolean value 400; can change together with renaming', async () => {
  const { a, pc } = await account('e5@example.com')
  const pc2 = await claimPc(app, a.access, a, 'Second Mac')
  const theirs = await account('e5-other@example.com')
  const other = await deviceRequest(app, pc2, 'PATCH', `/v1/devices/${pc.id}`, { require_approval: false })
  assert.equal(other.status, 403)
  assert.equal(other.body.error.code, 'forbidden')
  assert.equal(
    (await call(app, 'PATCH', `/v1/devices/${pc.id}`, { token: a.access, body: { require_approval: false } })).status,
    403,
  )
  assert.equal((await deviceRequest(app, a, 'PATCH', `/v1/devices/${a.id}`, { require_approval: false })).status, 403)
  assert.equal(
    (await deviceRequest(app, theirs.pc, 'PATCH', `/v1/devices/${pc.id}`, { require_approval: false })).status,
    404,
  )
  assert.equal((await setSwitch(pc, 'no' as any)).status, 400)
  assert.equal((await deviceRequest(app, pc, 'PATCH', `/v1/devices/${pc.id}`, {})).status, 400)
  const list = await call(app, 'GET', '/v1/devices', { token: a.access })
  assert.equal(list.body.devices.find((d: any) => d.id === pc.id).require_approval, true, 'not changed')
  const both = await deviceRequest(app, pc, 'PATCH', `/v1/devices/${pc.id}`, {
    label: 'Renamed Mac',
    require_approval: false,
  })
  assert.equal(both.status, 200)
  assert.equal(both.body.label, 'Renamed Mac')
  assert.equal(both.body.require_approval, false)
  // Renaming works as before: any device can rename any device
  assert.equal(
    (await call(app, 'PATCH', `/v1/devices/${pc.id}`, { token: a.access, body: { label: 'renamed by phone' } })).status,
    200,
  )
})

test('E6 GET /v1/access: a PC calling gets 403; not logged in 401; a login with no registered phone yet 404', async () => {
  const { pc } = await account('e6@example.com')
  assert.equal((await deviceRequest(app, pc, 'GET', '/v1/access')).status, 403)
  assert.equal((await call(app, 'GET', '/v1/access')).status, 401)
  const fresh = await emailLogin(app, 'e6@example.com')
  assert.equal((await call(app, 'GET', '/v1/access', { token: fresh.access })).status, 404)
})

test('E7 the v2 endpoints are removed: approvals and attestations are both 404', async () => {
  const { a } = await account('e7@example.com')
  for (const [m, p] of [
    ['GET', '/v1/approvals'],
    ['GET', '/v1/approvals/ap_0123456789abcdef01234567'],
    ['POST', '/v1/approvals/ap_0123456789abcdef01234567/allow'],
    ['POST', '/v1/approvals/ap_0123456789abcdef01234567/deny'],
    ['POST', '/v1/attestations'],
    ['GET', '/v1/attestations'],
  ]) {
    const r = await deviceRequest(app, a, m, p, m === 'POST' ? {} : undefined)
    assert.equal(r.status, 404, `${m} ${p}`)
  }
})

test('E8 login alerts go only to this account\'s devices: devices of other accounts get none; a malformed after gives 400', async () => {
  const { a } = await account('e8@example.com')
  const theirs = await account('e8-other@example.com')
  await newPhone('e8@example.com', 'New phone')
  assert.equal((await noticesOf(a)).notices.length, 1)
  assert.deepEqual((await noticesOf(theirs.a)).notices, [])
  assert.deepEqual((await noticesOf(theirs.pc)).notices, [])
  assert.equal((await deviceRequest(app, a, 'GET', '/v1/notices?after=abc')).status, 400)
})

test('E9 reopen: when one is already pending no new one is created and that one is returned (200); at most 30 per PC per hour, the 31st is 429', async () => {
  const { pc } = await account('e9@example.com')
  const b = await newPhone('e9@example.com')
  const r = await requestFor(pc, b)
  const same = await deviceRequest(app, pc, 'POST', '/v1/access-requests', { phone_device_id: b.id })
  assert.equal(same.status, 200)
  assert.equal(same.body.request_id, r.request_id)
  assert.equal(same.body.origin, 'phone_join')
  assert.equal(
    (
      await dbQuery(
        "SELECT count(*)::int AS n FROM access_requests WHERE phone_device_id = $1 AND status = 'pending'",
        [b.id],
      )
    )[0].n,
    1,
  )
  let last: any
  for (let i = 0; i < 30; i++)
    last = await deviceRequest(app, pc, 'POST', '/v1/access-requests', { phone_device_id: b.id })
  assert.equal(last.status, 429)
  assert.equal(last.body.error.code, 'rate_limited')
})

test('E10 phone registration: the same id with a different key 409; an id used by another account 409; pairings are created only on scan and allow (registration creates none)', async () => {
  const { a, pc } = await account('e10@example.com')
  const l = await emailLogin(app, 'e10@example.com')
  const swapped = await call(app, 'POST', '/v1/phones', {
    token: l.access,
    body: {
      device_id: a.id,
      sign_public_key: makeDeviceKeys().signPub,
      agree_public_key: a.keys.agreePub,
      label: 'x',
      platform: 'ios',
    },
  })
  assert.equal(swapped.status, 409)
  const other = await emailLogin(app, 'e10-other@example.com')
  assert.equal((await reRegister(other.access, a)).status, 409)
  const b = await newPhone('e10@example.com')
  assert.equal(await pairStatus(pc, b), undefined)
  assert.equal(
    (await dbQuery('SELECT count(*)::int AS n FROM pairings WHERE pc_device_id = $1', [pc.id]))[0].n,
    1,
    'only the pair from the scan',
  )
})
