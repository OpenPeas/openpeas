// BE-07: after a password change or forgot-password reset, other phones are signed out, their device credentials revoked and removed from the account; the PC is unaffected.
// It used to be "log in again and keep using it", which let a phone the account thief had already set up
// still connect to the PC after the password change. These steps are written as regression tests:
//   1. The thief logs in with the stolen password, registers their own phone, the PC approves (device credential and relay credential issued, connected to the relay);
//   2. The victim changes the password (or resets via forgot-password);
//   3. The thief's phone: its relay connection is dropped and it cannot reach the PC; it cannot get a new challenge or credential;
//      a device-signed request made with a challenge obtained before the change (removing the victim's phone, getting credentials) is also rejected; the login session is void.
// Also tested: password change, session invalidation and phone removal are in one transaction (an error midway rolls everything back and the password stays unchanged);
// a voided session queued for the account lock to register a phone gets 401 once it has the lock and leaves no phone behind.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { after, before, test } from 'node:test'
import pg from 'pg'
import { DynsecAdmin } from '../src/broker/dynsec.ts'
import {
  actionMessage,
  allowSignature,
  brokerConnect,
  Clock,
  call,
  challengeMessage,
  claimPc,
  dbQuery,
  deviceCredentials,
  deviceRequest,
  emailLogin,
  emailSignup,
  lastEmailCode,
  makeApp,
  makeDeviceKeys,
  newPcOffer,
  type Pc,
  type Phone,
  registerPhone,
  resetDb,
  signWith,
  sleep,
  testEnv,
  uid,
} from './helpers.ts'

// Live Activity push stand-in: only records who it was sent to and what
class FakePusher {
  la: { target: { device_id: string }; push: { event: string } }[] = []
  async send(): Promise<'sent'> {
    return 'sent'
  }
  async sendLiveActivity(target: { device_id: string }, push: { event: string }): Promise<'sent'> {
    this.la.push({ target, push })
    return 'sent'
  }
}
const fake = new FakePusher()
const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  await resetDb()
  app = await makeApp(clock, {}, { pusher: fake as never })
})
after(async () => {
  await app?.close()
  await admin?.close()
})

type Live = Awaited<ReturnType<typeof brokerConnect>>
let n = 0

// A device sends one message to the other's inbox with its own MQTT credential: it only goes through if the broker has the ACL for this pair
async function publishVia(live: Live, to: string, from: string): Promise<string> {
  return live.publishAsync(`pp/v1/d/${to}/from/${from}/ctl`, 'x', { qos: 1 }).then(
    () => 'sent',
    (e: Error) => e.message,
  )
}
async function canPublish(dev: Phone, pc: Pc): Promise<string> {
  const cred = await deviceCredentials(app, dev)
  const c = await brokerConnect(cred.mqtt_username, cred.mqtt_password)
  try {
    return await publishVia(c, pc.id, dev.id)
  } finally {
    await c.endAsync(true).catch(() => {})
  }
}

// Get a challenge (not used right away): the thief stores a few before the password change
async function nonceFor(dev: { id: string }): Promise<string> {
  const c = await call(app, 'POST', `/v1/devices/${dev.id}/challenge`)
  assert.equal(c.status, 200, c.raw)
  return c.body.nonce
}
// Make a device-signed request with a stored challenge
function signedWith(dev: Phone, nonce: string, method: string, path: string, body?: unknown) {
  const sig = signWith(dev.keys.signPriv, actionMessage(dev.id, nonce, method, path))
  return call(app, method, path, { body, headers: { 'x-device-id': dev.id, 'x-nonce': nonce, 'x-signature': sig } })
}

async function pendingOf(pc: Pc) {
  const r = await deviceRequest(app, pc, 'GET', '/v1/access-requests')
  assert.equal(r.status, 200, r.raw)
  return r.body.requests as { phone_device_id: string; request_id: string; origin: string }[]
}
async function requestFor(pc: Pc, phone: Phone) {
  const r = (await pendingOf(pc)).find((x) => x.phone_device_id === phone.id)
  assert.ok(r, 'the PC should have a request from this phone')
  return r
}
const allow = (pc: Pc, requestId: string, phone: Phone) =>
  deviceRequest(app, pc, 'POST', `/v1/access-requests/${requestId}/allow`, {
    signature: allowSignature(pc, requestId, phone),
  })

// Victim: phone V scanned the code and connected to PCs pc and pc2. Thief: logs in with the stolen password, registers phone X, approved on pc, the request on pc2 is still pending.
// X registered a push token and a Live Activity token, is connected to the relay, and has stored two challenges in advance.
async function setup(password: string) {
  n++
  const email = `be07-attack-${n}@example.com`
  const v = await emailSignup(app, email, password)
  const V = await registerPhone(app, v.access, 'Victim phone')
  const pc = await claimPc(app, v.access, V, 'Study Mac')
  const pc2 = await claimPc(app, v.access, V, 'Office Mac')
  const x = await emailLogin(app, email, password)
  const X = await registerPhone(app, x.access, 'Thief phone')
  assert.equal((await allow(pc, (await requestFor(pc, X)).request_id, X)).status, 200)
  const pending = await requestFor(pc2, X)
  const now = clock.now()
  await dbQuery(
    "INSERT INTO push_tokens (device_id, platform, token, env, lang, updated_at_ms) VALUES ($1, 'ios', $2, 'sandbox', 'zh-CN', $3)",
    [X.id, 'a'.repeat(64), now],
  )
  await dbQuery(
    "INSERT INTO live_activity_tokens (device_id, start_token, update_token, activity, env, lang, plain, updated_at_ms) VALUES ($1, $2, $3, 'A-1', 'sandbox', 'zh-CN', true, $4)",
    [X.id, 'b'.repeat(64), 'c'.repeat(64), now],
  )
  const cred = await deviceCredentials(app, X)
  const xLive = await brokerConnect(cred.mqtt_username, cred.mqtt_password)
  const xState = { closed: false }
  xLive.on('close', () => {
    xState.closed = true
  })
  assert.equal(await publishVia(xLive, pc.id, X.id), 'sent', 'before the password change the thief phone can send to the PC')
  const delNonce = await nonceFor(X)
  const tokenNonce = await nonceFor(X)
  return {
    email,
    v,
    V,
    pc,
    pc2,
    x,
    X,
    xLive,
    xState,
    xCred: cred,
    pendingId: pending.request_id as string,
    delNonce,
    tokenNonce,
  }
}

// The thief's phone: can do nothing any more
async function assertAttackerOut(s: Awaited<ReturnType<typeof setup>>, victimId: string) {
  const { X, pc, xLive, xState } = s
  // Its relay connection is dropped (disabling on the broker disconnects at once); it cannot reach the PC before or after the drop
  for (let i = 0; i < 30 && !xState.closed; i++) await sleep(100)
  assert.equal(xState.closed, true, 'the thief phone\'s relay connection is dropped')
  await xLive.endAsync(true).catch(() => {})
  // Reconnecting with the old relay credential fails too (disabled on the broker)
  await assert.rejects(brokerConnect(s.xCred.mqtt_username, s.xCred.mqtt_password), 'reconnecting with the old relay credential fails')
  // It cannot get a new challenge (403), so it cannot get a new relay credential either
  const ch = await call(app, 'POST', `/v1/devices/${X.id}/challenge`)
  assert.equal(ch.status, 403, ch.raw)
  assert.equal(ch.body.error.code, 'forbidden')
  await assert.rejects(deviceCredentials(app, X), /challenge 403/)
  // Challenge stored before the password change: getting credentials gives 403
  const tokenSig = signWith(X.keys.signPriv, challengeMessage(X.id, s.tokenNonce))
  const tok = await call(app, 'POST', `/v1/devices/${X.id}/token`, {
    body: { nonce: s.tokenNonce, signature: tokenSig },
  })
  assert.equal(tok.status, 403, tok.raw)
  assert.equal(tok.body.error.code, 'forbidden')
  // Challenge stored before the password change: a device-signed removal of the victim phone gives 403, the victim phone is untouched
  const del = await signedWith(X, s.delNonce, 'DELETE', `/v1/devices/${victimId}`)
  assert.equal(del.status, 403, del.raw)
  assert.equal(del.body.error.code, 'forbidden')
  // Login session void: cannot read itself, cannot refresh, cannot register again under a new id
  assert.equal((await call(app, 'GET', '/v1/me', { token: s.x.access })).status, 401)
  assert.equal((await call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: s.x.refresh } })).status, 401)
  const k = makeDeviceKeys()
  const again = await call(app, 'POST', '/v1/phones', {
    token: s.x.access,
    body: {
      device_id: uid('d'),
      sign_public_key: k.signPub,
      agree_public_key: k.agreePub,
      label: 'new id',
      platform: 'ios',
    },
  })
  assert.equal(again.status, 401, 'the old session cannot register again with a new id')
  // Removed from the account: device revoked, pairings revoked, pending requests void, push and Live Activity tokens deleted (an end was sent before deleting)
  assert.equal((await dbQuery('SELECT status FROM devices WHERE id = $1', [X.id]))[0].status, 'revoked')
  const pairs = await dbQuery('SELECT status FROM pairings WHERE phone_device_id = $1', [X.id])
  assert.deepEqual(
    pairs.map((p) => p.status),
    ['revoked'],
  )
  assert.equal(
    (await dbQuery('SELECT status FROM access_requests WHERE id = $1', [s.pendingId]))[0].status,
    'cancelled',
    'its pending request on pc2 is void',
  )
  assert.equal((await pendingOf(s.pc2)).filter((r) => r.phone_device_id === X.id).length, 0)
  assert.equal((await dbQuery('SELECT 1 FROM push_tokens WHERE device_id = $1', [X.id])).length, 0, 'push token deleted')
  assert.equal((await dbQuery('SELECT 1 FROM live_activity_tokens WHERE device_id = $1', [X.id])).length, 0)
  assert.ok(
    fake.la.some((p) => p.target.device_id === X.id && p.push.event === 'end'),
    'Live Activity got an end first',
  )
  // The PC works as usual: device signature, still in the account
  assert.equal((await deviceRequest(app, pc, 'GET', '/v1/access-requests')).status, 200)
  assert.equal((await dbQuery('SELECT status FROM devices WHERE id = $1', [pc.id]))[0].status, 'active')
}

test('BE-07 after a password change: the thief\'s pre-set phone loses its relay connection, cannot get credentials, cannot remove the victim phone with stored challenges; it is removed from the account; the phone that changed the password and the PC work as usual', async () => {
  const s = await setup('old-password-07a')
  try {
    const ok = await call(app, 'POST', '/v1/auth/password', {
      token: s.v.access,
      body: { current_password: 'old-password-07a', new_password: 'new-password-07a' },
    })
    assert.equal(ok.status, 204, ok.raw)
    await assertAttackerOut(s, s.V.id)
    // The phone that changed the password (the one registered by the requesting session) is untouched: session, device, pairing and relay all work as usual
    assert.equal((await call(app, 'GET', '/v1/me', { token: s.v.access })).status, 200)
    assert.equal((await dbQuery('SELECT status FROM devices WHERE id = $1', [s.V.id]))[0].status, 'active')
    assert.equal((await deviceRequest(app, s.V, 'GET', '/v1/access')).status, 200)
    assert.equal(await canPublish(s.V, s.pc), 'sent', 'the phone that changed the password still sends to the PC')
    // The thief cannot log in with the old password
    const old = await call(app, 'POST', '/v1/auth/email/login', {
      body: { email: s.email, password: 'old-password-07a' },
    })
    assert.equal(old.status, 401)
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 after a forgot-password reset: the thief\'s phone is out too; with no logged-in phone, all phones in the account are removed; the victim logs in again with a new id and rejoins the account, and a PC with the switch on must approve again (S14)', async () => {
  const s = await setup('old-password-07b')
  try {
    clock.advance(61 * 1000) // two sends for one e-mail must be at least 60 s apart
    // Challenges expire after 60 s: after fast-forwarding the thief stores two new ones (at the moment of reset they hold unexpired challenges)
    s.delNonce = await nonceFor(s.X)
    s.tokenNonce = await nonceFor(s.X)
    const reset = await emailSignup(app, s.email, 'new-password-07b')
    await assertAttackerOut(s, s.V.id)
    // The reset request carries no login and no device signature, so it cannot tell which one is "the current phone": the victim's original phone is removed too
    assert.equal((await dbQuery('SELECT status FROM devices WHERE id = $1', [s.V.id]))[0].status, 'revoked')
    assert.equal((await call(app, 'GET', '/v1/me', { token: s.v.access })).status, 401)
    const ch = await call(app, 'POST', `/v1/devices/${s.V.id}/challenge`)
    assert.equal(ch.status, 403)
    // The PC is still in the account
    for (const pc of [s.pc, s.pc2])
      assert.equal((await dbQuery('SELECT status FROM devices WHERE id = $1', [pc.id]))[0].status, 'active')
    // The victim logs in with the new password (this is the session obtained by the reset): the old id gets 409, a new id gets 201 and joins the account
    const old = await call(app, 'POST', '/v1/phones', {
      token: reset.access,
      body: {
        device_id: s.V.id,
        sign_public_key: s.V.keys.signPub,
        agree_public_key: s.V.keys.agreePub,
        label: s.V.label,
        platform: 'ios',
      },
    })
    assert.equal(old.status, 409, old.raw)
    assert.equal(old.body.error.code, 'device_revoked')
    const V2 = await registerPhone(app, reset.access, 'Victim phone')
    // A PC with "new phone needs my approval" on: must approve again before it works
    const r = await requestFor(s.pc, V2)
    assert.equal(r.origin, 'phone_join')
    assert.notEqual(await canPublish(V2, s.pc), 'sent', 'cannot send to the PC before approval')
    assert.equal((await allow(s.pc, r.request_id, V2)).status, 200)
    assert.equal(await canPublish(V2, s.pc), 'sent', 'works after approval')
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 a phone removed after a password change (another phone, not the thief\'s session) logs in again with the new password: rejoins the account with a new id, and a PC with the switch on must approve again (S14)', async () => {
  const s = await setup('old-password-07c')
  try {
    // The victim\'s second phone W at home (another login) is removed on the password change too
    const w = await emailLogin(app, s.email, 'old-password-07c')
    const W = await registerPhone(app, w.access, 'Victim iPad')
    const ok = await call(app, 'POST', '/v1/auth/password', {
      token: s.v.access,
      body: { current_password: 'old-password-07c', new_password: 'new-password-07c' },
    })
    assert.equal(ok.status, 204, ok.raw)
    assert.equal((await dbQuery('SELECT status FROM devices WHERE id = $1', [W.id]))[0].status, 'revoked')
    clock.advance(61 * 1000)
    const again = await emailLogin(app, s.email, 'new-password-07c')
    const W2 = await registerPhone(app, again.access, 'Victim iPad')
    const r = await requestFor(s.pc, W2)
    assert.equal(r.origin, 'phone_join')
    assert.equal((await allow(s.pc, r.request_id, W2)).status, 200)
    assert.equal(await canPublish(W2, s.pc), 'sent')
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 password change, session invalidation and phone removal are in one transaction: an error removing the last phone rolls everything back, the password is unchanged, the phone removed first is rolled back too, other sessions and phones remain', async () => {
  const s = await setup('old-password-07d')
  // A third phone W joins the account one second later and is removed after X: the fault is injected on W, X was already changed by then and must roll back with it
  clock.advance(1000)
  const W = await registerPhone(app, (await emailLogin(app, s.email, 'old-password-07d')).access, 'third phone')
  const fn = `be07_fail_${n}`
  await dbQuery(
    `CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN IF NEW.id = '${W.id}' AND NEW.status = 'revoked' THEN RAISE EXCEPTION 'be07 injected'; END IF; RETURN NEW; END $$`,
  )
  await dbQuery(`CREATE TRIGGER ${fn} BEFORE UPDATE ON devices FOR EACH ROW EXECUTE FUNCTION ${fn}()`)
  try {
    const r = await call(app, 'POST', '/v1/auth/password', {
      token: s.v.access,
      body: { current_password: 'old-password-07d', new_password: 'new-password-07d' },
    })
    assert.equal(r.status, 500, r.raw)
    const oldLogin = await call(app, 'POST', '/v1/auth/email/login', {
      body: { email: s.email, password: 'old-password-07d' },
    })
    assert.equal(oldLogin.status, 200, 'password unchanged')
    assert.equal((await call(app, 'GET', '/v1/me', { token: s.x.access })).status, 200, 'other sessions not voided')
    assert.equal(
      (await dbQuery('SELECT status FROM devices WHERE id = $1', [s.X.id]))[0].status,
      'active',
      'X, removed first, rolled back too',
    )
    assert.equal((await dbQuery('SELECT status FROM devices WHERE id = $1', [W.id]))[0].status, 'active')
    const pairs = await dbQuery("SELECT status FROM pairings WHERE phone_device_id = $1 AND status = 'active'", [
      s.X.id,
    ])
    assert.equal(pairs.length, 1, 'pairing not revoked')
  } finally {
    await dbQuery(`DROP TRIGGER ${fn} ON devices`)
    await dbQuery(`DROP FUNCTION ${fn}()`)
    await s.xLive.endAsync(true).catch(() => {})
  }
  // After removing the fault, change again: succeeds, the thief\'s phone is out
  const ok = await call(app, 'POST', '/v1/auth/password', {
    token: s.v.access,
    body: { current_password: 'old-password-07d', new_password: 'new-password-07d' },
  })
  assert.equal(ok.status, 204, ok.raw)
  assert.equal((await dbQuery('SELECT status FROM devices WHERE id = $1', [s.X.id]))[0].status, 'revoked')
})

// ---------- requests arriving at the same time as the password-change transaction ----------
// The test opens its own transaction, locks the account row first as the password-change transaction does, then changes it (voids sessions, marks phones revoked);
// it sends the request under test, polls pg_stat_activity until it really waits on the lock (no sleep and hoping, same as be-03-code-race.test.ts), then commits.
async function lockWaiting(holder: pg.Client, what: string) {
  let waiting = false
  for (let i = 0; i < 300 && !waiting; i++) {
    // This connection is in a transaction and pg_stat_activity takes one snapshot per transaction; clear it before each poll
    await holder.query('SELECT pg_stat_clear_snapshot()')
    const r = await holder.query(
      "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()",
    )
    waiting = (r.rowCount ?? 0) > 0
    if (!waiting) await sleep(10)
  }
  assert.ok(waiting, `${what} is not waiting on the lock`)
}
// Broker admin identity (the same as the account service), used in tests to simulate the transaction disabling on the broker and to check whether a client is disabled
let admin: DynsecAdmin | null = null
function brokerAdmin(): DynsecAdmin {
  const e = testEnv()
  admin ??= new DynsecAdmin(
    e.BROKER_URL as string,
    e.BROKER_ADMIN_USER as string,
    e.BROKER_ADMIN_PASSWORD as string,
    'account-service',
    e.BROKER_SERVICE_PASSWORD as string,
  )
  return admin
}
async function brokerDisabled(id: string): Promise<boolean> {
  const [r] = await brokerAdmin().exec([{ command: 'getClient', username: id }])
  return r.data?.client?.disabled === true
}
async function locksWaiting(holder: pg.Client, count: number, what: string) {
  let got = 0
  for (let i = 0; i < 300 && got < count; i++) {
    await holder.query('SELECT pg_stat_clear_snapshot()')
    const r = await holder.query(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()",
    )
    got = r.rows[0].n
    if (got < count) await sleep(10)
  }
  assert.ok(got >= count, `${what} are not all waiting on the lock (${got})`)
}
async function asPasswordTx<T>(
  accountId: string,
  revoke: { sessions?: boolean; devices?: string[]; brokerDisable?: boolean },
  fire: () => Promise<T>,
  what: string,
): Promise<T> {
  const holder = new pg.Client({ connectionString: testEnv().DATABASE_URL })
  await holder.connect()
  try {
    await holder.query('BEGIN')
    await holder.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [accountId])
    if (revoke.sessions)
      await holder.query('UPDATE sessions SET revoked_at_ms = $2 WHERE account_id = $1 AND revoked_at_ms IS NULL', [
        accountId,
        clock.now(),
      ])
    for (const id of revoke.devices ?? []) {
      await holder.query("UPDATE devices SET status = 'revoked', cred_expires_ms = NULL WHERE id = $1", [id])
      if (revoke.brokerDisable) await brokerAdmin().disable(id)
    }
    const pending = fire()
    await lockWaiting(holder, what)
    await holder.query('COMMIT')
    return await pending
  } finally {
    await holder.end()
  }
}

test('BE-07 an already-void session queued on the account lock to register a phone: gets 401 once it has the lock and leaves no phone behind', async () => {
  n++
  const email = `be07-race-${n}@example.com`
  const v = await emailSignup(app, email, 'old-password-07e')
  await registerPhone(app, v.access, 'Victim phone')
  const x = await emailLogin(app, email, 'old-password-07e')
  const k = makeDeviceKeys()
  const id = uid('d')
  const r = await asPasswordTx(
    v.accountId,
    { sessions: true },
    () =>
      call(app, 'POST', '/v1/phones', {
        token: x.access,
        body: {
          device_id: id,
          sign_public_key: k.signPub,
          agree_public_key: k.agreePub,
          label: 'thief',
          platform: 'ios',
        },
      }),
    'register',
  )
  assert.equal(r.status, 401, r.raw)
  assert.equal((await dbQuery('SELECT 1 FROM devices WHERE id = $1', [id])).length, 0, 'no phone left behind')
})

test('BE-07 a phone removed on password change that asks for credentials queued behind the transaction: gets 403 after commit, the device stays revoked and does not revive', async () => {
  const s = await setup('old-password-07f')
  try {
    const sig = signWith(s.X.keys.signPriv, challengeMessage(s.X.id, s.tokenNonce))
    const r = await asPasswordTx(
      s.v.accountId,
      { sessions: true, devices: [s.X.id], brokerDisable: true },
      () => call(app, 'POST', `/v1/devices/${s.X.id}/token`, { body: { nonce: s.tokenNonce, signature: sig } }),
      'get credentials',
    )
    assert.equal(r.status, 403, r.raw)
    assert.equal(r.body.error.code, 'forbidden')
    assert.equal((await dbQuery('SELECT status FROM devices WHERE id = $1', [s.X.id]))[0].status, 'revoked')
    // Still disabled on the broker: this credential request did not re-enable it, and the old credential cannot connect
    assert.equal(await brokerDisabled(s.X.id), true, 'still disabled on the broker')
    await assert.rejects(brokerConnect(s.xCred.mqtt_username, s.xCred.mqtt_password))
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 a refresh queued behind the password-change transaction: gets 401, no new session', async () => {
  n++
  const email = `be07-refresh-${n}@example.com`
  const v = await emailSignup(app, email, 'old-password-07g')
  const x = await emailLogin(app, email, 'old-password-07g')
  const before = (await dbQuery('SELECT count(*)::int AS n FROM sessions WHERE account_id = $1', [v.accountId]))[0].n
  const r = await asPasswordTx(
    v.accountId,
    { sessions: true },
    () => call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: x.refresh } }),
    'refresh',
  )
  assert.equal(r.status, 401, r.raw)
  const after = await dbQuery('SELECT count(*)::int AS n FROM sessions WHERE account_id = $1', [v.accountId])
  assert.equal(after[0].n, before, 'no new session inserted')
  assert.equal(
    (await dbQuery('SELECT 1 FROM sessions WHERE account_id = $1 AND revoked_at_ms IS NULL', [v.accountId])).length,
    0,
  )
})

test('BE-07 scanning a code queued behind the password-change transaction: gets 401, the PC does not join the account, no pairing for the removed phone', async () => {
  const s = await setup('old-password-07h')
  try {
    const pc3 = await newPcOffer(app, 'Thief PC')
    const r = await asPasswordTx(
      s.v.accountId,
      { sessions: true, devices: [s.X.id] },
      () =>
        call(app, 'POST', `/v1/pc-offers/${pc3.offer.offer_id}/claim`, {
          token: s.x.access,
          body: { phone_device_id: s.X.id },
        }),
      'scan',
    )
    assert.equal(r.status, 401, r.raw)
    const pc = (await dbQuery('SELECT status, account_id FROM devices WHERE id = $1', [pc3.id]))[0]
    assert.equal(pc.status, 'unbound')
    assert.equal(pc.account_id, null)
    assert.equal(
      (await dbQuery("SELECT 1 FROM pairings WHERE phone_device_id = $1 AND status = 'active'", [s.X.id])).length,
      1,
      'only the one from before the password change remains (the simulated transaction only changed the device status), none created',
    )
    assert.equal((await dbQuery('SELECT 1 FROM pairings WHERE pc_device_id = $1', [pc3.id])).length, 0)
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 a GET /v1/access long poll pending before the password change: on return the phone has been removed, gets 403, no PC list', async () => {
  const s = await setup('old-password-07i')
  try {
    const first = await deviceRequest(app, s.X, 'GET', '/v1/access')
    assert.equal(first.status, 200, first.raw)
    const nonce = await nonceFor(s.X)
    const sig = signWith(s.X.keys.signPriv, actionMessage(s.X.id, nonce, 'GET', '/v1/access'))
    const hang = call(app, 'GET', `/v1/access?since=${first.body.version}&wait=5`, {
      headers: { 'x-device-id': s.X.id, 'x-nonce': nonce, 'x-signature': sig },
    })
    // Wait until it has passed the device signature (the challenge is used up) before changing the password
    let used = false
    for (let i = 0; i < 300 && !used; i++) {
      used = (await dbQuery('SELECT used FROM device_challenges WHERE nonce = $1', [nonce]))[0]?.used === true
      if (!used) await sleep(10)
    }
    assert.ok(used, 'the long poll did not pass the device signature')
    const ok = await call(app, 'POST', '/v1/auth/password', {
      token: s.v.access,
      body: { current_password: 'old-password-07i', new_password: 'new-password-07i' },
    })
    assert.equal(ok.status, 204, ok.raw)
    const r = await hang
    assert.equal(r.status, 403, r.raw)
    assert.equal(r.body.error.code, 'forbidden')
    assert.equal(r.body.pcs, undefined, 'no PC list')
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

// ---------- forgot-password reset: optionally carries a device signature to keep the phone that started the reset ----------
type Signer = { id: string; keys: Phone['keys'] }
async function resetWith(
  email: string,
  password: string,
  signer?: Signer,
  signKey?: Phone['keys'],
  afterAdvance?: () => Promise<void>,
  onCode?: (challengeId: string, code: string) => void,
) {
  clock.advance(61 * 1000) // two sends for one e-mail must be at least 60 s apart
  await afterAdvance?.()
  const start = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  assert.equal(start.status, 202, start.raw)
  const code = lastEmailCode(email)
  onCode?.(start.body.challenge_id, code)
  const headers: Record<string, string> = {}
  if (signer) {
    const nonce = await nonceFor(signer)
    const key = (signKey ?? signer.keys).signPriv
    headers['x-device-id'] = signer.id
    headers['x-nonce'] = nonce
    headers['x-signature'] = signWith(key, actionMessage(signer.id, nonce, 'POST', '/v1/auth/email/verify'))
  }
  return call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: start.body.challenge_id, code, password },
    headers,
  })
}
const statusOf = async (id: string) => (await dbQuery('SELECT status FROM devices WHERE id = $1', [id]))[0]?.status

test('BE-07 a forgot-password reset carrying this phone\'s device signature: this phone stays (device, pairings, push token unchanged, session still voided, logging in again with the old id gives 200), other phones are removed', async () => {
  const s = await setup('old-password-07j')
  try {
    await dbQuery(
      "INSERT INTO push_tokens (device_id, platform, token, env, lang, updated_at_ms) VALUES ($1, 'ios', $2, 'sandbox', 'zh-CN', $3)",
      [s.V.id, 'd'.repeat(64), clock.now()],
    )
    // Challenges expire after 60 s: after fast-forwarding the thief stores two new ones
    const r = await resetWith(s.email, 'new-password-07j', s.V, undefined, async () => {
      s.delNonce = await nonceFor(s.X)
      s.tokenNonce = await nonceFor(s.X)
    })
    assert.equal(r.status, 200, r.raw)
    await assertAttackerOut(s, s.V.id)
    assert.equal(await statusOf(s.V.id), 'active', 'the phone that started the reset stays')
    assert.equal(
      (await dbQuery("SELECT 1 FROM pairings WHERE phone_device_id = $1 AND status = 'active'", [s.V.id])).length,
      2,
      'pairings with both PCs remain',
    )
    assert.equal((await dbQuery('SELECT 1 FROM push_tokens WHERE device_id = $1', [s.V.id])).length, 1, 'push token kept')
    assert.equal((await call(app, 'GET', '/v1/me', { token: s.v.access })).status, 401, 'the old session is still voided')
    const again = await call(app, 'POST', '/v1/phones', {
      token: r.body.session.access_token,
      body: {
        device_id: s.V.id,
        sign_public_key: s.V.keys.signPub,
        agree_public_key: s.V.keys.agreePub,
        label: s.V.label,
        platform: 'ios',
      },
    })
    assert.equal(again.status, 200, again.raw)
    assert.equal(again.body.new, false, 'continues with the old id')
    assert.equal(await canPublish(s.V, s.pc), 'sent', 'the PC does not need to approve again')
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 forgot-password reset with a wrong signature: 401, no reset, no removal, the code can still be used', async () => {
  const s = await setup('old-password-07k')
  try {
    let challengeId = ''
    let code = ''
    const r = await resetWith(s.email, 'new-password-07k', s.V, makeDeviceKeys(), undefined, (c, k) => {
      challengeId = c
      code = k
    })
    assert.equal(r.status, 401, r.raw)
    assert.equal(r.body.error.code, 'unauthenticated')
    assert.equal(await statusOf(s.V.id), 'active')
    assert.equal(await statusOf(s.X.id), 'active')
    const old = await call(app, 'POST', '/v1/auth/email/login', {
      body: { email: s.email, password: 'old-password-07k' },
    })
    assert.equal(old.status, 200, 'password unchanged')
    // Submit the same code again without a signature: resets as usual (the code was not used up by the wrong-signature attempt)
    const again = await call(app, 'POST', '/v1/auth/email/verify', {
      body: { challenge_id: challengeId, code, password: 'new-password-07k' },
    })
    assert.equal(again.status, 200, again.raw)
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 forgot-password reset carrying the signature of another account\'s phone or of a PC: resets as usual, no phone is kept', async () => {
  const s = await setup('old-password-07l')
  try {
    n++
    const o = await emailSignup(app, `be07-other-${n}@example.com`, 'other-password-07l')
    const O = await registerPhone(app, o.access, 'Other account phone')
    const r = await resetWith(s.email, 'new-password-07l', O)
    assert.equal(r.status, 200, r.raw)
    assert.equal(await statusOf(s.V.id), 'revoked')
    assert.equal(await statusOf(s.X.id), 'revoked')
    assert.equal(await statusOf(O.id), 'active', 'the other account\'s phone is unaffected')
    // A PC signature: no phone is kept either (the PC is unaffected anyway)
    const W = await registerPhone(app, r.body.session.access_token, 'Victim new phone')
    const r2 = await resetWith(s.email, 'new-password-07l2', s.pc as unknown as Signer)
    assert.equal(r2.status, 200, r2.raw)
    assert.equal(await statusOf(W.id), 'revoked')
    assert.equal(await statusOf(s.pc.id), 'active')
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 forgot-password reset carrying the signature of an already-removed phone: 403, no reset', async () => {
  const s = await setup('old-password-07m')
  try {
    // Challenges expire after 60 s: fast-forward first (two sends for one e-mail must be at least 60 s apart), then store a challenge, then change the password
    clock.advance(61 * 1000)
    const nonce = await nonceFor(s.X)
    const ok = await call(app, 'POST', '/v1/auth/password', {
      token: s.v.access,
      body: { current_password: 'old-password-07m', new_password: 'new-password-07m' },
    })
    assert.equal(ok.status, 204)
    assert.equal(await statusOf(s.X.id), 'revoked')
    // A removed phone cannot get a challenge; sign with the challenge stored before the password change
    const sig = signWith(s.X.keys.signPriv, actionMessage(s.X.id, nonce, 'POST', '/v1/auth/email/verify'))
    const start = await call(app, 'POST', '/v1/auth/email/start', { body: { email: s.email } })
    const r = await call(app, 'POST', '/v1/auth/email/verify', {
      body: { challenge_id: start.body.challenge_id, code: lastEmailCode(s.email), password: 'third-password-07m' },
      headers: { 'x-device-id': s.X.id, 'x-nonce': nonce, 'x-signature': sig },
    })
    assert.equal(r.status, 403, r.raw)
    assert.equal(r.body.error.code, 'forbidden')
    const old = await call(app, 'POST', '/v1/auth/email/login', {
      body: { email: s.email, password: 'new-password-07m' },
    })
    assert.equal(old.status, 200, 'password unchanged')
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 forgot-password reset is also in one transaction: an error removing the last phone rolls everything back, the password is unchanged, the phones removed first roll back too, sessions and phones remain', async () => {
  const s = await setup('old-password-07n')
  clock.advance(1000)
  const W = await registerPhone(app, (await emailLogin(app, s.email, 'old-password-07n')).access, 'third phone')
  const fn = `be07_fail_reset_${n}`
  await dbQuery(
    `CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN IF NEW.id = '${W.id}' AND NEW.status = 'revoked' THEN RAISE EXCEPTION 'be07 injected'; END IF; RETURN NEW; END $$`,
  )
  await dbQuery(`CREATE TRIGGER ${fn} BEFORE UPDATE ON devices FOR EACH ROW EXECUTE FUNCTION ${fn}()`)
  try {
    const r = await resetWith(s.email, 'new-password-07n')
    assert.equal(r.status, 500, r.raw)
    const oldLogin = await call(app, 'POST', '/v1/auth/email/login', {
      body: { email: s.email, password: 'old-password-07n' },
    })
    assert.equal(oldLogin.status, 200, 'password unchanged')
    const newLogin = await call(app, 'POST', '/v1/auth/email/login', {
      body: { email: s.email, password: 'new-password-07n' },
    })
    assert.equal(newLogin.status, 401)
    assert.equal((await call(app, 'GET', '/v1/me', { token: s.x.access })).status, 200, 'session not voided')
    assert.equal(await statusOf(s.V.id), 'active', 'V, removed first, rolled back too')
    assert.equal(await statusOf(s.X.id), 'active', 'X, removed first, rolled back too')
    assert.equal(await statusOf(W.id), 'active')
  } finally {
    await dbQuery(`DROP TRIGGER ${fn} ON devices`)
    await dbQuery(`DROP FUNCTION ${fn}()`)
    await s.xLive.endAsync(true).catch(() => {})
  }
})

// ---------- extra cases (1) ----------

const sha = (t: string) => createHash('sha256').update(t).digest('hex')
const phoneBody = (id: string, k: Phone['keys'], label: string) => ({
  device_id: id,
  sign_public_key: k.signPub,
  agree_public_key: k.agreePub,
  label,
  platform: 'ios',
})

test('BE-07 at most one phone in the account per session: a second registration in the same session gives 409; after the first is removed, the same session with a new id gives 201', async () => {
  n++
  const email = `be07-onephone-${n}@example.com`
  const v = await emailSignup(app, email, 'old-password-07o')
  const V = await registerPhone(app, v.access, 'first phone')
  const k = makeDeviceKeys()
  const second = await call(app, 'POST', '/v1/phones', { token: v.access, body: phoneBody(uid('d'), k, 'second phone') })
  assert.equal(second.status, 409, second.raw)
  assert.equal(second.body.error.code, 'session_has_phone')
  assert.match(second.body.error.message, /This sign-in has already registered another phone/)
  // Registering the same one again still gives 200 new:false
  const same = await call(app, 'POST', '/v1/phones', { token: v.access, body: phoneBody(V.id, V.keys, V.label) })
  assert.equal(same.status, 200, same.raw)
  // Phone W registered by another session in the account, "re-register" W\'s id with v\'s session (would hang W under v\'s session): also 409
  const w = await emailLogin(app, email, 'old-password-07o')
  const W = await registerPhone(app, w.access, 'another phone')
  const steal = await call(app, 'POST', '/v1/phones', { token: v.access, body: phoneBody(W.id, W.keys, W.label) })
  assert.equal(steal.status, 409, steal.raw)
  assert.equal(steal.body.error.code, 'device_id_taken', 'W\'s original session is still alive, re-hanging it is not allowed')
  // After the first phone is removed (marked revoked directly here, the session kept), registering in the same session with a new id gives 201
  await dbQuery("UPDATE devices SET status = 'revoked' WHERE id = $1", [V.id])
  const again = await call(app, 'POST', '/v1/phones', { token: v.access, body: phoneBody(uid('d'), k, 'new id') })
  assert.equal(again.status, 201, again.raw)
})

test('BE-07 the thief registers their own phone with the victim\'s current session: 409, cannot register; after the victim changes the password only the victim\'s phone is left in the account', async () => {
  n++
  const email = `be07-samesession-${n}@example.com`
  const v = await emailSignup(app, email, 'old-password-07p')
  const V = await registerPhone(app, v.access, 'Victim phone')
  const k = makeDeviceKeys()
  const xid = uid('d')
  const reg = await call(app, 'POST', '/v1/phones', { token: v.access, body: phoneBody(xid, k, 'Thief phone') })
  assert.equal(reg.status, 409, reg.raw)
  const ok = await call(app, 'POST', '/v1/auth/password', {
    token: v.access,
    body: { current_password: 'old-password-07p', new_password: 'new-password-07p' },
  })
  assert.equal(ok.status, 204, ok.raw)
  const left = await dbQuery(
    "SELECT id FROM devices WHERE account_id = $1 AND kind = 'phone' AND status <> 'revoked'",
    [v.accountId],
  )
  assert.deepEqual(
    left.map((r) => r.id),
    [V.id],
  )
})

test('BE-07 the scheduled disabling of expired credentials at the same time as a password change: an already-removed phone is not set back to disabled, and cannot get a challenge afterwards', async () => {
  const s = await setup('old-password-07q')
  try {
    await dbQuery('UPDATE devices SET cred_expires_ms = $2 WHERE id = $1', [s.X.id, clock.now() - 1000])
    const sweep = (app as unknown as { sweepExpiredCredentials(): Promise<number> }).sweepExpiredCredentials
    await asPasswordTx(s.v.accountId, { sessions: true, devices: [s.X.id] }, () => sweep(), 'scheduled disabling')
    assert.equal(await statusOf(s.X.id), 'revoked', 'still revoked')
    const ch = await call(app, 'POST', `/v1/devices/${s.X.id}/challenge`)
    assert.equal(ch.status, 403, ch.raw)
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 a PC approval at the same time as a password change: the approval gets the phone row first, the password change queues behind it, and after commit this pair\'s pairing and ACL are both revoked', async () => {
  const s = await setup('old-password-07r2')
  const holder = new pg.Client({ connectionString: testEnv().DATABASE_URL })
  await holder.connect()
  try {
    // First lock the request of X on pc2: the approval stops at updating the request status (once fixed it already holds the phone row)
    await holder.query('BEGIN')
    await holder.query('SELECT id FROM access_requests WHERE id = $1 FOR UPDATE', [s.pendingId])
    const allowing = allow(s.pc2, s.pendingId, s.X)
    await lockWaiting(holder, 'approval')
    const changing = call(app, 'POST', '/v1/auth/password', {
      token: s.v.access,
      body: { current_password: 'old-password-07r2', new_password: 'new-password-07r2' },
    })
    await locksWaiting(holder, 2, 'approval and password change')
    await holder.query('COMMIT')
    assert.equal((await allowing).status, 200, 'the approval finishes first')
    assert.equal((await changing).status, 204)
    assert.equal(await statusOf(s.X.id), 'revoked')
    const active = await dbQuery("SELECT pc_device_id FROM pairings WHERE phone_device_id = $1 AND status = 'active'", [
      s.X.id,
    ])
    assert.deepEqual(active, [], 'the removed phone has no active pairing left')
    // On the broker the PC cannot deliver to its inbox either (ACL revoked)
    const cred = await deviceCredentials(app, s.pc2)
    const live = await brokerConnect(cred.mqtt_username, cred.mqtt_password)
    try {
      assert.notEqual(await publishVia(live, s.X.id, s.pc2.id), 'sent')
    } finally {
      await live.endAsync(true).catch(() => {})
    }
  } finally {
    await holder.end()
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 a refresh takes the account shared lock first and the password change queues behind it: the change returns 204, and the new session produced by the refresh is voided too', async () => {
  n++
  const email = `be07-refresh2-${n}@example.com`
  const v = await emailSignup(app, email, 'old-password-07s')
  await registerPhone(app, v.access, 'Victim phone')
  const x = await emailLogin(app, email, 'old-password-07s')
  const holder = new pg.Client({ connectionString: testEnv().DATABASE_URL })
  await holder.connect()
  try {
    // Lock the thief\'s session row: the refresh holds the account shared lock and is stuck on this row
    await holder.query('BEGIN')
    await holder.query('SELECT id FROM sessions WHERE refresh_hash = $1 FOR UPDATE', [sha(x.refresh)])
    const refreshing = call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: x.refresh } })
    await lockWaiting(holder, 'refresh')
    const changing = call(app, 'POST', '/v1/auth/password', {
      token: v.access,
      body: { current_password: 'old-password-07s', new_password: 'new-password-07s' },
    })
    await locksWaiting(holder, 2, 'refresh and password change')
    await holder.query('COMMIT')
    const r = await refreshing
    assert.equal((await changing).status, 204)
    assert.equal(r.status, 200, `the refresh finishes first: ${r.raw}`)
    const me = await call(app, 'GET', '/v1/me', { token: r.body.session.access_token })
    assert.equal(me.status, 401, 'the new session produced by the refresh is voided too')
    assert.equal(
      (
        await dbQuery(
          'SELECT 1 FROM sessions WHERE account_id = $1 AND revoked_at_ms IS NULL AND family_id <> (SELECT family_id FROM sessions WHERE access_hash = $2)',
          [v.accountId, sha(v.access)],
        )
      ).length,
      0,
      'no live session besides the one that changed the password',
    )
  } finally {
    await holder.end()
  }
})

test('BE-07 a scan queued while the session is still alive but the scanning phone has been removed: 403, the PC does not join the account', async () => {
  const s = await setup('old-password-07t')
  try {
    const pc3 = await newPcOffer(app, 'Thief PC')
    const r = await asPasswordTx(
      s.v.accountId,
      { devices: [s.X.id] },
      () =>
        call(app, 'POST', `/v1/pc-offers/${pc3.offer.offer_id}/claim`, {
          token: s.x.access,
          body: { phone_device_id: s.X.id },
        }),
      'scan',
    )
    assert.equal(r.status, 403, r.raw)
    assert.equal(r.body.error.code, 'forbidden')
    assert.equal((await dbQuery('SELECT status FROM devices WHERE id = $1', [pc3.id]))[0].status, 'unbound')
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 forgot-password reset carrying the signature of this phone whose credential expired (disabled): this phone still stays', async () => {
  const s = await setup('old-password-07u')
  try {
    await dbQuery("UPDATE devices SET status = 'disabled' WHERE id = $1", [s.V.id])
    const r = await resetWith(s.email, 'new-password-07u', s.V)
    assert.equal(r.status, 200, r.raw)
    assert.equal(await statusOf(s.V.id), 'disabled', 'stays in the account')
    assert.equal(await statusOf(s.X.id), 'revoked')
    assert.equal(
      (await dbQuery("SELECT 1 FROM pairings WHERE phone_device_id = $1 AND status = 'active'", [s.V.id])).length,
      2,
    )
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

// ---------- extra cases (2) ----------

// Broker command hook: pick recognises the command to hold (same as hookBroker in be-45, here picking by command content)
type Exec = (cmds: Record<string, unknown>[]) => Promise<unknown[]>
function hookBroker(
  pick: (c: Record<string, unknown>) => boolean,
  fn: (run: () => Promise<unknown[]>) => Promise<unknown[]>,
): () => void {
  const proto = DynsecAdmin.prototype as unknown as { exec: Exec }
  const orig = proto.exec
  proto.exec = async function (this: unknown, cmds: Record<string, unknown>[]) {
    if (!cmds.some(pick)) return orig.call(this, cmds)
    return fn(() => orig.call(this, cmds))
  }
  return () => {
    proto.exec = orig
  }
}
const gate = () => {
  let open: () => void = () => {}
  const opened = new Promise<void>((r) => {
    open = r
  })
  return { open, opened }
}
// The request holding the lock is stuck on a broker command; the password change is sent, waits on the lock, then released
async function withHeldBroker<T>(
  pick: (c: Record<string, unknown>) => boolean,
  first: () => Promise<T>,
  second: () => Promise<{ status: number; raw: string }>,
  what: string,
): Promise<[T, { status: number; raw: string }]> {
  const g = gate()
  const entered = gate()
  const restore = hookBroker(pick, async (run) => {
    entered.open()
    await g.opened
    return run()
  })
  const watcher = new pg.Client({ connectionString: testEnv().DATABASE_URL })
  await watcher.connect()
  try {
    const p1 = first()
    await entered.opened
    const p2 = second()
    await locksWaiting(watcher, 1, what)
    g.open()
    return [await p1, await p2]
  } finally {
    g.open()
    restore()
    await watcher.end()
  }
}
const changePassword = (s: { v: { access: string } }, from: string, to: string) =>
  call(app, 'POST', '/v1/auth/password', { token: s.v.access, body: { current_password: from, new_password: to } })

test('BE-07 re-registering an existing id: if the original session is still alive it is not re-hung (409 device_id_taken); the thief re-hanging the victim\'s phone or hanging their own phone on the victim\'s session both fail, after the password change the thief is out and the victim\'s phone stays', async () => {
  const s = await setup('old-password-07v')
  try {
    // (2) The thief logs in again with the password (a new session with no phone) and "re-registers" with victim phone V\'s id and public key
    const fresh = await emailLogin(app, s.email, 'old-password-07v')
    const hijack = await call(app, 'POST', '/v1/phones', {
      token: fresh.access,
      body: phoneBody(s.V.id, s.V.keys, s.V.label),
    })
    assert.equal(hijack.status, 409, hijack.raw)
    assert.equal(hijack.body.error.code, 'device_id_taken')
    // (3) Take X\'s id with the victim\'s session and "re-register"
    const plant = await call(app, 'POST', '/v1/phones', {
      token: s.v.access,
      body: phoneBody(s.X.id, s.X.keys, s.X.label),
    })
    assert.equal(plant.status, 409, plant.raw)
    // (4) The victim changes the password: X is out, V stays
    assert.equal((await changePassword(s, 'old-password-07v', 'new-password-07v')).status, 204)
    assert.equal(await statusOf(s.X.id), 'revoked')
    assert.equal(await statusOf(s.V.id), 'active')
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 re-registering an existing id: a normal logout and login again (the original session is void) gets 200 new:false with the old id and continues', async () => {
  const s = await setup('old-password-07w')
  try {
    assert.equal((await call(app, 'POST', '/v1/auth/logout', { token: s.v.access, body: {} })).status, 204)
    const again = await emailLogin(app, s.email, 'old-password-07w')
    const r = await call(app, 'POST', '/v1/phones', {
      token: again.access,
      body: phoneBody(s.V.id, s.V.keys, s.V.label),
    })
    assert.equal(r.status, 200, r.raw)
    assert.equal(r.body.new, false)
    // Afterwards the password change leaves exactly this phone
    assert.equal(
      (
        await call(app, 'POST', '/v1/auth/password', {
          token: again.access,
          body: { current_password: 'old-password-07w', new_password: 'new-password-07w' },
        })
      ).status,
      204,
    )
    assert.equal(await statusOf(s.V.id), 'active')
    assert.equal(await statusOf(s.X.id), 'revoked')
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 concurrency for one phone per session: 6 new ids registered in one session at once, 1 gives 201, 5 give 409 session_has_phone', async () => {
  n++
  const v = await emailSignup(app, `be07-par-${n}@example.com`, 'old-password-07x')
  const res = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      call(app, 'POST', '/v1/phones', { token: v.access, body: phoneBody(uid('d'), makeDeviceKeys(), `concurrent ${i}`) }),
    ),
  )
  const tags = res.map((r) => `${r.status} ${r.body?.error?.code ?? ''}`.trim()).sort()
  assert.deepEqual(tags, ['201', ...Array(5).fill('409 session_has_phone')], tags.join(', '))
  const phones = await dbQuery("SELECT 1 FROM devices WHERE account_id = $1 AND kind = 'phone'", [v.accountId])
  assert.equal(phones.length, 1)
})

test('BE-07 the password-change transaction takes the account lock first and a login with the old password queues behind it: the login gets 401, no session issued', async () => {
  n++
  const email = `be07-login1-${n}@example.com`
  const v = await emailSignup(app, email, 'old-password-07y')
  const accountId = v.accountId
  const before = (await dbQuery('SELECT count(*)::int AS n FROM sessions WHERE account_id = $1', [accountId]))[0].n
  const holder = new pg.Client({ connectionString: testEnv().DATABASE_URL })
  await holder.connect()
  try {
    // Simulate the password-change transaction: lock the account, change the password, void sessions, then commit
    await holder.query('BEGIN')
    await holder.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [accountId])
    const login = call(app, 'POST', '/v1/auth/email/login', { body: { email, password: 'old-password-07y' } })
    await lockWaiting(holder, 'login')
    await holder.query(
      "UPDATE account_identities SET password_hash = 'changed' WHERE account_id = $1 AND provider = 'email'",
      [accountId],
    )
    await holder.query('UPDATE sessions SET revoked_at_ms = $2 WHERE account_id = $1 AND revoked_at_ms IS NULL', [
      accountId,
      clock.now(),
    ])
    await holder.query('COMMIT')
    const r = await login
    assert.equal(r.status, 401, r.raw)
    assert.equal(r.body.error.code, 'invalid_credentials')
  } finally {
    await holder.end()
  }
  const after = (await dbQuery('SELECT count(*)::int AS n FROM sessions WHERE account_id = $1', [accountId]))[0].n
  assert.equal(after, before, 'no new session issued')
})

test('BE-07 a login with the old password takes the account shared lock first and the password change queues behind it: the login gets 200, but this new session is voided with the password change', async () => {
  n++
  const email = `be07-login2-${n}@example.com`
  const v = await emailSignup(app, email, 'old-password-07z')
  await registerPhone(app, v.access, 'Victim phone')
  const holder = new pg.Client({ connectionString: testEnv().DATABASE_URL })
  await holder.connect()
  try {
    // Lock the e-mail login row: the login holds the account shared lock and is stuck re-reading the password
    await holder.query('BEGIN')
    await holder.query("SELECT 1 FROM account_identities WHERE account_id = $1 AND provider = 'email' FOR UPDATE", [
      v.accountId,
    ])
    const login = call(app, 'POST', '/v1/auth/email/login', { body: { email, password: 'old-password-07z' } })
    await lockWaiting(holder, 'login')
    const changing = call(app, 'POST', '/v1/auth/password', {
      token: v.access,
      body: { current_password: 'old-password-07z', new_password: 'new-password-07z' },
    })
    await locksWaiting(holder, 2, 'login and password change')
    await holder.query('COMMIT')
    const r = await login
    assert.equal(r.status, 200, r.raw)
    assert.equal((await changing).status, 204)
    const me = await call(app, 'GET', '/v1/me', { token: r.body.session.access_token })
    assert.equal(me.status, 401, 'the session obtained by the login is voided with the password change')
  } finally {
    await holder.end()
  }
})

test('BE-07 a scan holding the phone row and a separate removal of this phone queued behind it: after commit this pair\'s pairing is revoked too', async () => {
  const s = await setup('old-password-07aa')
  try {
    const pc3 = await newPcOffer(app, 'Thief PC')
    const [claim, del] = await withHeldBroker(
      (c) => c.command === 'createRole' && c.rolename === `role-${pc3.id}`,
      () =>
        call(app, 'POST', `/v1/pc-offers/${pc3.offer.offer_id}/claim`, {
          token: s.x.access,
          body: { phone_device_id: s.X.id },
        }),
      () => call(app, 'DELETE', `/v1/devices/${s.X.id}`, { token: s.v.access }),
      'remove phone',
    )
    assert.equal(claim.status, 200, claim.raw)
    assert.equal(del.status, 204, del.raw)
    const active = await dbQuery("SELECT 1 FROM pairings WHERE phone_device_id = $1 AND status = 'active'", [s.X.id])
    assert.equal(active.length, 0, 'the removed phone has no active pairing left')
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 getting credentials takes the device row first and the password change queues behind it: after the change commits this phone is still disabled on the broker and the new credential cannot connect', async () => {
  const s = await setup('old-password-07ab')
  try {
    const sig = signWith(s.X.keys.signPriv, challengeMessage(s.X.id, s.tokenNonce))
    const [tok, changed] = await withHeldBroker(
      (c) => c.command === 'modifyClient' && c.username === s.X.id,
      () => call(app, 'POST', `/v1/devices/${s.X.id}/token`, { body: { nonce: s.tokenNonce, signature: sig } }),
      () => changePassword(s, 'old-password-07ab', 'new-password-07ab'),
      'password change',
    )
    assert.equal(tok.status, 200, tok.raw)
    assert.equal(changed.status, 204, changed.raw)
    assert.equal(await statusOf(s.X.id), 'revoked')
    assert.equal(await brokerDisabled(s.X.id), true, 'disabled on the broker')
    await assert.rejects(brokerConnect(tok.body.mqtt_username, tok.body.mqtt_password), 'the new credential cannot connect')
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 the password-change transaction takes the lock first and a PC approval queues behind it: the approval gets 410, no pairing for the removed phone', async () => {
  const s = await setup('old-password-07ac')
  try {
    const r = await asPasswordTx(s.v.accountId, { devices: [s.X.id] }, () => allow(s.pc2, s.pendingId, s.X), 'approval')
    assert.equal(r.status, 410, r.raw)
    assert.equal(r.body.error.code, 'expired')
    const active = await dbQuery(
      "SELECT 1 FROM pairings WHERE phone_device_id = $1 AND pc_device_id = $2 AND status = 'active'",
      [s.X.id, s.pc2.id],
    )
    assert.equal(active.length, 0)
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 a registration takes the account lock first and the password change queues behind it: the password change re-queries phones inside the lock, the newly registered phone is removed too', async () => {
  const s = await setup('old-password-07ad')
  try {
    const fresh = await emailLogin(app, s.email, 'old-password-07ad')
    const id = uid('d')
    const [reg, changed] = await withHeldBroker(
      (c) => c.command === 'createClient' && c.username === id,
      () =>
        call(app, 'POST', '/v1/phones', {
          token: fresh.access,
          body: phoneBody(id, makeDeviceKeys(), 'Thief new phone'),
        }),
      () => changePassword(s, 'old-password-07ad', 'new-password-07ad'),
      'password change',
    )
    assert.equal(reg.status, 201, reg.raw)
    assert.equal(changed.status, 204, changed.raw)
    assert.equal(await statusOf(id), 'revoked', 'the newly registered phone is removed too')
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 a scan takes the account lock first and the password change queues behind it: the pairing is created inside the scan transaction and revoked together when the password change removes the phone', async () => {
  const s = await setup('old-password-07ae')
  try {
    const pc3 = await newPcOffer(app, 'Thief PC')
    const [claim, changed] = await withHeldBroker(
      (c) => c.command === 'addRoleACL' && c.acltype === 'publishClientSend' && c.rolename === `role-${pc3.id}`,
      () =>
        call(app, 'POST', `/v1/pc-offers/${pc3.offer.offer_id}/claim`, {
          token: s.x.access,
          body: { phone_device_id: s.X.id },
        }),
      () => changePassword(s, 'old-password-07ae', 'new-password-07ae'),
      'password change',
    )
    assert.equal(claim.status, 200, claim.raw)
    assert.equal(changed.status, 204, changed.raw)
    const active = await dbQuery("SELECT 1 FROM pairings WHERE phone_device_id = $1 AND status = 'active'", [s.X.id])
    assert.equal(active.length, 0)
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 password change with a wrong old password and an invalid new password: the password is not changed, other phones are not removed', async () => {
  const s = await setup('old-password-07af')
  try {
    const wrong = await changePassword(s, 'not-the-password', 'new-password-07af')
    assert.equal(wrong.status, 401, wrong.raw)
    const weak = await changePassword(s, 'old-password-07af', 'short')
    assert.equal(weak.status, 422, weak.raw)
    assert.equal(await statusOf(s.X.id), 'active')
    assert.equal((await call(app, 'GET', '/v1/me', { token: s.x.access })).status, 200)
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

// ---------- extra cases (3) ----------

// Two requests queued: the test first locks the account row, the first request is sent and waits on the lock, then the second is sent and waits too, then release (row locks are granted first come first served)
async function queued<A, B>(accountId: string, first: () => Promise<A>, second: () => Promise<B>, what: string) {
  const holder = new pg.Client({ connectionString: testEnv().DATABASE_URL })
  await holder.connect()
  try {
    await holder.query('BEGIN')
    await holder.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [accountId])
    const p1 = first()
    await locksWaiting(holder, 1, `${what} (first)`)
    const p2 = second()
    await locksWaiting(holder, 2, `${what} (both)`)
    await holder.query('COMMIT')
    return [await p1, await p2] as const
  } finally {
    await holder.end()
  }
}
const loginStatus = async (email: string, password: string) =>
  (await call(app, 'POST', '/v1/auth/email/login', { body: { email, password } })).status

test('BE-07 password change vs password change: the victim commits first, the thief\'s change queued with the old password gets 401 unauthenticated and changes nothing; the password that can log in at the end is the victim\'s new one', async () => {
  const s = await setup('old-password-07ag')
  try {
    const [victim, thief] = await queued(
      s.v.accountId,
      () => changePassword(s, 'old-password-07ag', 'victim-password-07ag'),
      () =>
        call(app, 'POST', '/v1/auth/password', {
          token: s.x.access,
          body: { current_password: 'old-password-07ag', new_password: 'thief-password-07ag' },
        }),
      'two password changes',
    )
    assert.equal(victim.status, 204, victim.raw)
    assert.equal(thief.status, 401, thief.raw)
    assert.equal(thief.body.error.code, 'unauthenticated', 'the thief\'s session was voided by the victim\'s password change')
    assert.equal(await loginStatus(s.email, 'victim-password-07ag'), 200)
    assert.equal(await loginStatus(s.email, 'thief-password-07ag'), 401)
    assert.equal(await statusOf(s.V.id), 'active', 'the victim\'s phone stays')
    assert.equal(await statusOf(s.X.id), 'revoked')
    assert.equal((await call(app, 'GET', '/v1/me', { token: s.v.access })).status, 200, 'the victim\'s session stays')
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 two password changes in a row on the same session: the first to arrive commits, the later one with the old password gets 401 invalid_credentials, the password is the first one\'s', async () => {
  const s = await setup('old-password-07ah')
  try {
    const [a, b] = await queued(
      s.v.accountId,
      () => changePassword(s, 'old-password-07ah', 'first-password-07ah'),
      () => changePassword(s, 'old-password-07ah', 'second-password-07ah'),
      'two password changes',
    )
    assert.equal(a.status, 204, a.raw)
    assert.equal(b.status, 401, b.raw)
    assert.equal(b.body.error.code, 'invalid_credentials', 'the old password is no longer the current password')
    assert.equal(await loginStatus(s.email, 'first-password-07ah'), 200)
    assert.equal(await loginStatus(s.email, 'second-password-07ah'), 401)
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 reset vs password change: the victim\'s reset by code commits first, the thief\'s change queued with the old password gets 401 and changes nothing; the password that can log in at the end is the reset one', async () => {
  const s = await setup('old-password-07ai')
  try {
    clock.advance(61 * 1000)
    const start = await call(app, 'POST', '/v1/auth/email/start', { body: { email: s.email } })
    assert.equal(start.status, 202, start.raw)
    const code = lastEmailCode(s.email)
    const [reset, thief] = await queued(
      s.v.accountId,
      () =>
        call(app, 'POST', '/v1/auth/email/verify', {
          body: { challenge_id: start.body.challenge_id, code, password: 'reset-password-07ai' },
        }),
      () =>
        call(app, 'POST', '/v1/auth/password', {
          token: s.x.access,
          body: { current_password: 'old-password-07ai', new_password: 'thief-password-07ai' },
        }),
      'reset and password change',
    )
    assert.equal(reset.status, 200, reset.raw)
    assert.equal(thief.status, 401, thief.raw)
    assert.equal(await loginStatus(s.email, 'reset-password-07ai'), 200)
    assert.equal(await loginStatus(s.email, 'thief-password-07ai'), 401)
    assert.equal((await call(app, 'GET', '/v1/me', { token: reset.body.session.access_token })).status, 200)
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 another phone in the account whose credential expired (disabled): removed on password change too, cannot get a challenge', async () => {
  const s = await setup('old-password-07aj')
  try {
    await dbQuery("UPDATE devices SET status = 'disabled' WHERE id = $1", [s.X.id])
    assert.equal((await changePassword(s, 'old-password-07aj', 'new-password-07aj')).status, 204)
    assert.equal(await statusOf(s.X.id), 'revoked')
    assert.equal((await call(app, 'POST', `/v1/devices/${s.X.id}/challenge`)).status, 403)
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

test('BE-07 another phone in the account whose credential expired (disabled): removed on reset too, cannot get a challenge', async () => {
  const s = await setup('old-password-07ak')
  try {
    await dbQuery("UPDATE devices SET status = 'disabled' WHERE id = $1", [s.X.id])
    const r = await resetWith(s.email, 'new-password-07ak', s.V)
    assert.equal(r.status, 200, r.raw)
    assert.equal(await statusOf(s.X.id), 'revoked')
    assert.equal((await call(app, 'POST', `/v1/devices/${s.X.id}/challenge`)).status, 403)
  } finally {
    await s.xLive.endAsync(true).catch(() => {})
  }
})

// A fault that only errors at commit time (a deferred constraint trigger on the e-mail login row): tells apart "writing the password inside the transaction" from "writing it outside the transaction"
async function failAtCommit(accountId: string, name: string): Promise<() => Promise<void>> {
  await dbQuery(
    `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN IF NEW.account_id = '${accountId}' THEN RAISE EXCEPTION 'be07 commit injected'; END IF; RETURN NEW; END $$`,
  )
  await dbQuery(
    `CREATE CONSTRAINT TRIGGER ${name} AFTER UPDATE ON account_identities DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ${name}()`,
  )
  return async () => {
    await dbQuery(`DROP TRIGGER ${name} ON account_identities`)
    await dbQuery(`DROP FUNCTION ${name}()`)
  }
}

test('BE-07 a password change that errors at commit: everything rolls back, phones, sessions and password are untouched', async () => {
  const s = await setup('old-password-07al')
  const drop = await failAtCommit(s.v.accountId, `be07_commit_${n}`)
  try {
    const r = await changePassword(s, 'old-password-07al', 'new-password-07al')
    assert.equal(r.status, 500, r.raw)
    assert.equal(await statusOf(s.X.id), 'active', 'removal rolled back too')
    assert.equal((await call(app, 'GET', '/v1/me', { token: s.x.access })).status, 200, 'session not voided')
  } finally {
    await drop()
    await s.xLive.endAsync(true).catch(() => {})
  }
  assert.equal(await loginStatus(s.email, 'old-password-07al'), 200, 'password unchanged')
})

test('BE-07 a reset that errors at commit: everything rolls back, phones, sessions and password are untouched', async () => {
  const s = await setup('old-password-07am')
  const drop = await failAtCommit(s.v.accountId, `be07_commit_r_${n}`)
  try {
    const r = await resetWith(s.email, 'new-password-07am')
    assert.equal(r.status, 500, r.raw)
    assert.equal(await statusOf(s.V.id), 'active')
    assert.equal(await statusOf(s.X.id), 'active')
    assert.equal((await call(app, 'GET', '/v1/me', { token: s.x.access })).status, 200, 'session not voided')
  } finally {
    await drop()
    await s.xLive.endAsync(true).catch(() => {})
  }
  assert.equal(await loginStatus(s.email, 'old-password-07am'), 200, 'password unchanged')
})

// ---------- extra cases (4) ----------

test('BE-07 the original session expired (30 days without opening the app) and logs in again: registering with the old id gives 200 new:false (S13); when not expired it is still 409 device_id_taken', async () => {
  n++
  const email = `be07-expired-${n}@example.com`
  const v = await emailSignup(app, email, 'old-password-07an')
  const V = await registerPhone(app, v.access, 'Victim phone')
  // When the original session\'s refresh token expires (issued at + 30 days); the boundary is the same as in session.ts refresh: refresh_expires_ms <= now counts as expired
  const [{ refresh_expires_ms: exp }] = await dbQuery<{ refresh_expires_ms: string }>(
    'SELECT refresh_expires_ms FROM sessions WHERE access_hash = $1',
    [sha(v.access)],
  )
  const expMs = Number(exp)
  assert.equal(expMs - clock.now(), 30 * 24 * 3600 * 1000, 'refresh token valid for 30 days')
  // At moment `at`, register with the old id from another login
  const registerAt = async (at: number) => {
    clock.advance(at - clock.now())
    const l = await emailLogin(app, email, 'old-password-07an')
    return call(app, 'POST', '/v1/phones', { token: l.access, body: phoneBody(V.id, V.keys, V.label) })
  }
  // Just logged in: the original session is still alive, other sessions cannot re-hang it
  const r0 = await registerAt(clock.now())
  assert.equal(`${r0.status} ${r0.body?.error?.code}`, '409 device_id_taken', r0.raw)
  // About 2 hours: the session token (1 hour) has expired, the refresh token has not, so it still counts as alive
  const r1 = await registerAt(clock.now() + 2 * 3600 * 1000)
  assert.equal(`${r1.status} ${r1.body?.error?.code}`, '409 device_id_taken', `2 hours: ${r1.raw}`)
  // Exactly 30 days minus 1 ms: the refresh token has not expired
  const r2 = await registerAt(expMs - 1)
  assert.equal(`${r2.status} ${r2.body?.error?.code}`, '409 device_id_taken', `30 days minus 1 ms: ${r2.raw}`)
  // Exactly 30 days: the refresh token expires (<= now), the original session no longer counts as alive, registering with the old id gives 200 new:false
  const r3 = await registerAt(expMs)
  assert.equal(r3.status, 200, `exactly 30 days: ${r3.raw}`)
  assert.equal(r3.body.new, false)
})

test('BE-07 the same id registered by two different sessions at once: the first to arrive gets 201, the later one gets 409 device_id_taken after the lock', async () => {
  n++
  const email = `be07-twosessions-${n}@example.com`
  const a = await emailSignup(app, email, 'old-password-07ao')
  const b = await emailLogin(app, email, 'old-password-07ao')
  const id = uid('d')
  const k = makeDeviceKeys()
  const [first, second] = await withHeldBroker(
    (c) => c.command === 'createClient' && c.username === id,
    () => call(app, 'POST', '/v1/phones', { token: a.access, body: phoneBody(id, k, 'double tap') }),
    () => call(app, 'POST', '/v1/phones', { token: b.access, body: phoneBody(id, k, 'double tap') }),
    'registration of the later one',
  )
  assert.equal(first.status, 201, first.raw)
  assert.equal(second.status, 409, second.raw)
  assert.equal((second as { body?: { error?: { code?: string } } }).body?.error?.code, 'device_id_taken')
})
