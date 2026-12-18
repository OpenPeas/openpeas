// BE-33: a server registers itself the first time it contacts the relay and is usable right away; a just-registered (unapproved) server gets only a small daily quota,
// after approval each server may push at most 10,000 per day; over the limit it is rate-limited and that server's admin is notified. Basis: README 4.2 and section 5.
// Points tested:
//   1. With the default config a registered server is active, can register tokens and push right away; an unapproved server gets 200 per day [TBD], the 201st gets 429 server_daily;
//      the response carries today's limit, whether approved, and whom to ask (only when APPROVAL_CONTACT is set); after approval 10,000 and no more application address.
//   2. New registrations: 3 servers per day per IP (IPv6 by /64), 10 per day per network (IPv4 /24, IPv6 /48), 100 per hour all callers together [TBD];
//      concurrency cannot exceed them; they recover after the window. Counts live only in the expiring rate-limit counters; the servers table holds no address.
//   3. There is no "waiting for approval" state any more: the database rejects pending; an unapproved server works again after being blocked and restored; no amount of waiting makes the periodic cleanup delete it.
//   4. An unapproved server stores at most N tokens (3 here): when full 422 server_tokens; after approval the larger per-server cap applies.
//   5. Config: defaults, environment variable names, the format of the application address.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { block, unblock } from '../src/admin.ts'
import type { RelayApp } from '../src/app.ts'
import { configFromEnv, LIMITS_DEFAULT, type RelayConfig } from '../src/config.ts'
import { makePool } from '../src/db.ts'
import {
  approveServer,
  Clock,
  dbQuery,
  iosToken,
  makeRelay,
  makeServerKey,
  register,
  resetDb,
  rid,
  type ServerKey,
  signed,
  testDbUrl,
} from './helpers.ts'

const HOUR = 3600 * 1000
const DAY = 24 * HOUR
const CONTACT = 'relay-approval@example.com'

before(async () => {
  await resetDb()
})
after(async () => {})

async function withApp(over: Partial<RelayConfig>, fn: (app: RelayApp, clock: Clock) => Promise<void>) {
  await resetDb()
  const clock = new Clock(Date.UTC(2026, 10, 12, 9, 0, 0))
  const app = await makeRelay(clock, { logSink: () => {}, ...over })
  try {
    await fn(app, clock)
  } finally {
    await app.close()
  }
}
const ipOf = (i: number) => `10.${(i >> 8) & 255}.${i & 255}.1`
let n = 0
/** A different /24 every time, so as not to hit the registration counts */
const freshIp = () => ipOf(++n)
async function server(app: RelayApp): Promise<ServerKey> {
  const k = makeServerKey()
  const r = await register(app, k, { ip: freshIp() })
  assert.equal(r.status, 201, r.raw)
  return k
}
const putDevice = (app: RelayApp, k: ServerKey, id: string = rid()) =>
  signed(app, k, 'PUT', `/v1/devices/${id}`, { platform: 'ios', env: 'sandbox', token: iosToken() })

// ---------------------------------------------------------------- 1. Usable right after registration, small quota

test('BE-33 default config: a server is active on first registration and can register tokens and push right away; unapproved gets 200 per day, the 201st gets 429 with whom to ask; 10,000 per day after approval', async () => {
  await withApp({ approvalContact: CONTACT }, async (app, clock) => {
    const k = makeServerKey()
    const r = await register(app, k, { ip: freshIp() })
    assert.equal(r.status, 201)
    assert.deepEqual(r.body, {
      server_id: k.id,
      status: 'active',
      approved: false,
      daily_limit: 200,
      apply_to: CONTACT,
    })
    const id = rid()
    assert.equal((await putDevice(app, k, id)).status, 204, 'can register a token right after registration')
    const first = await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result' })
    assert.equal(first.status, 200)
    assert.deepEqual(
      { ...first.body, result: undefined },
      { result: undefined, remaining_today: 199, daily_limit: 200, approved: false, apply_to: CONTACT },
    )
    for (let i = 0; i < 199; i++) {
      clock.advance(1000) // An unapproved server may make at most 10 requests per second (section 3); not tested here
      const x = await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result' })
      assert.equal(x.status, 200, `request ${i + 2}`)
    }
    const over = await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result' })
    assert.equal(over.status, 429)
    assert.equal(over.body.limit, 'server_daily')
    assert.equal(over.body.daily_limit, 200)
    assert.equal(over.body.approved, false)
    assert.equal(over.body.apply_to, CONTACT)
    assert.ok(Number(over.headers['retry-after']) > 0)
    // Live Activity counts against the same quota
    assert.equal(
      (await signed(app, k, 'PUT', `/v1/devices/${id}/live-activity/start`, { env: 'sandbox', token: iosToken() }))
        .status,
      204,
    )
    await approveServer(k.id)
    const ok = await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result' })
    assert.equal(ok.status, 200)
    assert.equal(ok.body.remaining_today, 10000 - 201)
    assert.equal(ok.body.daily_limit, 10000)
    assert.equal(ok.body.approved, true)
    assert.equal(ok.body.apply_to, undefined, 'an approved server no longer gets the application address')
    const again = await register(app, k)
    assert.deepEqual(again.body, { server_id: k.id, status: 'active', approved: true, daily_limit: 10000 })
  })
})

test('BE-33 without an application address (APPROVAL_CONTACT) the response carries no apply_to', async () => {
  await withApp({}, async (app) => {
    const k = makeServerKey()
    const r = await register(app, k, { ip: freshIp() })
    assert.deepEqual(r.body, { server_id: k.id, status: 'active', approved: false, daily_limit: 200 })
  })
})

// ---------------------------------------------------------------- 2. New registration counts

test('BE-33 at most 3 new servers per day per IP (6 concurrent let only 3 through, 429 register_ip); an IPv6 /64 counts as one; still blocked after 23 hours, recovers after 24', async () => {
  await withApp({}, async (app, clock) => {
    const rs = await Promise.all(Array.from({ length: 6 }, () => register(app, makeServerKey(), { ip: '192.0.2.7' })))
    assert.equal(rs.filter((r) => r.status === 201).length, 3)
    const no = rs.filter((r) => r.status === 429)
    assert.equal(no.length, 3)
    assert.ok(no.every((r) => r.body.limit === 'register_ip' && Number(r.headers['retry-after']) > 23 * 3600))
    const v6 = await Promise.all(
      Array.from({ length: 5 }, (_, i) => register(app, makeServerKey(), { ip: `2001:db8:5:6::${i + 1}` })),
    )
    assert.equal(v6.filter((r) => r.status === 201).length, 3)
    clock.advance(23 * HOUR)
    assert.equal((await register(app, makeServerKey(), { ip: '192.0.2.7' })).status, 429)
    clock.advance(HOUR + 1000)
    assert.equal((await register(app, makeServerKey(), { ip: '192.0.2.7' })).status, 201)
  })
})

test('BE-33 at most 10 new servers per day per network: 15 different addresses under an IPv4 /24 let only 10 through concurrently, and 15 /64s under an IPv6 /48 let only 10 through (429 register_net)', async () => {
  await withApp({}, async (app) => {
    const v4 = await Promise.all(
      Array.from({ length: 15 }, (_, i) => register(app, makeServerKey(), { ip: `203.0.113.${i + 1}` })),
    )
    assert.equal(v4.filter((r) => r.status === 201).length, 10)
    assert.ok(v4.filter((r) => r.status !== 201).every((r) => r.status === 429 && r.body.limit === 'register_net'))
    const v6 = await Promise.all(
      Array.from({ length: 15 }, (_, i) => register(app, makeServerKey(), { ip: `2001:db8:9:${i + 1}::1` })),
    )
    assert.equal(v6.filter((r) => r.status === 201).length, 10)
    assert.equal((await register(app, makeServerKey(), { ip: '203.0.114.1' })).status, 201, 'other networks are unaffected')
  })
})

test('BE-33 at most 100 new servers per hour, all callers together (105 from different networks let only 100 through, 429 register_global); re-registering a registered one is unaffected; recovers after an hour', async () => {
  await withApp({}, async (app, clock) => {
    const first = makeServerKey()
    assert.equal((await register(app, first, { ip: freshIp() })).status, 201)
    const rs: Awaited<ReturnType<typeof register>>[] = []
    for (let i = 0; i < 104; i++) rs.push(await register(app, makeServerKey(), { ip: freshIp() }))
    assert.equal(rs.filter((r) => r.status === 201).length, 99)
    assert.ok(rs.filter((r) => r.status !== 201).every((r) => r.status === 429 && r.body.limit === 'register_global'))
    assert.equal((await register(app, first)).status, 200)
    clock.advance(HOUR + 1000)
    assert.equal((await register(app, makeServerKey(), { ip: freshIp() })).status, 201)
  })
})

test('BE-33 registration counts live only in the expiring rate-limit counters: the servers table has no address column, and the periodic cleanup deletes these counts after a day plus an hour', async () => {
  await withApp({}, async (app, clock) => {
    await register(app, makeServerKey(), { ip: '192.0.2.99' })
    const cols = await dbQuery<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'servers' ORDER BY column_name",
    )
    assert.deepEqual(
      cols.map((c) => c.column_name),
      ['approved', 'created_at_ms', 'daily_limit', 'id', 'public_key', 'status', 'tokens'],
    )
    const keys = async () =>
      (await dbQuery<{ key: string }>("SELECT key FROM rate_counters WHERE key LIKE '%register%'")).map((r) => r.key)
    assert.ok((await keys()).some((k) => k.includes('192.0.2.99')))
    clock.advance(DAY)
    await app.sweep()
    assert.ok(
      (await keys()).some((k) => k.includes('192.0.2.99')),
      'still needed for counting within the day',
    )
    clock.advance(HOUR + 1000)
    await app.sweep()
    assert.deepEqual(await keys(), [])
  })
})

// ---------------------------------------------------------------- 3. No more "waiting for approval"

test('BE-33 there is no waiting-for-approval state: the database rejects pending; an unapproved server works again after being blocked and restored; even after 30 days the periodic cleanup does not delete it', async () => {
  await withApp({}, async (app, clock) => {
    const k = await server(app)
    await assert.rejects(dbQuery("UPDATE servers SET status = 'pending' WHERE id = $1", [k.id]))
    const db = makePool(testDbUrl())
    try {
      await block(db, k.id)
      assert.equal((await putDevice(app, k)).status, 403)
      await unblock(db, k.id)
    } finally {
      await db.end()
    }
    assert.equal((await putDevice(app, k)).status, 204)
    clock.advance(30 * DAY)
    await app.sweep()
    assert.equal((await dbQuery('SELECT status FROM servers WHERE id = $1', [k.id]))[0].status, 'active')
  })
})

// ---------------------------------------------------------------- 4. Token count of unapproved servers

test('BE-33 an unapproved server stores at most N tokens (3 here, regular and Live Activity together): when full 422 server_tokens; after approval it can store more', async () => {
  await withApp({ limits: { unapprovedTokenCap: 3 } }, async (app) => {
    const k = await server(app)
    const id = rid()
    assert.equal((await putDevice(app, k, id)).status, 204)
    assert.equal(
      (await signed(app, k, 'PUT', `/v1/devices/${id}/live-activity/start`, { env: 'sandbox', token: iosToken() }))
        .status,
      204,
    )
    assert.equal((await putDevice(app, k)).status, 204)
    const full = await putDevice(app, k)
    assert.equal(full.status, 422)
    assert.equal(full.body.limit, 'server_tokens')
    assert.equal((await putDevice(app, k, id)).status, 204, 'overwriting an existing one takes no quota')
    await approveServer(k.id)
    assert.equal((await putDevice(app, k)).status, 204)
  })
})

// ---------------------------------------------------------------- 5. Config

test('BE-33 config: defaults (unapproved: 200 per day, 1000 tokens; 3 servers per day per IP, 10 per day per network, 100 per hour globally); environment variables can change them; the application address must be an email or https://', () => {
  assert.equal(LIMITS_DEFAULT.unapprovedDailyLimit, 200)
  assert.equal(LIMITS_DEFAULT.unapprovedTokenCap, 1000)
  assert.equal(LIMITS_DEFAULT.registerPerIpDay, 3)
  assert.equal(LIMITS_DEFAULT.registerPerNetDay, 10)
  assert.equal(LIMITS_DEFAULT.registerGlobalHour, 100)
  const env = { APP_ENV: 'test', DATABASE_URL: 'postgres://x@127.0.0.1/x' }
  const c = configFromEnv({
    ...env,
    UNAPPROVED_DAILY_LIMIT: '50',
    UNAPPROVED_TOKEN_CAP: '20',
    REGISTER_PER_IP_DAY: '2',
    REGISTER_PER_NET_DAY: '5',
    REGISTER_GLOBAL_HOUR: '7',
    APPROVAL_CONTACT: CONTACT,
  })
  assert.equal(c.limits?.unapprovedDailyLimit, 50)
  assert.equal(c.limits?.unapprovedTokenCap, 20)
  assert.equal(c.limits?.registerPerIpDay, 2)
  assert.equal(c.limits?.registerPerNetDay, 5)
  assert.equal(c.limits?.registerGlobalHour, 7)
  assert.equal(c.approvalContact, CONTACT)
  assert.equal(
    configFromEnv({ ...env, APPROVAL_CONTACT: 'https://example.com/apply' }).approvalContact,
    'https://example.com/apply',
  )
  for (const bad of ['http://example.com/apply', 'not a contact', 'a@b', `${'x'.repeat(200)}@example.com`])
    assert.throws(() => configFromEnv({ ...env, APPROVAL_CONTACT: bad }), /APPROVAL_CONTACT/, bad)
  assert.equal('registrationMode' in c, false, 'the registration mode item no longer exists')
})
