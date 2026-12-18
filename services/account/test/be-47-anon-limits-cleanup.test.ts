// BE-47: things that can be created without logging in (device challenges, PC offers and the unbound PCs created with
// them, email-code challenges) have rate limits and expiry cleanup (staged data is deleted once expired; the
// wrong-password counter also resets after 7 consecutive days with no attempt).
// - Device challenge (POST /v1/devices/{id}/challenge): at most 600 per minute per IP; the quota is taken before the
//   device lookup and challenge creation; unknown devices (404) count too; over the limit gives 429 rate_limited with
//   Retry-After and RateLimit-* headers, and a blocked request creates no challenge.
// - PC offer (POST /v1/pc-offers): 30 per hour per IP (pre-existing), also under concurrency.
// - Email code (POST /v1/auth/email/start): 20 per hour per IP (pre-existing, BE-02), also under concurrency.
// - Periodic cleanup (app.sweepExpired(), runs every SWEEP_INTERVAL_SEC seconds after startup, default 300):
//   device challenges expired for 5 minutes, unclaimed offers expired for 24 hours, unbound PCs with no offer for
//   7 days (including their broker identity; the latest offer time counts even if the offers are long gone),
//   email-code challenges expired for 24 hours, expired file parts (including files on disk), part directories on
//   disk with no record, rate-limit counters whose window ended 1 hour ago (window end + 1 hour - 1 second is kept,
//   + 1 second is deleted); consecutive wrong-password counters (pwfail-email) with no attempt for 7 days are
//   deleted; unknown keys are never deleted.
// - Wrong-password counter: resets after 7 consecutive days with no attempt (without waiting for the sweep; the next
//   attempt counts from 1); an attempt blocked while locked still counts as an attempt.
// - Unbound PCs do not occupy the broker: creating an offer only creates the device record; the broker identity is
//   created when the offer is claimed into an account (reused if present). If the broker errors during claim, the
//   offer and PC are untouched and the call returns 5xx; scanning again works. If deleting a broker identity fails
//   during cleanup, that PC is kept for the next round without interrupting the rest of the cleanup.
// - Deleting an account also deletes its parts on disk.
// - Retention boundaries: 1 second short of the retention period is kept, 1 second past is deleted; after deletion,
//   reading the offer is 404, fetching a challenge is 404, and submitting the code is 401.
// - Cleanup racing with offer creation: whichever locks the PC row first, the PC is never half-deleted.

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import pg from 'pg'
import { DynsecAdmin } from '../src/broker/dynsec.ts'
import { configFromEnv } from '../src/config.ts'
import { keyedHash } from '../src/security/crypto.ts'
import {
  actionMessage,
  brokerConnect,
  Clock,
  call,
  dbQuery,
  deviceCredentials,
  deviceRequest,
  emailSignup,
  lastEmailCode,
  makeApp,
  makeDeviceKeys,
  newPcOffer,
  offerFor,
  registerPhone,
  resetDb,
  signWith,
  sleep,
  TEST_PASSWORD,
  testEnv,
  uid,
} from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>
let broker: DynsecAdmin
const BLOB_DIR = path.join(os.tmpdir(), `pp-blobs-${process.pid}`)

const MIN = 60 * 1000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const CHALLENGES_PER_IP_MIN = 600

before(async () => {
  await resetDb()
  app = await makeApp(clock)
  const env = testEnv()
  broker = new DynsecAdmin(
    String(env.BROKER_URL),
    String(env.BROKER_ADMIN_USER),
    String(env.BROKER_ADMIN_PASSWORD),
    'account-service',
    String(env.BROKER_SERVICE_PASSWORD),
  )
  await broker.connect()
})
after(async () => {
  await broker?.close()
  await app?.close()
})

type Res = Awaited<ReturnType<typeof call>>
const tag = (r: Res) => `${r.status} ${r.body?.error?.code ?? ''}`.trim()
const challenge = (deviceId: string, ip: string) =>
  call(app, 'POST', `/v1/devices/${deviceId}/challenge`, { headers: { 'x-forwarded-for': ip } })
const countRows = async (sql: string, params: unknown[] = []) =>
  Number((await dbQuery<{ n: string }>(`SELECT count(*)::text AS n FROM ${sql}`, params))[0]?.n)
const sweep = () => (app as unknown as { sweepExpired: () => Promise<Record<string, number>> }).sweepExpired()
const brokerHasClient = async (username: string) => {
  try {
    await broker.exec([{ command: 'getClient', username }])
    return true
  } catch {
    return false
  }
}

// ---------- Device challenge: rate limit ----------

test('BE-47 device challenge: 600 per minute per IP (unknown devices count too), the 601st gets 429 with Retry-After and RateLimit headers and creates no challenge; other IPs are unaffected; recovers after 1 minute', async () => {
  const pc = await newPcOffer(app)
  const ip = '192.0.2.47'
  // the first 599 hit nonexistent devices: 404, but each takes quota
  for (let i = 0; i < CHALLENGES_PER_IP_MIN - 1; i++) {
    const r = await challenge(uid('d'), ip)
    assert.equal(r.status, 404, `attempt ${i + 1}`)
  }
  const last = await challenge(pc.id, ip)
  assert.equal(last.status, 200, '600th allowed')
  assert.equal(last.headers['ratelimit-limit'], String(CHALLENGES_PER_IP_MIN))
  assert.equal(last.headers['ratelimit-remaining'], '0')
  const before = await countRows('device_challenges WHERE device_id = $1', [pc.id])
  const over = await challenge(pc.id, ip)
  assert.equal(tag(over), '429 rate_limited', '601st')
  assert.equal(over.headers['retry-after'], '60', '1-minute window, a full minute left')
  assert.equal(over.headers['ratelimit-limit'], String(CHALLENGES_PER_IP_MIN))
  assert.equal(over.headers['ratelimit-remaining'], '0')
  assert.equal(await countRows('device_challenges WHERE device_id = $1', [pc.id]), before, 'a blocked request creates no challenge')
  assert.equal((await challenge(pc.id, '192.0.2.48')).status, 200, 'other IP')
  clock.advance(59 * 1000)
  const r59 = await challenge(pc.id, ip)
  assert.equal(tag(r59), '429 rate_limited', 'still blocked at 59 seconds')
  assert.equal(r59.headers['retry-after'], '1')
  clock.advance(1000)
  assert.equal((await challenge(pc.id, ip)).status, 200, 'after 1 minute')
})

// Concurrency: the same IP first uses 570, then sends 60 at once (truly overlapping): exactly 30 get 200, 30 get 429, and exactly 30 more challenge rows exist.
test('BE-47 device challenge concurrency: with 30 quota left, 60 simultaneous requests from one IP allow exactly 30 and create only 30 challenges', async () => {
  clock.advance(MIN)
  const pc = await newPcOffer(app)
  const ip = '192.0.2.49'
  for (let i = 0; i < CHALLENGES_PER_IP_MIN - 30; i++) assert.equal((await challenge(uid('d'), ip)).status, 404)
  const before = await countRows('device_challenges WHERE device_id = $1', [pc.id])
  const results = await Promise.all(Array.from({ length: 60 }, () => challenge(pc.id, ip)))
  assert.deepEqual(
    results.filter((r) => r.status !== 200 && tag(r) !== '429 rate_limited').map(tag),
    [],
    'only 200 or 429 allowed',
  )
  assert.equal(results.filter((r) => r.status === 200).length, 30, 'exactly 30 allowed')
  assert.equal(await countRows('device_challenges WHERE device_id = $1', [pc.id]), before + 30, 'exactly 30 more challenges')
})

// ---------- PC offer, email code: boundaries and concurrency of the existing limits ----------

test('BE-47 offer: 30 per hour per IP, the 31st gets Retry-After 3600, still blocked at 59 minutes and recovers at 60; a blocked request creates no offer and no device', async () => {
  const ip = '192.0.2.50'
  const offer = (id = uid('d')) => {
    const k = makeDeviceKeys()
    return call(app, 'POST', '/v1/pc-offers', {
      body: { pc_device_id: id, sign_public_key: k.signPub, agree_public_key: k.agreePub, label: 'spam-offers' },
      headers: { 'x-forwarded-for': ip },
    })
  }
  for (let i = 0; i < 30; i++) assert.equal((await offer()).status, 201, `attempt ${i + 1}`)
  const blockedId = uid('d')
  const over = await offer(blockedId)
  assert.equal(tag(over), '429 rate_limited', '31st')
  assert.equal(over.headers['retry-after'], '3600')
  assert.equal(await countRows('devices WHERE id = $1', [blockedId]), 0, 'a blocked request creates no device')
  clock.advance(59 * MIN)
  assert.equal(tag(await offer()), '429 rate_limited', 'still blocked at 59 minutes')
  clock.advance(MIN)
  assert.equal((await offer()).status, 201, 'after 60 minutes')
})

test('BE-47 offer concurrency: 60 simultaneous requests from one IP (each a new PC id), exactly 30 get 201, only 30 offers and 30 unbound PCs are created', async () => {
  clock.advance(HOUR)
  const ip = '192.0.2.51'
  const ids = Array.from({ length: 60 }, () => uid('d'))
  const results = await Promise.all(
    ids.map((id) => {
      const k = makeDeviceKeys()
      return call(app, 'POST', '/v1/pc-offers', {
        body: { pc_device_id: id, sign_public_key: k.signPub, agree_public_key: k.agreePub, label: 'concurrent' },
        headers: { 'x-forwarded-for': ip },
      })
    }),
  )
  assert.deepEqual(
    results.filter((r) => r.status !== 201 && tag(r) !== '429 rate_limited').map(tag),
    [],
    'only 201 or 429 allowed',
  )
  assert.equal(results.filter((r) => r.status === 201).length, 30)
  assert.equal(await countRows('devices WHERE id = ANY($1)', [ids]), 30, 'only 30 PCs created')
  assert.equal(await countRows('pc_offers WHERE pc_device_id = ANY($1)', [ids]), 30, 'only 30 offers created')
})

test('BE-47 email-code concurrency: one IP sends codes to 60 emails at once, exactly 20 get 202, only 20 code challenges are created', async () => {
  clock.advance(HOUR)
  const ip = '192.0.2.52'
  const emails = Array.from({ length: 60 }, (_, i) => `be47-ip-race-${i}@example.com`)
  const results = await Promise.all(
    emails.map((email) =>
      call(app, 'POST', '/v1/auth/email/start', { body: { email }, headers: { 'x-forwarded-for': ip } }),
    ),
  )
  assert.deepEqual(
    results.filter((r) => r.status !== 202 && tag(r) !== '429 rate_limited').map(tag),
    [],
    'only 202 or 429 allowed',
  )
  assert.equal(results.filter((r) => r.status === 202).length, 20)
  const hashes = emails.map((e) => keyedHash(String(testEnv().DATA_KEY), e))
  assert.equal(await countRows('email_challenges WHERE email_hash = ANY($1)', [hashes]), 20)
})

// ---------- Periodic cleanup ----------

test('BE-47 cleanup of device challenges: those expired for 5 minutes are deleted (used or not); unexpired ones and ones expired for under 5 minutes are kept', async () => {
  clock.advance(HOUR)
  const pc = await newPcOffer(app)
  const ip = '192.0.2.60'
  const old1 = await challenge(pc.id, ip)
  const old2 = await challenge(pc.id, ip)
  // use one (a device-signed request)
  await deviceRequest(app, pc, 'GET', `/v1/pc-offers/${pc.offer.offer_id}`)
  clock.advance(60 * 1000 + 5 * MIN) // the ones above have been expired for 5 minutes
  const recent = await challenge(pc.id, ip) // just created
  clock.advance(61 * 1000) // recent expired 1 second ago
  const live = await challenge(pc.id, ip)
  const used = (
    await dbQuery<{ nonce: string }>('SELECT nonce FROM device_challenges WHERE device_id = $1 AND used', [pc.id])
  ).map((x) => x.nonce)
  assert.equal(used.length, 1, 'one used challenge exists before cleanup')
  await sweep()
  const left = (
    await dbQuery<{ nonce: string }>('SELECT nonce FROM device_challenges WHERE device_id = $1', [pc.id])
  ).map((x) => x.nonce)
  assert.ok(!left.includes(used[0]), 'the used one, expired for 5 minutes, is deleted')
  assert.ok(!left.includes(old1.body.nonce) && !left.includes(old2.body.nonce), 'ones expired for 5 minutes are deleted')
  assert.deepEqual(left.sort(), [recent.body.nonce, live.body.nonce].sort(), 'only the just-expired (under 5 minutes) and unexpired remain')
  // the unexpired one still works
  const p = `/v1/pc-offers/${pc.offer.offer_id}`
  const signed = await call(app, 'GET', p, {
    headers: {
      'x-device-id': pc.id,
      'x-nonce': live.body.nonce,
      'x-signature': signWith(pc.keys.signPriv, actionMessage(pc.id, live.body.nonce, 'GET', p)),
    },
  })
  assert.equal(signed.status, 200, 'the unexpired challenge still works')
})

test('BE-47 cleanup of offers: unclaimed offers expired for 24 hours are deleted (cancelled ones too); unexpired, expired under 24 hours, and claimed ones are kept', async () => {
  clock.advance(DAY)
  const pc = await newPcOffer(app)
  const firstOffer = pc.offer.offer_id
  const again = await offerFor(app, pc) // new offer: the first becomes cancelled
  assert.equal(again.status, 201)
  // the claimed offer
  const { access } = await emailSignup(app, 'be47-claim@example.com')
  const phone = await registerPhone(app, access)
  const claimed = await newPcOffer(app)
  assert.equal(
    (
      await call(app, 'POST', `/v1/pc-offers/${claimed.offer.offer_id}/claim`, {
        token: access,
        body: { phone_device_id: phone.id },
      })
    ).status,
    200,
  )
  clock.advance(23 * HOUR)
  const recent = await offerFor(app, pc) // the same PC offers again 23 hours later (still in use, so not deleted as idle)
  assert.equal(recent.status, 201)
  clock.advance(HOUR + 5 * MIN + 1000) // the first two offers have been expired for 24 hours; recent for 1 hour
  const live = await offerFor(app, pc)
  assert.equal(live.status, 201)
  await sweep()
  const left = new Set((await dbQuery<{ id: string }>('SELECT id FROM pc_offers')).map((x) => x.id))
  assert.ok(!left.has(firstOffer), 'the cancelled offer, expired for 24 hours, is deleted')
  assert.ok(!left.has(again.body.offer_id), 'the unclaimed offer, expired for 24 hours, is deleted')
  assert.ok(left.has(claimed.offer.offer_id), 'the claimed one is kept')
  assert.ok(left.has(recent.body.offer_id), 'expired for under 24 hours is kept')
  assert.ok(left.has(live.body.offer_id), 'unexpired is kept')
  // an offer expired for under 24 hours (cancelled): the PC still sees cancelled (not 404)
  const st = await deviceRequest(app, pc, 'GET', `/v1/pc-offers/${recent.body.offer_id}`)
  assert.equal(st.status, 200)
  assert.equal(st.body.status, 'cancelled')
})

test('BE-47 cleanup of unbound PCs: those with no offer for 7 days are deleted (including broker identity); the same PC can offer again with 201 afterwards; recently offered PCs (even if the offers are gone) and claimed ones are kept', async () => {
  clock.advance(DAY)
  const stale = await newPcOffer(app, 'idle-pc')
  const keepAlive = await newPcOffer(app, 'offered-recently')
  const { access } = await emailSignup(app, 'be47-bound@example.com')
  const phone = await registerPhone(app, access)
  const bound = await newPcOffer(app, 'claimed-pc')
  await call(app, 'POST', `/v1/pc-offers/${bound.offer.offer_id}/claim`, {
    token: access,
    body: { phone_device_id: phone.id },
  })
  assert.equal(await brokerHasClient(stale.id), false, 'an unbound PC has no identity on the broker')
  assert.equal(await brokerHasClient(bound.id), true, 'only exists after claiming into an account')
  clock.advance(2 * DAY)
  assert.equal((await offerFor(app, keepAlive)).status, 201, 'offers again 2 days later')
  clock.advance(2 * DAY)
  await sweep()
  assert.equal(
    await countRows('pc_offers WHERE pc_device_id = $1', [keepAlive.id]),
    0,
    'its offer expired 24 hours ago and has been cleaned',
  )
  assert.equal(await countRows('devices WHERE id = $1', [keepAlive.id]), 1, 'offer cleaned, PC kept')
  clock.advance(3 * DAY + 1000) // stale: 7 days 1 second since its offer; keepAlive: 5 days 1 second since its latest offer
  await sweep()
  assert.equal(await countRows('devices WHERE id = $1', [stale.id]), 0, 'unbound PC with no offer for 7 days is deleted')
  assert.equal(await countRows('pc_offers WHERE pc_device_id = $1', [stale.id]), 0, 'its offers are deleted with it')
  assert.equal(await brokerHasClient(stale.id), false)
  assert.equal(await countRows('devices WHERE id = $1', [keepAlive.id]), 1, 'a PC that offered within 7 days is kept (even if its offers are long gone)')
  assert.equal(await brokerHasClient(keepAlive.id), false, 'not claimed, still not on the broker')
  assert.equal(await countRows("devices WHERE id = $1 AND status = 'active'", [bound.id]), 1, 'the claimed one is kept')
  assert.equal(await brokerHasClient(bound.id), true)
  // the same PC (same id, same keys) comes back and offers again: created as usual
  const back = await offerFor(app, stale)
  assert.equal(back.status, 201, `offer again ${back.raw}`)
  assert.equal(await brokerHasClient(stale.id), false, 'offering again does not create a broker identity either')
  const st = await deviceRequest(app, stale, 'GET', `/v1/pc-offers/${back.body.offer_id}`)
  assert.equal(st.status, 200)
  assert.equal(st.body.status, 'open')
})

test('BE-47 cleanup of email-code challenges: those expired for 24 hours are deleted; just-expired ones are kept (submitting still gives 410); unexpired ones are kept and usable', async () => {
  clock.advance(DAY)
  const send = async (email: string) => {
    clock.advance(61 * 1000)
    const s = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
    assert.equal(s.status, 202)
    return { id: s.body.challenge_id as string, code: lastEmailCode(email) }
  }
  const old = await send('be47-old@example.com')
  clock.advance(10 * MIN + DAY) // expired for 24 hours
  const recent = await send('be47-recent@example.com')
  clock.advance(10 * MIN + 1000) // just expired
  const live = await send('be47-live@example.com')
  const r = await sweep()
  assert.ok(r.email_challenges >= 1)
  const left = new Set((await dbQuery<{ id: string }>('SELECT id FROM email_challenges')).map((x) => x.id))
  assert.ok(!left.has(old.id), 'expired for 24 hours is deleted')
  assert.ok(left.has(recent.id) && left.has(live.id), 'just-expired and unexpired are kept')
  const late = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: recent.id, code: recent.code, password: TEST_PASSWORD },
  })
  assert.equal(tag(late), '410 expired', 'submitting a just-expired one still gives 410')
  const ok = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: live.id, code: live.code, password: TEST_PASSWORD },
  })
  assert.equal(ok.status, 200, 'the unexpired one still works')
})

// ---------- Periodic cleanup: retention boundaries (1 second short is kept, 1 second past is deleted) ----------

test('BE-47 device-challenge cleanup boundary: expired 4m59s is kept, expired 5m1s is deleted', async () => {
  clock.advance(DAY)
  const pc = await newPcOffer(app)
  const ch = await challenge(pc.id, '192.0.2.61')
  assert.equal(ch.status, 200)
  clock.advance(60 * 1000 + 5 * MIN - 1000) // expired 4m59s
  await sweep()
  assert.equal(await countRows('device_challenges WHERE nonce = $1', [ch.body.nonce]), 1, '1 second short of 5 minutes is kept')
  clock.advance(2000) // expired 5m1s
  await sweep()
  assert.equal(await countRows('device_challenges WHERE nonce = $1', [ch.body.nonce]), 0, 'ones expired for 5 minutes are deleted')
})

test('BE-47 offer cleanup boundary: a cancelled offer expired 23h59m59s is still there (the PC sees cancelled), expired 24h1s is deleted, then the PC gets 404 reading it', async () => {
  clock.advance(DAY)
  const pc = await newPcOffer(app)
  const first = pc.offer.offer_id // expires after 5 minutes
  clock.advance(23 * HOUR)
  assert.equal((await offerFor(app, pc)).status, 201, 'the PC replaces its offer 23 hours later (still in use), the first offer is cancelled')
  clock.advance(HOUR + 5 * MIN - 1000) // the first offer expired 23h59m59s
  await sweep()
  assert.equal(await countRows('pc_offers WHERE id = $1', [first]), 1, '1 second short of 24 hours is kept')
  const st = await deviceRequest(app, pc, 'GET', `/v1/pc-offers/${first}`)
  assert.equal(st.status, 200)
  assert.equal(st.body.status, 'cancelled', 'the PC still sees cancelled')
  clock.advance(2000) // expired 24h1s
  await sweep()
  assert.equal(await countRows('pc_offers WHERE id = $1', [first]), 0, 'expired for 24 hours is deleted')
  assert.equal(await countRows('devices WHERE id = $1', [pc.id]), 1, 'the PC offered recently, kept')
  assert.equal(tag(await deviceRequest(app, pc, 'GET', `/v1/pc-offers/${first}`)), '404 not_found', 'reading the offer after deletion gives 404')
})

test('BE-47 unbound-PC cleanup boundary: 6d23h59m59s after the latest offer it is still there (offers long gone), 7d1s deleted; afterwards fetching a challenge gives 404, and the same id with new keys can offer again', async () => {
  clock.advance(DAY)
  const pc = await newPcOffer(app, 'boundary')
  clock.advance(2 * DAY)
  await sweep()
  assert.equal(await countRows('pc_offers WHERE pc_device_id = $1', [pc.id]), 0, 'offer expired 24 hours ago and has been cleaned')
  assert.equal(await countRows('devices WHERE id = $1', [pc.id]), 1, '2 days after offering is kept')
  clock.advance(5 * DAY - 1000)
  await sweep()
  assert.equal(await countRows('devices WHERE id = $1', [pc.id]), 1, '1 second short of 7 days is kept')
  clock.advance(2000)
  await sweep()
  assert.equal(await countRows('devices WHERE id = $1', [pc.id]), 0, 'no offer for 7 days is deleted')
  assert.equal(tag(await challenge(pc.id, '192.0.2.62')), '404 not_found', 'PC record deleted, fetching a challenge gives 404')
  const newKeys = makeDeviceKeys()
  const again = await offerFor(app, { id: pc.id, keys: newKeys })
  assert.equal(again.status, 201, `after cleanup the same id re-registers with new keys ${again.raw}`)
  const st = await deviceRequest(app, { id: pc.id, keys: newKeys }, 'GET', `/v1/pc-offers/${again.body.offer_id}`)
  assert.equal(st.status, 200)
  assert.equal(st.body.status, 'open')
})

test('BE-47 email-code-challenge cleanup boundary: expired 23h59m59s is still there (submitting gives 410), 24h1s is deleted, then submitting gives 401 unauthenticated', async () => {
  clock.advance(DAY)
  const email = 'be47-edge@example.com'
  const s = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  assert.equal(s.status, 202)
  const id = s.body.challenge_id as string
  const code = lastEmailCode(email)
  const verify = () =>
    call(app, 'POST', '/v1/auth/email/verify', { body: { challenge_id: id, code, password: TEST_PASSWORD } })
  clock.advance(10 * MIN + DAY - 1000) // expired 23h59m59s
  await sweep()
  assert.equal(await countRows('email_challenges WHERE id = $1', [id]), 1, '1 second short of 24 hours is kept')
  assert.equal(tag(await verify()), '410 expired', 'submitting still gives 410')
  clock.advance(2000)
  await sweep()
  assert.equal(await countRows('email_challenges WHERE id = $1', [id]), 0, 'expired for 24 hours is deleted')
  assert.equal(tag(await verify()), '401 unauthenticated', 'submitting after deletion gives 401')
})

// ---------- Cleanup and offer creation at the same time ----------
// The test opens its own transaction that locks this PC's offer, so offer creation or cleanup stalls midway, then
// watches what the other side does (same approach as be-03).

// Wait until a request is stuck on a lock and its running statement matches any of the patterns
async function waitForLockWait(conn: pg.Client, ...patterns: string[]): Promise<boolean> {
  for (let i = 0; i < 300; i++) {
    // This connection is inside a transaction and pg_stat_activity takes one snapshot per transaction; clear it before each poll to see the latest state
    await conn.query('SELECT pg_stat_clear_snapshot()')
    const r = await conn.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE ANY($1)", [
      patterns,
    ])
    if ((r.rowCount ?? 0) > 0) return true
    await sleep(10)
  }
  return false
}

test('BE-47 cleanup racing with offer creation (offer locks the PC first): cleanup skips this PC without waiting; the offer still gets 201 and the PC is intact', async () => {
  clock.advance(DAY)
  const pc = await newPcOffer(app, 'offering-now')
  clock.advance(7 * DAY + 1000) // no offer for 7 days, so this round would normally clean it
  // The test locks this old offer so offer creation stalls at the cancel step; it has been expired for 24 hours, so the cleanup would block on the test's lock when deleting it.
  // Move its expiry to now (the offer time is unchanged, so the PC still counts as idle for 7 days); cleanup leaves this offer alone.
  await dbQuery('UPDATE pc_offers SET expires_at_ms = $2 WHERE id = $1', [pc.offer.offer_id, clock.now()])
  const lock = new pg.Client({ connectionString: testEnv().DATABASE_URL })
  await lock.connect()
  let pending: Promise<Res> | undefined
  let sweeping: Promise<unknown> | undefined
  try {
    await lock.query('BEGIN')
    await lock.query('SELECT id FROM pc_offers WHERE id = $1 FOR UPDATE', [pc.offer.offer_id])
    pending = offerFor(app, pc)
    // offer creation has read (locked) the PC row and stalls at cancelling the old offer
    assert.ok(await waitForLockWait(lock, "UPDATE pc_offers SET status = 'cancelled'%"), 'offer creation did not stall at cancelling the old offer')
    sweeping = sweep()
    const first = await Promise.race([sweeping.then(() => 'done'), sleep(3000).then(() => 'timeout')])
    assert.equal(first, 'done', 'cleanup must not wait for a PC that is offering')
    await lock.query('COMMIT')
  } finally {
    await lock.query('ROLLBACK').catch(() => {})
    await lock.end()
    // even if an assertion fails, wait for the pending offer and cleanup to finish so nothing leaks into the next test
    await Promise.allSettled([pending, sweeping])
  }
  const res = await pending
  await sweeping
  assert.equal(res?.status, 201, `offer ${res?.raw}`)
  assert.equal(await countRows('devices WHERE id = $1', [pc.id]), 1, 'PC kept')
  const st = await deviceRequest(app, pc, 'GET', `/v1/pc-offers/${res?.body.offer_id}`)
  assert.equal(st.status, 200)
  assert.equal(st.body.status, 'open')
})

test('BE-47 cleanup racing with offer creation (cleanup locks the PC first): the offer waits for cleanup to finish deleting, then creates it as a new PC with 201', async () => {
  clock.advance(DAY)
  const pc = await newPcOffer(app, 'just-cleaned')
  clock.advance(7 * DAY + 1000) // no offer for 7 days
  const lock = new pg.Client({ connectionString: testEnv().DATABASE_URL })
  await lock.connect()
  let pending: Promise<Res> | undefined
  let sweeping: Promise<unknown> | undefined
  try {
    await lock.query('BEGIN')
    await lock.query('SELECT id FROM pc_offers WHERE id = $1 FOR UPDATE', [pc.offer.offer_id])
    sweeping = sweep()
    // cleanup has locked the PC row (it never had a broker identity); deleting the device cascades to its offers and stalls on the offer the test locked
    assert.ok(await waitForLockWait(lock, 'DELETE FROM devices WHERE id%'), 'cleanup did not stall at deleting the device')
    pending = offerFor(app, pc)
    // offer creation stalls too (waiting on the PC row or the offer) and must not get ahead of cleanup
    assert.ok(
      await waitForLockWait(lock, 'SELECT * FROM devices WHERE id%', 'UPDATE pc_offers%', 'INSERT INTO pc_offers%'),
      'offer creation did not stall',
    )
    await lock.query('COMMIT')
  } finally {
    await lock.query('ROLLBACK').catch(() => {})
    await lock.end()
    // even if an assertion fails, wait for the pending offer and cleanup to finish so nothing leaks into the next test
    await Promise.allSettled([pending, sweeping])
  }
  await sweeping
  const res = await pending
  assert.equal(res?.status, 201, `offer ${res?.raw}`)
  assert.equal(await countRows('devices WHERE id = $1', [pc.id]), 1, 'recreated as a new PC')
  const st = await deviceRequest(app, pc, 'GET', `/v1/pc-offers/${res?.body.offer_id}`)
  assert.equal(st.status, 200)
  assert.equal(st.body.status, 'open')
})

test('BE-47 cleanup of file parts: expired ones are deleted (including files on disk); unexpired ones are kept; part directories on disk with no record are deleted; other files are left alone', async () => {
  clock.advance(DAY)
  const { access } = await emailSignup(app, 'be47-blob@example.com')
  const phone = await registerPhone(app, access)
  const bid = () => `b_${uid('x').slice(2)}`
  const part = { data: Buffer.from('ciphertext').toString('base64') }
  const oldBlob = bid()
  assert.equal((await deviceRequest(app, phone, 'PUT', `/v1/blobs/${oldBlob}/0`, part)).status, 200)
  clock.advance(DAY + 1000)
  const liveBlob = bid()
  assert.equal((await deviceRequest(app, phone, 'PUT', `/v1/blobs/${liveBlob}/0`, part)).status, 200)
  // The PUT above also cleans expired parts as a side effect; create another expired one that only the periodic cleanup can delete
  const old2 = bid()
  assert.equal((await deviceRequest(app, phone, 'PUT', `/v1/blobs/${old2}/0`, part)).status, 200)
  await dbQuery('UPDATE blobs SET expires_at_ms = $2 WHERE blob_id = $1', [old2, clock.now() - 1])
  // a directory on disk with no database record (e.g. left behind by an earlier account deletion)
  const orphan = bid()
  mkdirSync(path.join(BLOB_DIR, orphan), { recursive: true })
  writeFileSync(path.join(BLOB_DIR, orphan, '0'), 'x')
  const stranger = path.join(BLOB_DIR, 'not-a-blob.txt')
  writeFileSync(stranger, 'x')
  const r = await sweep()
  assert.ok(r.blobs >= 1)
  assert.equal(await countRows('blobs WHERE blob_id = $1', [old2]), 0, 'the expired record is deleted')
  assert.equal(existsSync(path.join(BLOB_DIR, old2)), false, 'the expired file on disk is deleted')
  assert.equal(existsSync(path.join(BLOB_DIR, oldBlob)), false)
  assert.equal(existsSync(path.join(BLOB_DIR, orphan)), false, 'the part directory with no record is deleted')
  assert.equal(existsSync(stranger), true, 'a file that does not look like a part is left alone')
  assert.equal(await countRows('blobs WHERE blob_id = $1', [liveBlob]), 1, 'unexpired is kept')
  assert.equal(existsSync(path.join(BLOB_DIR, liveBlob, '0')), true)
})

test('BE-47 account deletion: the account\'s staged parts on disk are deleted too', async () => {
  clock.advance(DAY)
  const { access } = await emailSignup(app, 'be47-delete@example.com')
  const phone = await registerPhone(app, access)
  const blob = `b_${uid('x').slice(2)}`
  const part = { data: Buffer.from('ciphertext').toString('base64') }
  assert.equal((await deviceRequest(app, phone, 'PUT', `/v1/blobs/${blob}/0`, part)).status, 200)
  assert.equal(existsSync(path.join(BLOB_DIR, blob, '0')), true)
  const del = await call(app, 'POST', '/v1/account/delete', { token: access, body: { confirm: 'DELETE' } })
  assert.equal(del.status, 204)
  assert.equal(await countRows('blobs WHERE blob_id = $1', [blob]), 0)
  assert.equal(existsSync(path.join(BLOB_DIR, blob)), false, 'parts on disk are deleted (without waiting for the periodic cleanup)')
})

test('BE-47 cleanup of rate counters: those whose window has passed are deleted, those still in the window are kept; wrong-password counters without a last-attempt time and unknown keys are not deleted by time', async () => {
  clock.advance(DAY)
  const now = clock.now()
  const rows: [string, number, number][] = [
    // [key, window_start_ms, count]
    ['ip-offer:192.0.2.1', now - 2 * HOUR - 1, 30], // 1-hour window, past the 1-hour margin -> delete
    ['ip-offer:192.0.2.2', now - 30 * MIN, 30], // still in the window -> keep
    ['ip-challenge:192.0.2.3', now - HOUR - MIN - 1, 600], // 1-minute window + 1-hour margin -> delete
    ['ip-challenge:192.0.2.4', now - 30 * 1000, 600], // keep
    ['email-gap:h-old', now - HOUR - MIN - 1, 1], // 60 seconds -> delete
    ['email-gap:h-new', now - 30 * 1000, 1], // keep
    ['email:h-old', now - 2 * HOUR - 1, 5], // delete
    ['email:h-new', now - 50 * MIN, 5], // keep
    ['codefail-email:h-old', now - 25 * HOUR - 1, 20], // 24-hour window + 1-hour margin -> delete
    ['codefail-email:h-blocked', now - 23 * HOUR, 20], // blocked -> keep
    ['codefail-email:h-24h', now - 24 * HOUR - 1, 20], // just past 24 hours, still within the margin -> keep
    // Wrong-password counters: no last-attempt time here (last_try_ms is null), so whether 7 days have passed cannot be judged -> keep
    ['pwfail-email:h-counting', 0, 4], // 4 consecutive failures, below the lock tier: window_start_ms is 0
    ['pwfail-email:h-locked', now + 10 * MIN, 8], // locked
    ['pwfail-email:h-unlocked', now - 30 * DAY, 9], // lock expired but the count was not reset
    ['pwfail-ip:192.0.2.5', now - HOUR - MIN - 1, 20], // 1 minute -> delete
    ['ip-email:192.0.2.6', now - 2 * HOUR - 1, 20], // delete
    ['ip-verify:192.0.2.7', now - 2 * HOUR - 1, 30], // delete
    ['ip-pwcheck:192.0.2.8', now - 2 * HOUR - 1, 60], // delete
    ['pc-reopen:d_x', now - 2 * HOUR - 1, 30], // delete
    ['some-future-key:x', 0, 1], // unknown -> keep
  ]
  for (const [key, start, count] of rows) {
    await dbQuery('INSERT INTO rate_counters (key, window_start_ms, count) VALUES ($1, $2, $3)', [key, start, count])
  }
  await sweep()
  const left = new Set((await dbQuery<{ key: string }>('SELECT key FROM rate_counters')).map((x) => x.key))
  const gone = [
    'ip-offer:192.0.2.1',
    'ip-challenge:192.0.2.3',
    'email-gap:h-old',
    'email:h-old',
    'codefail-email:h-old',
    'pwfail-ip:192.0.2.5',
    'ip-email:192.0.2.6',
    'ip-verify:192.0.2.7',
    'ip-pwcheck:192.0.2.8',
    'pc-reopen:d_x',
  ]
  const kept = [
    'ip-offer:192.0.2.2',
    'ip-challenge:192.0.2.4',
    'email-gap:h-new',
    'email:h-new',
    'codefail-email:h-blocked',
    'codefail-email:h-24h',
    'pwfail-email:h-counting',
    'pwfail-email:h-locked',
    'pwfail-email:h-unlocked',
    'some-future-key:x',
  ]
  assert.deepEqual(
    gone.filter((k) => left.has(k)),
    [],
    'these windows have passed and should be deleted',
  )
  assert.deepEqual(
    kept.filter((k) => !left.has(k)),
    [],
    'these must not be deleted',
  )
})

// ---------- Rate counters: the "deleted only 1 hour after the window ends" boundary, checked on both sides ----------
// Two rows per time-deletable key kind: 1 second short of 1 hour after the window ends (keep), 1 hour 1 second after (delete).
// The windows are hard-coded here, not read from the code: if the window or margin in the code changes, this test fails.
// A shorter margin (e.g. 59 minutes, 0) would delete the "1 second short" row; a longer one (e.g. 61 minutes) would keep the "1 second over" row.
test('BE-47 rate-counter cleanup boundary: for each key kind, window end + 1 hour - 1 second is kept, + 1 second is deleted', async () => {
  clock.advance(DAY)
  const now = clock.now()
  const windows: [string, number][] = [
    ['ip-challenge:', MIN],
    ['ip-offer:', HOUR],
    ['pc-reopen:', HOUR],
    ['ip-pwcheck:', HOUR],
    ['ip-email:', HOUR],
    ['email-gap:', MIN],
    ['email:', HOUR],
    ['ip-verify:', HOUR],
    ['codefail-email:', DAY],
    ['pwfail-ip:', MIN],
  ]
  for (const [prefix, w] of windows) {
    await dbQuery('INSERT INTO rate_counters (key, window_start_ms, count) VALUES ($1, $2, 1), ($3, $4, 1)', [
      `${prefix}keep`,
      now - w - HOUR + 1000,
      `${prefix}gone`,
      now - w - HOUR - 1000,
    ])
  }
  await sweep()
  const left = new Set((await dbQuery<{ key: string }>('SELECT key FROM rate_counters')).map((x) => x.key))
  assert.deepEqual(
    windows.map(([p]) => `${p}keep`).filter((k) => !left.has(k)),
    [],
    '59m59s after the window ends must not be deleted',
  )
  assert.deepEqual(
    windows.map(([p]) => `${p}gone`).filter((k) => left.has(k)),
    [],
    '1h1s after the window ends should be deleted',
  )
})

// ---------- Wrong-password counter: resets after 7 consecutive days with no attempt ----------

const pwLogin = (email: string, password: string) =>
  call(app, 'POST', '/v1/auth/email/login', {
    body: { email, password },
    headers: {
      'x-forwarded-for': `10.47.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}`,
    },
  })
const WRONG = 'wrong-password-x'

test('BE-47 wrong password is not reset 1 second short of 7 days: after 4 failures, 6d23h59m59s later, sweep and fail once more, it is the 5th consecutive and locks for 1 minute', async () => {
  clock.advance(DAY)
  const email = 'be47-pwfail@example.com'
  await emailSignup(app, email)
  for (let i = 0; i < 4; i++) assert.equal(tag(await pwLogin(email, WRONG)), '401 invalid_credentials')
  clock.advance(7 * DAY - 1000)
  await sweep()
  assert.equal(tag(await pwLogin(email, WRONG)), '401 invalid_credentials', '5th failure')
  const locked = await pwLogin(email, TEST_PASSWORD)
  assert.equal(tag(locked), '429 rate_limited', 'after the 5th consecutive failure it locks for 1 minute, even the right password is refused')
  assert.equal(locked.headers['retry-after'], '60')
})

test('BE-47 wrong password resets after 7 days with no attempt (without waiting for the sweep): after 4 failures, 7 days later one more failure is the 1st, and the right password logs in immediately', async () => {
  clock.advance(DAY)
  const email = 'be47-pwfail-reset@example.com'
  await emailSignup(app, email)
  for (let i = 0; i < 4; i++) assert.equal(tag(await pwLogin(email, WRONG)), '401 invalid_credentials')
  clock.advance(7 * DAY)
  assert.equal(tag(await pwLogin(email, WRONG)), '401 invalid_credentials', '1st failure after the reset')
  const [row] = await dbQuery<{ count: number }>('SELECT count FROM rate_counters WHERE key = $1', [
    `pwfail-email:${keyedHash(String(testEnv().DATA_KEY), email)}`,
  ])
  assert.equal(Number(row?.count), 1, 'counts from 1')
  assert.equal((await pwLogin(email, TEST_PASSWORD)).status, 200, 'not locked')
})

test('BE-47 an attempt blocked while locked still counts: 30 seconds after the 5th failure try again (429); 7 days from the 5th failure but under 7 days from the blocked one, another failure is still the 6th consecutive and locks for 5 minutes', async () => {
  clock.advance(DAY)
  const email = 'be47-pwfail-blocked@example.com'
  await emailSignup(app, email)
  for (let i = 0; i < 5; i++) assert.equal(tag(await pwLogin(email, WRONG)), '401 invalid_credentials')
  clock.advance(30 * 1000)
  assert.equal(tag(await pwLogin(email, WRONG)), '429 rate_limited', 'blocked while locked')
  clock.advance(7 * DAY - 20 * 1000) // 7d10s since the 5th failure, 6d23h59m40s since the blocked attempt
  await sweep()
  assert.equal(tag(await pwLogin(email, WRONG)), '401 invalid_credentials', '6th failure')
  const locked = await pwLogin(email, TEST_PASSWORD)
  assert.equal(tag(locked), '429 rate_limited')
  assert.equal(locked.headers['retry-after'], '300', 'the 6th consecutive failure locks for 5 minutes, not reset')
})

// Attempts spread over several days: the 7 days are counted from the latest attempt, not the first. Every failure must refresh the last-attempt time.
const pwKey = (email: string) => `pwfail-email:${keyedHash(String(testEnv().DATA_KEY), email)}`
const pwCount = async (email: string) =>
  Number(
    (await dbQuery<{ count: number }>('SELECT count FROM rate_counters WHERE key = $1', [pwKey(email)]))[0]?.count ?? 0,
  )

test('BE-47 wrong passwords spread over days (judged at login): one failure on day 0 and one on day 5, another at day 7 + 1 second is the 3rd consecutive, not the 1st', async () => {
  clock.advance(DAY)
  const email = 'be47-pwfail-spread-login@example.com'
  await emailSignup(app, email)
  assert.equal(tag(await pwLogin(email, WRONG)), '401 invalid_credentials', 'day 0')
  clock.advance(5 * DAY)
  assert.equal(tag(await pwLogin(email, WRONG)), '401 invalid_credentials', 'day 5')
  clock.advance(2 * DAY + 1000) // 7d1s since the first, 2d1s since the latest
  assert.equal(tag(await pwLogin(email, WRONG)), '401 invalid_credentials', 'day 7 + 1 second')
  assert.equal(await pwCount(email), 3, 'keeps counting, the 3rd consecutive')
})

test('BE-47 wrong passwords spread over days (periodic cleanup): one failure on day 0 and one on day 5, cleanup at day 7 + 1 second does not delete; it deletes only 7 days 1 second after day 5', async () => {
  clock.advance(DAY)
  const email = 'be47-pwfail-spread-sweep@example.com'
  assert.equal(tag(await pwLogin(email, WRONG)), '401 invalid_credentials', 'day 0')
  clock.advance(5 * DAY)
  assert.equal(tag(await pwLogin(email, WRONG)), '401 invalid_credentials', 'day 5')
  clock.advance(2 * DAY + 1000)
  await sweep()
  assert.equal(await pwCount(email), 2, '7d1s since the first, 2d1s since the latest: not deleted, the count is still 2')
  clock.advance(5 * DAY) // 7d1s since the day-5 attempt
  await sweep()
  assert.equal(await countRows('rate_counters WHERE key = $1', [pwKey(email)]), 0, 'deleted only once 7 days have passed since the latest attempt')
})

test('BE-47 cleanup of wrong-password counters: 6d23h59m59s since the latest attempt is kept, a full 7 days is deleted; other emails still being tried are untouched', async () => {
  clock.advance(DAY)
  const quiet = 'be47-pwfail-quiet@example.com'
  const busy = 'be47-pwfail-busy@example.com'
  const key = (e: string) => `pwfail-email:${keyedHash(String(testEnv().DATA_KEY), e)}`
  assert.equal(tag(await pwLogin(quiet, WRONG)), '401 invalid_credentials', 'an unregistered email is counted too')
  clock.advance(DAY)
  assert.equal(tag(await pwLogin(busy, WRONG)), '401 invalid_credentials')
  clock.advance(6 * DAY - 1000) // quiet: 6d23h59m59s since its latest attempt
  await sweep()
  assert.equal(await countRows('rate_counters WHERE key = $1', [key(quiet)]), 1, '1 second short of 7 days is kept')
  clock.advance(1000) // a full 7 days
  await sweep()
  assert.equal(await countRows('rate_counters WHERE key = $1', [key(quiet)]), 0, 'no attempt for 7 days is deleted')
  assert.equal(await countRows('rate_counters WHERE key = $1', [key(busy)]), 1, 'tried 6 days ago is kept')
})

test('BE-47 cleanup does not unblock wrong codes: 20 wrong codes in a day block the email, after cleanup 23 hours later sending a code is still 429', async () => {
  clock.advance(DAY)
  const email = 'be47-codefail@example.com'
  const send = async () => {
    clock.advance(61 * 1000)
    const s = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
    return s
  }
  for (let round = 0; round < 4; round++) {
    const s = await send()
    assert.equal(s.status, 202)
    const code = lastEmailCode(email)
    const wrong = code === '000000' ? '111111' : '000000'
    for (let i = 0; i < 5; i++) {
      const v = await call(app, 'POST', '/v1/auth/email/verify', {
        body: { challenge_id: s.body.challenge_id, code: wrong, password: TEST_PASSWORD },
      })
      assert.equal(tag(v), '401 invalid_code', `wrong code #${round * 5 + i + 1}`)
    }
  }
  assert.equal(tag(await send()), '429 rate_limited', 'blocked after 20 wrong codes')
  clock.advance(23 * HOUR)
  await sweep()
  assert.equal(tag(await send()), '429 rate_limited', 'still blocked after cleanup')
})

// Wrong-code counting racing with periodic cleanup: the wrong-code step must first ensure the counter row exists, then lock it. The test opens a transaction that locks an expired counter row,
// submits one wrong code so it blocks on that row, deletes the row on the cleanup's behalf, then commits. The wrong-code step must insert a fresh row and count from 1;
// a two-step "insert (skip if present), then SELECT ... FOR UPDATE" would find no row here and this failure would go unrecorded (count 0).
test('BE-47 wrong-code counting racing with cleanup: the expired counter row is deleted before the wrong-code step locks it, and the failure is still recorded as 1', async () => {
  clock.advance(DAY)
  const email = 'be47-codefail-race@example.com'
  clock.advance(61 * 1000)
  const s = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  assert.equal(s.status, 202)
  const challengeId = String(s.body.challenge_id)
  const code = lastEmailCode(email)
  const wrong = code === '000000' ? '111111' : '000000'
  const [ch] = await dbQuery<{ email_hash: string }>('SELECT email_hash FROM email_challenges WHERE id = $1', [
    challengeId,
  ])
  assert.ok(ch, 'the code challenge exists')
  const failKey = `codefail-email:${ch.email_hash}`
  // an expired wrong-code counter row that cleanup should delete (past both the 24-hour window and the 1-hour margin)
  await dbQuery('INSERT INTO rate_counters (key, window_start_ms, count) VALUES ($1, $2, $3)', [
    failKey,
    clock.now() - 25 * HOUR - 1,
    7,
  ])
  const lock = new pg.Client({ connectionString: testEnv().DATABASE_URL })
  await lock.connect()
  let pending: Promise<Res> | undefined
  try {
    await lock.query('BEGIN')
    await lock.query('SELECT key FROM rate_counters WHERE key = $1 FOR UPDATE', [failKey])
    pending = call(app, 'POST', '/v1/auth/email/verify', {
      body: { challenge_id: challengeId, code: wrong, password: TEST_PASSWORD },
    })
    // the wrong-code step blocks on the counter row (the single-statement form blocks at INSERT ... ON CONFLICT, the two-step form at SELECT ... FOR UPDATE)
    assert.ok(
      await waitForLockWait(lock, 'INSERT INTO rate_counters%', 'SELECT count, window_start_ms FROM rate_counters%'),
      'the wrong-code step did not stall at locking the counter row',
    )
    // delete this expired counter row on the periodic cleanup's behalf
    const del = await lock.query('DELETE FROM rate_counters WHERE key = $1', [failKey])
    assert.equal(del.rowCount, 1)
    await lock.query('COMMIT')
  } finally {
    await lock.query('ROLLBACK').catch(() => {})
    await lock.end()
    // even if an assertion fails, wait for the pending submit to finish so nothing leaks into the next test
    await Promise.allSettled([pending])
  }
  const res = await pending
  assert.equal(res && tag(res), '401 invalid_code', `wrong code ${res?.raw}`)
  const rows = await dbQuery<{ count: number; window_start_ms: string }>(
    'SELECT count, window_start_ms FROM rate_counters WHERE key = $1',
    [failKey],
  )
  assert.equal(rows.length, 1, 'the wrong-code counter row should be recreated')
  assert.equal(Number(rows[0]?.count), 1, 'this failure is recorded, counting from 1')
  assert.equal(Number(rows[0]?.window_start_ms), clock.now(), 'the new window starts at this failure')
  const [chNow] = await dbQuery<{ attempts: number }>('SELECT attempts FROM email_challenges WHERE id = $1', [
    challengeId,
  ])
  assert.equal(Number(chNow?.attempts), 1, 'the challenge records one wrong attempt')
})

// ---------- When the broker identity is created: only when claimed into an account; create/delete failures must not leave the database and broker out of sync ----------
// Make certain broker commands for this device fail: this patches the DynsecAdmin prototype, which both the service and the test instances use, so only this device's commands are picked.
// With after=true the command runs normally first and then errors (the broker did it but the reply was lost, like a 5-second timeout).
function breakBroker(deviceId: string, commands: string[], after = false): () => void {
  const proto = DynsecAdmin.prototype as unknown as { exec: (c: Record<string, unknown>[]) => Promise<unknown[]> }
  const orig = proto.exec
  proto.exec = async function (this: unknown, cmds: Record<string, unknown>[]) {
    const hit = cmds.some(
      (c) =>
        commands.includes(String(c.command)) &&
        (c.username === deviceId || String(c.rolename ?? '').endsWith(deviceId)),
    )
    if (!hit) return orig.call(this, cmds)
    if (after) await orig.call(this, cmds)
    throw new Error('broker did not respond')
  }
  return () => {
    proto.exec = orig
  }
}
const claimOffer = (access: string, phoneId: string, offerId: string) =>
  call(app, 'POST', `/v1/pc-offers/${offerId}/claim`, { token: access, body: { phone_device_id: phoneId } })
async function canUseRelay(dev: { id: string; keys: ReturnType<typeof makeDeviceKeys> }): Promise<boolean> {
  const cred = await deviceCredentials(app, dev)
  const c = await brokerConnect(cred.mqtt_username, cred.mqtt_password)
  await c.endAsync()
  return true
}

test('BE-47 unbound PCs do not occupy the broker: after offering and re-offering there is no identity; it is created after the claim, relay credentials are issued and the connection works', async () => {
  clock.advance(DAY)
  const pc = await newPcOffer(app, 'not-yet-scanned')
  assert.equal(await brokerHasClient(pc.id), false, 'none after offering')
  const again = await offerFor(app, pc)
  assert.equal(again.status, 201)
  assert.equal(await brokerHasClient(pc.id), false, 'none after re-offering either')
  const { access } = await emailSignup(app, 'be47-broker-claim@example.com')
  const phone = await registerPhone(app, access)
  const r = await claimOffer(access, phone.id, again.body.offer_id)
  assert.equal(r.status, 200, `claim ${r.raw}`)
  assert.equal(await brokerHasClient(pc.id), true, 'exists after the claim')
  assert.ok(await canUseRelay(pc), 'the PC gets credentials and can connect to the relay')
})

test('BE-47 claim when the broker already has this PC\'s identity (created at an earlier offer, or left by a failed earlier claim): claims as usual, credentials are issued and the connection works', async () => {
  clock.advance(DAY)
  const pc = await newPcOffer(app, 'already-has-identity')
  await broker.createDevice(pc.id, 'old-password-not-used')
  const { access } = await emailSignup(app, 'be47-broker-existing@example.com')
  const phone = await registerPhone(app, access)
  const r = await claimOffer(access, phone.id, pc.offer.offer_id)
  assert.equal(r.status, 200, `claim ${r.raw}`)
  assert.ok(await canUseRelay(pc))
})

test('BE-47 broker error while creating the identity at claim: returns 500, the offer stays open and the PC stays unbound; once the broker works, scanning the same offer claims as usual', async () => {
  clock.advance(DAY)
  const pc = await newPcOffer(app, 'create-identity-fails')
  const { access } = await emailSignup(app, 'be47-broker-fail@example.com')
  const phone = await registerPhone(app, access)
  const restore = breakBroker(pc.id, ['createRole', 'createClient', 'addRoleACL'])
  let r: Res
  try {
    r = await claimOffer(access, phone.id, pc.offer.offer_id)
  } finally {
    restore()
  }
  assert.equal(tag(r), '500 internal', `claim ${r.raw}`)
  const [o] = await dbQuery<{ status: string }>('SELECT status FROM pc_offers WHERE id = $1', [pc.offer.offer_id])
  assert.equal(o?.status, 'open', 'the offer is not consumed')
  assert.equal(
    await countRows("devices WHERE id = $1 AND status = 'unbound' AND account_id IS NULL", [pc.id]),
    1,
    'the PC is still unbound',
  )
  const again = await claimOffer(access, phone.id, pc.offer.offer_id)
  assert.equal(again.status, 200, `scan again ${again.raw}`)
  assert.ok(await canUseRelay(pc))
})

test('BE-47 reply timeout while cleanup deletes the broker identity (it was actually deleted): this round finishes as usual and the PC record stays for the next round; if claimed meanwhile, credentials are issued and the connection works', async () => {
  clock.advance(DAY)
  const pc = await newPcOffer(app, 'times-out')
  await broker.createDevice(pc.id, 'old-password-not-used') // identity created at an earlier offer
  clock.advance(7 * DAY + 1000)
  const restore = breakBroker(pc.id, ['deleteClient'], true)
  try {
    await sweep()
  } finally {
    restore()
  }
  assert.equal(await brokerHasClient(pc.id), false, 'it was actually deleted on the broker')
  assert.equal(await countRows('devices WHERE id = $1', [pc.id]), 1, 'not deleted in the database, deleted next round')
  const fresh = await offerFor(app, pc)
  assert.equal(fresh.status, 201)
  const { access } = await emailSignup(app, 'be47-broker-timeout@example.com')
  const phone = await registerPhone(app, access)
  const r = await claimOffer(access, phone.id, fresh.body.offer_id)
  assert.equal(r.status, 200, `claim ${r.raw}`)
  assert.ok(await canUseRelay(pc), 'the identity was recreated at claim time')
})

test('BE-47 broker error deleting one PC during cleanup: everything else is still deleted (other PCs, challenges, offers, rate counters), the failing PC is kept and deleted next round', async () => {
  clock.advance(DAY)
  const bad = await newPcOffer(app, 'cannot-delete')
  const ok = await newPcOffer(app, 'can-delete')
  const ch = await challenge(bad.id, '192.0.2.63') // attached to the PC that stays: its deletion shows the challenge cleanup still ran
  assert.equal(ch.status, 200)
  await dbQuery('INSERT INTO rate_counters (key, window_start_ms, count) VALUES ($1, $2, 1)', [
    'ip-offer:192.0.2.64',
    clock.now(),
  ])
  clock.advance(7 * DAY + 1000)
  const restore = breakBroker(bad.id, ['deleteClient'])
  let r: Record<string, number>
  try {
    r = await sweep()
  } finally {
    restore()
  }
  assert.equal(await countRows('devices WHERE id = $1', [bad.id]), 1, 'the failing PC is kept')
  assert.equal(await countRows('devices WHERE id = $1', [ok.id]), 0, 'other PCs are still deleted')
  assert.equal(await countRows('device_challenges WHERE nonce = $1', [ch.body.nonce]), 0, 'challenges are still deleted')
  assert.equal(
    await countRows('pc_offers WHERE pc_device_id = $1', [bad.id]),
    0,
    'offers of the failing PC expired for 24 hours are still deleted (offers are cleaned after PCs)',
  )
  assert.equal(await countRows('rate_counters WHERE key = $1', ['ip-offer:192.0.2.64']), 0, 'rate counters are still deleted')
  assert.equal(r.unbound_pcs_failed, 1, 'one failed deletion is recorded')
  await sweep()
  assert.equal(await countRows('devices WHERE id = $1', [bad.id]), 0, 'deleted next round')
})

// Two accounts scan two offers of the same PC at once (a second open offer is inserted directly): both pass the earlier checks and both lock the PC row (shared lock),
// and stall at changing the PC's owner (the test first locks the PC row with FOR NO KEY UPDATE, which does not block shared locks but blocks updates). After release only one may claim it.
test('BE-47 two accounts scan two offers of the same PC at once: exactly one 200 and one 409 conflict; the PC owner and pairing record belong to the 200 account', async () => {
  clock.advance(DAY)
  const pc = await newPcOffer(app, 'scanned-by-two')
  const second = uid('o')
  await dbQuery(
    "INSERT INTO pc_offers (id, pc_device_id, status, expires_at_ms, created_at_ms) VALUES ($1, $2, 'open', $3, $4)",
    [second, pc.id, clock.now() + 5 * MIN, clock.now()],
  )
  const a = await emailSignup(app, 'be47-race-a@example.com')
  const b = await emailSignup(app, 'be47-race-b@example.com')
  const phoneA = await registerPhone(app, a.access)
  const phoneB = await registerPhone(app, b.access)
  const lock = new pg.Client({ connectionString: testEnv().DATABASE_URL })
  await lock.connect()
  let pending: Promise<Res[]> | undefined
  try {
    await lock.query('BEGIN')
    await lock.query('SELECT id FROM devices WHERE id = $1 FOR NO KEY UPDATE', [pc.id])
    pending = Promise.all([claimOffer(a.access, phoneA.id, pc.offer.offer_id), claimOffer(b.access, phoneB.id, second)])
    let both = false
    for (let i = 0; i < 300 && !both; i++) {
      await lock.query('SELECT pg_stat_clear_snapshot()')
      const r = await lock.query(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'UPDATE devices SET account_id%'",
      )
      both = Number(r.rows[0]?.n) >= 2
      if (!both) await sleep(10)
    }
    assert.ok(both, 'the two claims did not both stall at changing the PC owner')
    await lock.query('COMMIT')
  } finally {
    await lock.query('ROLLBACK').catch(() => {})
    await lock.end()
    await Promise.allSettled([pending])
  }
  const [ra, rb] = (await pending) ?? []
  const tags = [ra, rb].map((r) => (r ? tag(r) : 'none')).sort()
  assert.deepEqual(tags, ['200', '409 conflict'], `both ${ra?.raw} / ${rb?.raw}`)
  const winner = ra?.status === 200 ? { acc: a.accountId, phone: phoneA.id } : { acc: b.accountId, phone: phoneB.id }
  const [dev] = await dbQuery<{ account_id: string; status: string }>(
    'SELECT account_id, status FROM devices WHERE id = $1',
    [pc.id],
  )
  assert.equal(dev?.account_id, winner.acc, 'the PC belongs to the 200 account')
  assert.equal(dev?.status, 'active')
  const pairs = await dbQuery<{ account_id: string; phone_device_id: string }>(
    "SELECT account_id, phone_device_id FROM pairings WHERE pc_device_id = $1 AND status = 'active'",
    [pc.id],
  )
  assert.deepEqual(pairs, [{ account_id: winner.acc, phone_device_id: winner.phone }], 'paired only with the 200 account\'s phone')
  const offers = await dbQuery<{ status: string }>('SELECT status FROM pc_offers WHERE id = ANY($1) ORDER BY status', [
    [pc.offer.offer_id, second],
  ])
  assert.deepEqual(
    offers.map((o) => o.status),
    ['claimed', 'open'],
    'only one offer is consumed, the 409 offer is untouched',
  )
})

test('BE-47 periodic cleanup: runs by itself once an interval is configured; SWEEP_INTERVAL_SEC defaults to 300 and a bad value fails startup', async () => {
  const c2 = new Clock()
  const auto = await makeApp(c2, { sweepIntervalMs: 200 } as never)
  try {
    const pc = await newPcOffer(auto)
    const ch = await call(auto, 'POST', `/v1/devices/${pc.id}/challenge`)
    assert.equal(ch.status, 200)
    c2.advance(10 * MIN)
    let gone = false
    for (let i = 0; i < 40 && !gone; i++) {
      await sleep(100)
      gone = (await countRows('device_challenges WHERE nonce = $1', [ch.body.nonce])) === 0
    }
    assert.ok(gone, 'the expired challenge was cleaned up on its own')
  } finally {
    await auto.close()
  }
  const env = { ...testEnv(), RELAY_PUBLIC_URL: 'wss://relay.couchship.test/mqtt' }
  assert.equal((configFromEnv(env) as { sweepIntervalMs?: number }).sweepIntervalMs, 300 * 1000, 'default 300 seconds')
  assert.equal(
    (configFromEnv({ ...env, SWEEP_INTERVAL_SEC: '60' }) as { sweepIntervalMs?: number }).sweepIntervalMs,
    60 * 1000,
  )
  // the valid ends: 10 and 86400 seconds
  for (const [sec, ms] of [
    ['10', 10 * 1000],
    ['86400', 86400 * 1000],
  ] as const) {
    assert.equal(
      (configFromEnv({ ...env, SWEEP_INTERVAL_SEC: sec }) as { sweepIntervalMs?: number }).sweepIntervalMs,
      ms,
      `${sec} is valid`,
    )
  }
  for (const bad of ['0', '5', '9', 'abc', '1.5', '86401', '-1']) {
    assert.throws(() => configFromEnv({ ...env, SWEEP_INTERVAL_SEC: bad }), /SWEEP_INTERVAL_SEC/, `value ${bad}`)
  }
})
