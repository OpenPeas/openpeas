// BE-33 overall caps (README 4.2, 4.3 and section 5).
// A new server is usable right after registering, and an unapproved server gets a small quota;
// the global quota covers only unapproved servers, and approved ones (including the official one) are not affected by it. Defaults and "usable right after registration" itself are in be-33-open-registration.test.ts.
// Points tested:
//   2. Registration counted per IP and network (concurrent); re-registering a registered server is not counted; a blocked request writes no nonce; global hourly quota of new registrations.
//   3. An unapproved server's daily limit is low and never rises automatically; 10,000 after approval.
//   4. Token registrations per server per minute (higher for approved ones); total requests per second per server (no nonce written).
//   5. Global token quota: several unapproved servers registering at once cannot exceed it; approved ones take none; blocking and deleting a server return the quota; alerts at 80% and 100%.
//   6. Global pushes per day: covers only unapproved servers, approved ones still send; alerts at 80% and 100%.
//   7. Tokens not updated for too long are deleted periodically; the quota is returned on deletion.
//   8. APNs connection reuse; rebuild after a dropped connection; drop and rebuild a stuck connection (consecutive timeouts).
//   9. End of file: the logs of the whole file contain no tokens, random device ids, signatures or request bodies.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { after, before, test } from 'node:test'
import { block, deleteServer, setLimit } from '../src/admin.ts'
import type { RelayApp } from '../src/app.ts'
import type { Limits } from '../src/config.ts'
import { makePool } from '../src/db.ts'
import {
  apnsKeyPem,
  approveServer,
  Clock,
  dbQuery,
  FakeApns,
  iosToken,
  makeRelay,
  makeServerKey,
  register,
  resetDb,
  rid,
  type ServerKey,
  secrets,
  signed,
  testDbUrl,
} from './helpers.ts'

const DAY = 24 * 3600 * 1000
const logs: string[] = []
const webhook: any[] = []
const hookServer = createServer((req, res) => {
  let b = ''
  req.on('data', (c) => {
    b += c
  })
  req.on('end', () => {
    webhook.push(JSON.parse(b))
    res.writeHead(204).end()
  })
})
let hookUrl = ''
const apns = new FakeApns()

before(async () => {
  await resetDb()
  await apns.start()
  await new Promise<void>((ok) => hookServer.listen(0, '127.0.0.1', () => ok()))
  hookUrl = `http://127.0.0.1:${(hookServer.address() as { port: number }).port}/hook`
})
after(async () => {
  await apns.stop()
  await new Promise<void>((ok) => hookServer.close(() => ok()))
})

// Generous defaults; each test tightens only the item it tests
const LOOSE: Partial<Limits> = {
  registerPerIpDay: 100_000,
  registerPerNetDay: 100_000,
  registerGlobalHour: 100_000,
  tokenPutPerMin: 100_000,
  tokenPutPerMinApproved: 100_000,
  serverReqPerSec: 100_000,
  unapprovedReqPerSec: 100_000,
  unapprovedIpReqPerSec: 100_000,
  sourceReqPerSec: 100_000,
  registerReqPerSec: 100_000,
}
type Opts = { limits?: Partial<Limits>; apns?: FakeApns; timeoutMs?: number }
async function withApp(o: Opts, fn: (app: RelayApp, clock: Clock) => Promise<void>) {
  await dbQuery('DELETE FROM rate_counters')
  const clock = new Clock(Date.UTC(2026, 10, 11, 9, 0, 0))
  const app = await makeRelay(clock, {
    apns: { keyPem: apnsKeyPem(), keyId: 'KEYID12345', teamId: 'TEAM123456', topic: 'app.couchship.test' },
    apnsHost: (o.apns ?? apns).url,
    apnsTimeoutMs: o.timeoutMs,
    alertWebhookUrl: hookUrl,
    limits: { ...LOOSE, ...(o.limits ?? {}) },
    logSink: (l) => logs.push(l),
  })
  try {
    await fn(app, clock)
  } finally {
    await app.close()
  }
}
/** Register a server; when approve is true, the relay admin then approves it */
async function server(app: RelayApp, approve: boolean, ip?: string): Promise<ServerKey> {
  const k = makeServerKey()
  const r = await register(app, k, ip ? { ip } : {})
  assert.equal(r.status, 201, r.raw)
  if (approve) await approveServer(k.id)
  return k
}
const putDevice = (app: RelayApp, k: ServerKey, id: string = rid()) =>
  signed(app, k, 'PUT', `/v1/devices/${id}`, { platform: 'ios', env: 'sandbox', token: iosToken() })
async function device(app: RelayApp, k: ServerKey): Promise<string> {
  const id = rid()
  const r = await putDevice(app, k, id)
  assert.equal(r.status, 204, r.raw)
  return id
}
const tokensTotal = async () =>
  (await dbQuery("SELECT value::int AS v FROM totals WHERE name = 'tokens'"))[0].v as number
const settle = () => new Promise((r) => setTimeout(r, 150))
const withDb = async <T>(fn: (db: ReturnType<typeof makePool>) => Promise<T>) => {
  const db = makePool(testDbUrl())
  try {
    return await fn(db)
  } finally {
    await db.end()
  }
}

// ---------------------------------------------------------------- 2. Registration counts

test('BE-33 registration merges by network: 60 concurrent registrations switching /64 under one IPv6 /48 let only 30 through; IPv4 /24 likewise; other networks are unaffected', async () => {
  await withApp({ limits: { registerPerIpDay: 10, registerPerNetDay: 30 } }, async (app) => {
    const v6 = await Promise.all(
      Array.from({ length: 60 }, (_, i) => register(app, makeServerKey(), { ip: `2001:db8:77:${i.toString(16)}::1` })),
    )
    assert.equal(v6.filter((r) => r.status === 201).length, 30)
    const no = v6.filter((r) => r.status === 429)
    assert.equal(no.length, 30)
    assert.ok(no.every((r) => r.body.limit === 'register_net' && Number(r.headers['retry-after']) > 0))
    const v4 = await Promise.all(
      Array.from({ length: 40 }, (_, i) => register(app, makeServerKey(), { ip: `203.0.113.${i + 1}` })),
    )
    assert.equal(v4.filter((r) => r.status === 201).length, 30)
    assert.equal((await register(app, makeServerKey(), { ip: '2001:db8:78::1' })).status, 201)
    assert.equal((await register(app, makeServerKey(), { ip: '203.0.114.1' })).status, 201)
  })
})

test('BE-33 re-registering a registered server is not counted against the IP and network (an old server can re-register after the relay database is rebuilt, see the interop test); a blocked request writes no nonce table', async () => {
  await withApp({ limits: { registerPerIpDay: 1, registerPerNetDay: 1 } }, async (app) => {
    const k = makeServerKey()
    assert.equal((await register(app, k, { ip: '198.18.0.1' })).status, 201)
    for (let i = 0; i < 5; i++) assert.equal((await register(app, k, { ip: '198.18.0.1' })).status, 200)
    const before = (await dbQuery('SELECT count(*)::int AS n FROM nonces'))[0].n
    for (let i = 0; i < 5; i++) assert.equal((await register(app, makeServerKey(), { ip: '198.18.0.1' })).status, 429)
    assert.equal((await dbQuery('SELECT count(*)::int AS n FROM nonces'))[0].n, before)
  })
})

test('BE-33 new server registrations per hour, all callers together, have a limit (5 here): 12 concurrent from different networks let only 4 through; re-registering a registered one is unaffected; recovers after an hour', async () => {
  await withApp({ limits: { registerGlobalHour: 5 } }, async (app, clock) => {
    const first = makeServerKey()
    const r0 = await register(app, first, { ip: '192.0.2.1' })
    assert.equal(r0.status, 201)
    assert.equal(r0.body.status, 'active', 'usable right after registration')
    const rs = await Promise.all(
      Array.from({ length: 12 }, (_, i) => register(app, makeServerKey(), { ip: `10.${i + 1}.0.1` })),
    )
    assert.equal(rs.filter((r) => r.status === 201).length, 4)
    assert.ok(rs.filter((r) => r.status !== 201).every((r) => r.status === 429 && r.body.limit === 'register_global'))
    assert.equal((await register(app, first, { ip: '192.0.2.1' })).status, 200)
    clock.advance(3601_000)
    assert.equal((await register(app, makeServerKey(), { ip: '10.99.0.1' })).status, 201)
  })
})

// ---------------------------------------------------------------- 3. Daily limit of unapproved servers

test('BE-33 an unapproved server has the overall-cap daily limit (3 here) that never rises however many days pass; 10,000 after approval', async () => {
  await withApp({ limits: { unapprovedDailyLimit: 3 } }, async (app, clock) => {
    const k = makeServerKey()
    const r = await register(app, k)
    assert.deepEqual(r.body, { server_id: k.id, status: 'active', approved: false, daily_limit: 3 })
    const id = await device(app, k)
    for (let i = 0; i < 3; i++)
      assert.equal((await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result' })).status, 200)
    const no = await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result' })
    assert.equal(no.status, 429)
    assert.equal(no.body.limit, 'server_daily')
    assert.equal(no.body.daily_limit, 3)
    clock.advance(30 * DAY)
    assert.equal((await register(app, k)).body.daily_limit, 3, 'does not rise even after 30 days')
    await approveServer(k.id)
    const ok = await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result' })
    assert.equal(ok.status, 200)
    assert.equal(ok.body.remaining_today, 10000 - 1)
    assert.equal((await register(app, k)).body.daily_limit, 10000)
  })
})

test('BE-33 an individually adjusted limit set to default is restored: approved ones go back to 10000, unapproved ones back to the small quota (3 here)', async () => {
  await withApp({ limits: { unapprovedDailyLimit: 3 } }, async (app) => {
    const ka = await server(app, true)
    const ku = await server(app, false)
    await withDb(async (db) => {
      assert.equal(await setLimit(db, ka.id, 50_000), true)
      assert.equal(await setLimit(db, ku.id, 50), true)
    })
    assert.equal((await register(app, ka)).body.daily_limit, 50_000)
    assert.equal((await register(app, ku)).body.daily_limit, 50)
    await withDb(async (db) => {
      await setLimit(db, ka.id, null)
      await setLimit(db, ku.id, null)
    })
    assert.equal((await register(app, ka)).body.daily_limit, 10_000)
    assert.equal((await register(app, ku)).body.daily_limit, 3)
  })
})

// ---------------------------------------------------------------- 4. Frequency

test('BE-33 token registrations per server per minute: 10 for unapproved, 30 for approved (regular and Live Activity together), exact even when concurrent; recovers after a minute', async () => {
  await withApp({ limits: { tokenPutPerMin: 10, tokenPutPerMinApproved: 30 } }, async (app, clock) => {
    const burst = (k: ServerKey) =>
      Promise.all(
        Array.from({ length: 40 }, (_, i) =>
          i % 2
            ? putDevice(app, k)
            : signed(app, k, 'PUT', `/v1/devices/${rid()}/live-activity/update`, { env: 'sandbox', token: iosToken() }),
        ),
      )
    const k = await server(app, false)
    const rs = await burst(k)
    assert.equal(rs.filter((r) => r.status === 204).length, 10)
    const no = rs.filter((r) => r.status === 429)
    assert.equal(no.length, 30)
    assert.ok(no.every((r) => r.body.limit === 'token_put' && Number(r.headers['retry-after']) > 0))
    const ka = await server(app, true)
    assert.equal((await burst(ka)).filter((r) => r.status === 204).length, 30)
    clock.advance(61_000)
    await device(app, k)
  })
})

test('BE-33 at most N signed requests per second per server (5 here): 20 concurrent let only 5 through, the rest get 429 server_rate and no nonce table writes; other servers are unaffected', async () => {
  await withApp({ limits: { serverReqPerSec: 5 } }, async (app, clock) => {
    const k = await server(app, true)
    clock.advance(1000)
    const before = (await dbQuery('SELECT count(*)::int AS n FROM nonces'))[0].n
    const rs = await Promise.all(
      Array.from({ length: 20 }, () => signed(app, k, 'POST', '/v1/push', { device: rid(), kind: 'result' })),
    )
    assert.equal(rs.filter((r) => r.status === 404).length, 5)
    const no = rs.filter((r) => r.status === 429)
    assert.equal(no.length, 15)
    assert.ok(no.every((r) => r.body.limit === 'server_rate' && r.headers['retry-after'] === '1'))
    assert.equal((await dbQuery('SELECT count(*)::int AS n FROM nonces'))[0].n, before + 5)
    const k2 = await server(app, true)
    assert.equal((await signed(app, k2, 'POST', '/v1/push', { device: rid(), kind: 'result' })).status, 404)
    clock.advance(1000)
    assert.equal((await signed(app, k, 'POST', '/v1/push', { device: rid(), kind: 'result' })).status, 404)
  })
})

// ---------------------------------------------------------------- 5. Global token quota

test('BE-33 global token quota (10 here, covering only unapproved servers): 5 unapproved servers each registering 4 at once let only 10 through; approved ones take none; blocking and deleting a server return the quota; 80% and 100% each alert once', async () => {
  await resetDb()
  webhook.length = 0
  await withApp({ limits: { globalTokenCap: 10 } }, async (app) => {
    const ks = await Promise.all(Array.from({ length: 5 }, () => server(app, false)))
    const rs = await Promise.all(ks.flatMap((k) => Array.from({ length: 4 }, () => putDevice(app, k))))
    assert.equal(rs.filter((r) => r.status === 204).length, 10)
    assert.ok(rs.filter((r) => r.status !== 204).every((r) => r.status === 422 && r.body.limit === 'global_tokens'))
    assert.equal(await tokensTotal(), 10)
    const per = await dbQuery<{ tokens: number }>('SELECT tokens FROM servers')
    assert.equal(
      per.reduce((a, r) => a + r.tokens, 0),
      10,
      'the per-server counts also add up to 10',
    )
    // An approved server (e.g. the official one) can still register and takes no global quota
    const official = await server(app, true)
    for (let i = 0; i < 5; i++) await device(app, official)
    assert.equal(await tokensTotal(), 10)
    // Updating an existing one takes no quota
    const [full] = await dbQuery<{ server_id: string; rid: string }>(
      'SELECT server_id, rid FROM devices WHERE server_id = $1 LIMIT 1',
      [ks[0].id],
    )
    assert.equal((await putDevice(app, ks[0], full.rid)).status, 204)
    await settle()
    const alerts = webhook.filter((w) => w.event === 'global_tokens')
    assert.deepEqual(alerts.map((w) => w.level).sort(), [100, 80])
    // Block one: its tokens no longer count (pick the two servers with the most tokens to block and delete)
    const top = await dbQuery<{ id: string; tokens: number }>(
      'SELECT id, tokens FROM servers WHERE NOT approved ORDER BY tokens DESC LIMIT 2',
    )
    assert.ok(top[0].tokens > 0 && top[1].tokens > 0)
    const [b0, b1] = [ks.find((k) => k.id === top[0].id) as ServerKey, ks.find((k) => k.id === top[1].id) as ServerKey]
    const n0 = top[0].tokens
    await withDb((db) => block(db, b0.id))
    assert.equal(await tokensTotal(), 10 - n0)
    // Delete one: together with its tokens, the quota is returned
    const n1 = top[1].tokens
    await withDb((db) => deleteServer(db, b1.id))
    assert.equal(await tokensTotal(), 10 - n0 - n1)
    assert.deepEqual(await dbQuery('SELECT 1 FROM devices WHERE server_id = $1', [b1.id]), [])
    // A blocked server's token is deleted (e.g. APNs says revoked): do not subtract from the global count a second time
    await dbQuery('DELETE FROM devices WHERE server_id = $1', [b0.id])
    assert.equal(await tokensTotal(), 10 - n0 - n1)
    await device(app, await server(app, false))
    assert.equal(webhook.filter((w) => w.event === 'global_tokens').length, 2, 'not reported again on the same day')
  })
})

// ---------------------------------------------------------------- 6. Global pushes per day

test('BE-33 global pushes per day (20 here, 14 already sent today, covering only unapproved servers): 12 concurrent from unapproved servers let only 6 through; approved ones still send; 80% and 100% each alert once', async () => {
  await resetDb()
  webhook.length = 0
  await withApp({ limits: { globalDailyPush: 20 } }, async (app, clock) => {
    const day = new Date(clock.now()).toISOString().slice(0, 10)
    await dbQuery('INSERT INTO global_daily (day, count) VALUES ($1, 14)', [day])
    const ks = await Promise.all(Array.from({ length: 3 }, () => server(app, false)))
    const ids = await Promise.all(ks.map((k) => device(app, k)))
    apns.hits = []
    const rs = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        signed(app, ks[i % 3], 'POST', '/v1/push', { device: ids[i % 3], kind: 'result' }),
      ),
    )
    assert.equal(rs.filter((r) => r.status === 200).length, 6)
    assert.ok(rs.filter((r) => r.status === 429).every((r) => r.body.limit === 'global_daily'))
    assert.equal(apns.hits.length, 6)
    const sum = await dbQuery<{ n: number }>(
      'SELECT coalesce(sum(count), 0)::int AS n FROM daily_counts WHERE day = $1',
      [day],
    )
    assert.equal(sum[0].n, 6, 'requests blocked by the global limit do not take the server\'s own count')
    // The official (approved) server still sends and takes no global quota either
    const official = await server(app, true)
    const oid = await device(app, official)
    for (let i = 0; i < 3; i++)
      assert.equal((await signed(app, official, 'POST', '/v1/push', { device: oid, kind: 'login_notice' })).status, 200)
    assert.equal((await dbQuery('SELECT count FROM global_daily WHERE day = $1', [day]))[0].count, 20)
    await settle()
    assert.deepEqual(
      webhook
        .filter((w) => w.event === 'global_daily_push')
        .map((w) => w.level)
        .sort(),
      [100, 80],
    )
  })
})

// ---------------------------------------------------------------- 7. Token expiry

test('BE-33 a token not updated for N days (60 here) is deleted periodically and the counts are returned with it; after deletion push gets 404 (the account service re-registers)', async () => {
  await resetDb()
  await withApp({ limits: { tokenTtlDays: 60 } }, async (app, clock) => {
    const k = await server(app, false)
    const old = await device(app, k)
    await signed(app, k, 'PUT', `/v1/devices/${old}/live-activity/start`, { env: 'sandbox', token: iosToken() })
    clock.advance(59 * DAY)
    const fresh = await device(app, k)
    clock.advance(2 * DAY)
    await app.sweep()
    assert.deepEqual(
      (await dbQuery<{ rid: string }>('SELECT rid FROM devices')).map((r) => r.rid),
      [fresh],
    )
    assert.deepEqual(await dbQuery('SELECT 1 FROM la_tokens'), [])
    assert.equal(await tokensTotal(), 1)
    assert.equal((await dbQuery('SELECT tokens FROM servers WHERE id = $1', [k.id]))[0].tokens, 1)
    assert.equal((await signed(app, k, 'POST', '/v1/push', { device: old, kind: 'result' })).status, 404)
  })
})

// ---------------------------------------------------------------- 8. APNs connections

test('BE-33 the HTTP/2 connection to APNs is reused: 20 pushes (10 one after another, 10 concurrent) open only 1 connection; after the connection drops the next push rebuilds it automatically', async () => {
  const a2 = new FakeApns()
  await a2.start()
  try {
    await withApp({ apns: a2 }, async (app) => {
      const k = await server(app, true)
      const id = await device(app, k)
      for (let i = 0; i < 10; i++)
        assert.equal((await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result' })).body.result, 'sent')
      const rs = await Promise.all(
        Array.from({ length: 10 }, () => signed(app, k, 'POST', '/v1/push', { device: id, kind: 'reminder' })),
      )
      assert.ok(rs.every((r) => r.body.result === 'sent'))
      assert.equal(a2.hits.length, 20)
      assert.equal(a2.sessions, 1)
      a2.dropAll()
      await settle()
      assert.equal((await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result' })).body.result, 'sent')
      assert.equal(a2.sessions, 2)
    })
  } finally {
    await a2.stop()
  }
})

test('BE-33 a stuck APNs connection (no reply, no close): 2 consecutive timeouts drop the connection, and the next push opens a new one and gets out', async () => {
  const a3 = new FakeApns()
  await a3.start()
  try {
    await withApp({ apns: a3, timeoutMs: 200, limits: { apnsTimeoutsBeforeReconnect: 2 } }, async (app) => {
      const k = await server(app, true)
      const tok = iosToken()
      const r1 = await signed(app, k, 'PUT', `/v1/devices/${rid()}`, { platform: 'ios', env: 'sandbox', token: tok })
      assert.equal(r1.status, 204)
      const [{ rid: stuckRid }] = await dbQuery<{ rid: string }>('SELECT rid FROM devices WHERE token = $1', [tok])
      const ok = await device(app, k)
      assert.equal((await signed(app, k, 'POST', '/v1/push', { device: ok, kind: 'result' })).body.result, 'sent')
      a3.replies.set(tok, 'hang')
      assert.equal(
        (await signed(app, k, 'POST', '/v1/push', { device: stuckRid, kind: 'result' })).body.result,
        'failed',
      )
      assert.equal(a3.sessions, 1, 'one timeout does not drop the connection')
      assert.equal(
        (await signed(app, k, 'POST', '/v1/push', { device: stuckRid, kind: 'result' })).body.result,
        'failed',
      )
      assert.equal((await signed(app, k, 'POST', '/v1/push', { device: ok, kind: 'result' })).body.result, 'sent')
      assert.equal(a3.sessions, 2, 'after 2 consecutive timeouts a new connection is used')
    })
  } finally {
    a3.dropAll()
    await a3.stop()
  }
})

test('BE-33 end of file: the logs of the whole file contain no token, random device id, signature or request body', () => {
  const all = logs.join('\n')
  assert.ok(all.length > 0)
  for (const s of secrets) assert.ok(!all.includes(s), `found in the logs: ${s.slice(0, 24)}…`)
})
