// BE-33: the push relay stores only random device ids and push tokens; it accepts only registered servers;
// each server may push at most 10,000 per day, over the limit it is rate-limited and the admin notified. The interface is described in services/push-relay/README.md.
// APNs uses a local HTTP/2 test double (FakeApns); we only look at what the relay sent.
// Points tested:
//   1. Stores only those few things: the columns of every database table are fixed; after regular pushes and Live Activity pushes with plain text, no content or token can be found in the database or the logs.
//   2. Accepts only registered servers: unregistered gets 401; a wrong signature, a signature for another method / path / body, a time difference over 5 minutes, or a used nonce gets 401;
//      the same nonce concurrently lets only one through; a blocked server gets 403. Registration must prove possession of the private key and the id must match the public key; one IP may newly register only N servers per day (this file sets it to 10).
//   3. A server can push to and delete only the devices it registered itself; each server has a limit on registered devices.
//   4. 10,000 per day: default limit 10000; over it gives 429 with Retry-After, recovering on the next UTC day; concurrency lets exactly the limit through;
//      the first time it is exceeded that day alerts once (log + webhook) carrying only the server id, date and limit, and concurrency still alerts only once.
//   5. A push carries only the fixed text for its kind code; an unknown kind or an extra field gives 400; the relay deletes a token itself when it is revoked.
//   6. HTTPS only; production may not carry a test double and does not start without APNs.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { after, before, beforeEach, test } from 'node:test'
import { buildRelayApp, type RelayApp } from '../src/app.ts'
import { configFromEnv } from '../src/config.ts'
import {
  apnsKeyPem,
  approveServer,
  baseConfig,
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
  sha256,
  signed,
  testDbUrl,
} from './helpers.ts'

const clock = new Clock(Date.UTC(2026, 10, 11, 9, 0, 0))
const apns = new FakeApns()
const logs: string[] = []
const webhook: { body: any }[] = []
let webhookUrl = ''
const hookServer = createServer((req, res) => {
  let b = ''
  req.on('data', (c) => {
    b += c
  })
  req.on('end', () => {
    webhook.push({ body: JSON.parse(b) })
    res.writeHead(204).end()
  })
})
let app: RelayApp

before(async () => {
  await apns.start()
  await new Promise<void>((ok) => hookServer.listen(0, '127.0.0.1', () => ok()))
  webhookUrl = `http://127.0.0.1:${(hookServer.address() as { port: number }).port}/alert`
  await resetDb()
  app = await makeRelay(clock, {
    apns: { keyPem: apnsKeyPem(), keyId: 'KEYID12345', teamId: 'TEAM123456', topic: 'app.couchship.test' },
    apnsHost: apns.url,
    alertWebhookUrl: webhookUrl,
    // This file tests only "stores only those few things, accepts only registered servers, 10,000 per day"; overall caps are in be-33-limits.test.ts
    limits: { serverTokenCap: 5, registerPerIpDay: 10, registerPerNetDay: 100_000, serverReqPerSec: 100_000 },
    apnsTimeoutMs: 300,
    logSink: (l) => logs.push(l),
  })
})
after(async () => {
  await app?.close()
  await apns.stop()
  await new Promise<void>((ok) => hookServer.close(() => ok()))
})
beforeEach(() => {
  apns.hits = []
})

async function server(): Promise<ServerKey> {
  const k = makeServerKey()
  const r = await register(app, k)
  assert.equal(r.status, 201, r.raw)
  await approveServer(k.id)
  return k
}
async function device(k: ServerKey, token = iosToken(), env = 'sandbox'): Promise<string> {
  const id = rid()
  const r = await signed(app, k, 'PUT', `/v1/devices/${id}`, { platform: 'ios', env, token })
  assert.equal(r.status, 204, r.raw)
  return id
}
/** Register a Live Activity token, returns [random device id, token] */
async function laToken(k: ServerKey, slot: 'start' | 'update' = 'update', id: string = rid(), env = 'sandbox') {
  const token = iosToken()
  const r = await signed(app, k, 'PUT', `/v1/devices/${id}/live-activity/${slot}`, { env, token })
  assert.equal(r.status, 204, r.raw)
  return [id, token] as const
}
const waitFor = async (ok: () => boolean, ms = 2000) => {
  const t0 = Date.now()
  while (!ok() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 20))
}

// ---------------------------------------------------------------- 1. Stores only those few things

test('BE-33 the relay database has only these tables and columns: no account, email, user name, device name, computer, language or content', async () => {
  const rows = await dbQuery<{ table_name: string; column_name: string }>(
    `SELECT table_name, column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name <> 'schema_migrations' ORDER BY table_name, ordinal_position`,
  )
  const got: Record<string, string[]> = {}
  for (const r of rows) got[r.table_name] = [...(got[r.table_name] ?? []), r.column_name]
  assert.deepEqual(got, {
    alerts_sent: ['key', 'sent_at_ms'],
    daily_counts: ['server_id', 'day', 'count', 'rejected', 'alerted'],
    devices: ['server_id', 'rid', 'platform', 'env', 'token', 'updated_at_ms'],
    global_daily: ['day', 'count', 'rejected'],
    la_tokens: ['server_id', 'rid', 'slot', 'env', 'token', 'updated_at_ms'],
    nonces: ['server_id', 'nonce', 'expires_at_ms'],
    rate_counters: ['key', 'window_start_ms', 'count'],
    servers: ['id', 'public_key', 'status', 'daily_limit', 'created_at_ms', 'approved', 'tokens'],
    totals: ['name', 'value'],
  })
})

test('BE-33 after regular pushes and Live Activity pushes with plain text: the database holds only ids and tokens, and the logs hold no token, device id or plain text', async () => {
  const k = await server()
  const tok = iosToken()
  const id = await device(k, tok)
  const r1 = await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'need_you', n: 3, lang: 'zh-CN' })
  assert.equal(r1.status, 200, r1.raw)
  assert.equal(r1.body.result, 'sent')
  const [laId, laTok] = await laToken(k, 'update', id)
  assert.equal(laId, id)
  const secretTask = 'release-shop-web-task-BE33plaintext'
  const r2 = await signed(app, k, 'POST', '/v1/live-activity', {
    device: id,
    slot: 'update',
    token_sha256: sha256(laTok),
    event: 'update',
    content_state: { v: 1, w: 1, r: 0, plain: true, top: { task: secretTask, cmd: 'npm run deploy-BE33command' } },
    timestamp: 1_800_000_000,
    stale_date: 1_800_000_600,
    alert_n: 1,
    lang: 'zh-CN',
    priority: 10,
  })
  assert.equal(r2.status, 200, r2.raw)
  assert.equal(r2.body.result, 'sent')
  // The Live Activity plain text really was sent to APNs (only forwarded)
  assert.ok(apns.hits.some((h) => h.body.includes(secretTask)))
  // Database: dump the whole database as text, no plain text or Live Activity token can be found; a regular push token is only in devices
  const dump = JSON.stringify(
    await Promise.all(
      [
        'servers',
        'devices',
        'la_tokens',
        'nonces',
        'daily_counts',
        'global_daily',
        'alerts_sent',
        'rate_counters',
        'totals',
      ].map((t) => dbQuery(`SELECT * FROM ${t}`)),
    ),
  )
  for (const leak of [secretTask, 'BE33command', 'need_you', 'zh-CN'])
    assert.ok(!dump.includes(leak), `the database should not contain: ${leak}`)
  const [row] = await dbQuery('SELECT token FROM devices WHERE rid = $1', [id])
  assert.equal(row.token, tok)
  const [la] = await dbQuery('SELECT token FROM la_tokens WHERE rid = $1', [id])
  assert.equal(la.token, laTok, 'the Live Activity token is only in la_tokens')
  // Logs: no token, device id, plain text or signature
  const all = logs.join('\n')
  for (const leak of [tok, laTok, id, secretTask, 'BE33command'])
    assert.ok(!all.includes(leak), `the logs should not contain: ${leak.slice(0, 20)}`)
})

// ---------------------------------------------------------------- 2. Accepts only registered servers

test('BE-33 an unregistered server: push, registering a device and deleting a device all get 401 (unified error)', async () => {
  const k = makeServerKey()
  for (const [m, u, b] of [
    ['POST', '/v1/push', { device: rid(), kind: 'result' }],
    ['PUT', `/v1/devices/${rid()}`, { platform: 'ios', env: 'sandbox', token: iosToken() }],
    ['DELETE', `/v1/devices/${rid()}`, undefined],
  ] as const) {
    const r = await signed(app, k, m, u, b)
    assert.equal(r.status, 401, `${m} ${u}`)
    assert.equal(r.body.error.code, 'unauthenticated')
  }
  assert.equal(apns.hits.length, 0)
})

test('BE-33 signature: a missing header, a wrong signature, a signature for another method / path / body, a time difference over 5 minutes are all 401 and nothing is sent', async () => {
  const k = await server()
  const id = await device(k)
  const body = { device: id, kind: 'result' }
  const other = makeServerKey()
  const cases: [string, Parameters<typeof signed>[5]][] = [
    ['missing X-PP-Signature', { drop: ['x-pp-signature'] }],
    ['missing X-PP-Nonce', { drop: ['x-pp-nonce'] }],
    ['missing X-PP-Timestamp', { drop: ['x-pp-timestamp'] }],
    ['missing X-PP-Server', { drop: ['x-pp-server'] }],
    ['signed with someone else\'s private key', { signer: other.priv }],
    ['signed PUT', { signMethod: 'PUT' }],
    ['signed another path', { signPath: '/v1/live-activity' }],
    ['signed another body', { signBody: JSON.stringify({ device: rid(), kind: 'result' }) }],
    ['time 5 minutes 1 second early', { ts: clock.now() - 301_000 }],
    ['time 5 minutes 1 second late', { ts: clock.now() + 301_000 }],
    ['nonce too short', { nonce: 'abc' }],
    ['timestamp is not an integer', { headers: { 'x-pp-timestamp': '1e12' } }],
  ]
  for (const [name, o] of cases) {
    const r = await signed(app, k, 'POST', '/v1/push', body, o)
    assert.equal(r.status, 401, name)
    assert.equal(r.body.error.code, 'unauthenticated', name)
  }
  assert.equal(apns.hits.length, 0)
  // A time difference within 5 minutes is accepted as usual
  const ok = await signed(app, k, 'POST', '/v1/push', body, { ts: clock.now() - 299_000 })
  assert.equal(ok.status, 200, ok.raw)
})

test('BE-33 a nonce can be used only once: a replay gets 401; of 20 concurrent requests with the same nonce only 1 gets through', async () => {
  const k = await server()
  const id = await device(k)
  const nonce = 'AAAAAAAAAAAAAAAAAAAAAA'
  const r1 = await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result' }, { nonce })
  assert.equal(r1.status, 200)
  const r2 = await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result' }, { nonce })
  assert.equal(r2.status, 401)
  apns.hits = []
  const n2 = 'BBBBBBBBBBBBBBBBBBBBBB'
  const rs = await Promise.all(
    Array.from({ length: 20 }, () =>
      signed(app, k, 'POST', '/v1/push', { device: id, kind: 'reminder' }, { nonce: n2 }),
    ),
  )
  assert.equal(rs.filter((r) => r.status === 200).length, 1)
  assert.equal(rs.filter((r) => r.status === 401).length, 19)
  assert.equal(apns.hits.length, 1)
  // Another server using the same nonce is unaffected (nonces are recorded per server)
  const k2 = await server()
  const id2 = await device(k2)
  assert.equal((await signed(app, k2, 'POST', '/v1/push', { device: id2, kind: 'result' }, { nonce })).status, 200)
})

test('BE-33 registration: must prove possession of the private key, the id must match the public key; registration is idempotent; a blocked server gets 403', async () => {
  const k = makeServerKey()
  const other = makeServerKey()
  // Sign one\'s own public key with someone else\'s private key
  assert.equal((await register(app, k, { signer: other.priv })).status, 401)
  // X-PP-Server holds an id not derived from this public key (someone else's id + someone else's private key, but the public key is k's)
  const r0 = await signed(app, other, 'POST', '/v1/servers', { public_key: k.pubRaw })
  assert.equal(r0.status, 401)
  // Public key in the wrong format
  assert.equal((await signed(app, k, 'POST', '/v1/servers', { public_key: 'AAAA' })).status, 400)
  assert.equal((await signed(app, k, 'POST', '/v1/servers', { public_key: k.pubRaw, name: 'x' })).status, 400)
  const r1 = await register(app, k)
  assert.equal(r1.status, 201)
  // Usable right after registration: an unapproved server gets a small daily quota
  assert.deepEqual(r1.body, { server_id: k.id, status: 'active', approved: false, daily_limit: 200 })
  const p1 = await signed(app, k, 'PUT', `/v1/devices/${rid()}`, { platform: 'ios', env: 'sandbox', token: iosToken() })
  assert.equal(p1.status, 204)
  await approveServer(k.id)
  const r2 = await register(app, k)
  assert.equal(r2.status, 200)
  assert.deepEqual(r2.body, { server_id: k.id, status: 'active', approved: true, daily_limit: 10000 })
  // The relay admin blocks it
  const id = await device(k)
  await dbQuery("UPDATE servers SET status = 'blocked' WHERE id = $1", [k.id])
  const r3 = await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result' })
  assert.equal(r3.status, 403)
  assert.equal(r3.body.error.code, 'forbidden')
  assert.equal((await register(app, k)).body.status, 'blocked')
  assert.equal(apns.hits.length, 0)
})

test('BE-33 one IP may newly register at most 10 servers per day (set to 10 here; IPv6 by /64), over it 429 with Retry-After (until this day\'s window passes)', async () => {
  for (let i = 0; i < 10; i++) {
    const r = await register(app, makeServerKey(), { ip: '2001:db8:1:2::10' })
    assert.equal(r.status, 201)
  }
  const r = await register(app, makeServerKey(), { ip: '2001:db8:1:2:ffff::1' })
  assert.equal(r.status, 429)
  assert.equal(r.body.error.code, 'rate_limited')
  assert.equal(r.body.limit, 'register_ip')
  assert.ok(Number(r.headers['retry-after']) > 23 * 3600, 'counted by day, so wait until this day\'s window passes')
  // Other networks are unaffected (recovery after a full day is tested in be-33-open-registration.test.ts; the clock is not advanced here so as not to affect later cases counted by UTC day)
  assert.equal((await register(app, makeServerKey(), { ip: '2001:db8:1:3::10' })).status, 201)
})

test('BE-33 concurrent registration of the same key: only one record, one 201 and the rest 200', async () => {
  const k = makeServerKey()
  const rs = await Promise.all(Array.from({ length: 8 }, () => register(app, k)))
  assert.equal(rs.filter((r) => r.status === 201).length, 1)
  assert.equal(rs.filter((r) => r.status === 200).length, 7)
  assert.equal((await dbQuery('SELECT 1 FROM servers WHERE id = $1', [k.id])).length, 1)
})

// ---------------------------------------------------------------- 3. Only devices it registered itself

test('BE-33 another server can neither push to nor delete a device I registered; after deletion push gets 404', async () => {
  const a = await server()
  const b = await server()
  const id = await device(a)
  const r = await signed(app, b, 'POST', '/v1/push', { device: id, kind: 'result' })
  assert.equal(r.status, 404)
  assert.equal((await signed(app, b, 'DELETE', `/v1/devices/${id}`)).status, 204)
  assert.equal((await signed(app, a, 'POST', '/v1/push', { device: id, kind: 'result' })).status, 200)
  // Delete its own
  assert.equal((await signed(app, a, 'DELETE', `/v1/devices/${id}`)).status, 204)
  assert.equal((await dbQuery('SELECT 1 FROM devices WHERE rid = $1', [id])).length, 0)
  assert.equal((await signed(app, a, 'POST', '/v1/push', { device: id, kind: 'result' })).status, 404)
})

test('BE-33 registering a device: field validation; registering the same id again overwrites; each server has a limit on registered devices (adjusted to 5 here), not exceeded even concurrently', async () => {
  const k = await server()
  const id = rid()
  for (const bad of [
    { platform: 'web', env: 'sandbox', token: iosToken() },
    { platform: 'ios', env: 'dev', token: iosToken() },
    { platform: 'ios', env: 'sandbox', token: 'a b c d e f g h' },
    { platform: 'ios', env: 'sandbox', token: 'x'.repeat(401) },
    { platform: 'ios', env: 'sandbox', token: iosToken(), account: 'a_1' },
    { platform: 'ios', env: 'sandbox' },
  ])
    assert.equal((await signed(app, k, 'PUT', `/v1/devices/${id}`, bad)).status, 400, JSON.stringify(bad).slice(0, 60))
  assert.equal(
    (await signed(app, k, 'PUT', '/v1/devices/d_123', { platform: 'ios', env: 'sandbox', token: iosToken() })).status,
    404,
  )
  const t2 = iosToken()
  assert.equal(
    (await signed(app, k, 'PUT', `/v1/devices/${id}`, { platform: 'ios', env: 'sandbox', token: iosToken() })).status,
    204,
  )
  assert.equal(
    (await signed(app, k, 'PUT', `/v1/devices/${id}`, { platform: 'ios', env: 'production', token: t2 })).status,
    204,
  )
  const rows = await dbQuery('SELECT token, env FROM devices WHERE server_id = $1', [k.id])
  assert.deepEqual(rows, [{ token: t2, env: 'production' }])
  // Register 10 new ones concurrently: only 4 get in (5 in total)
  const rs = await Promise.all(
    Array.from({ length: 10 }, () =>
      signed(app, k, 'PUT', `/v1/devices/${rid()}`, { platform: 'ios', env: 'sandbox', token: iosToken() }),
    ),
  )
  assert.equal(rs.filter((r) => r.status === 204).length, 4)
  assert.ok(rs.filter((r) => r.status !== 204).every((r) => r.status === 422 && r.body.error.code === 'limit_reached'))
  assert.equal((await dbQuery('SELECT count(*)::int AS n FROM devices WHERE server_id = $1', [k.id]))[0].n, 5)
  // An already registered id can still be updated when full
  assert.equal(
    (await signed(app, k, 'PUT', `/v1/devices/${id}`, { platform: 'ios', env: 'sandbox', token: iosToken() })).status,
    204,
  )
})

// ---------------------------------------------------------------- 4. 10,000 per day

test('BE-33 default 10000 per day; over it 429 (with Retry-After until the next UTC midnight) and nothing is sent; recovers the next day', async () => {
  const k = await server()
  const id = await device(k)
  // This server has already sent 9999 today
  const day = new Date(clock.now()).toISOString().slice(0, 10)
  await dbQuery('INSERT INTO daily_counts (server_id, day, count) VALUES ($1, $2, 9999)', [k.id, day])
  const r1 = await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result' })
  assert.equal(r1.status, 200)
  assert.equal(r1.body.remaining_today, 0)
  apns.hits = []
  const r2 = await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result' })
  assert.equal(r2.status, 429, r2.raw)
  assert.equal(r2.body.error.code, 'rate_limited')
  assert.equal(r2.body.limit, 'server_daily')
  assert.equal(r2.body.daily_limit, 10000)
  const midnight = Date.UTC(2026, 10, 12)
  assert.ok(clock.now() < midnight)
  assert.equal(r2.body.resets_at, new Date(midnight).toISOString())
  assert.equal(Number(r2.headers['retry-after']), Math.ceil((midnight - clock.now()) / 1000))
  // Live Activity counts too
  const [, laTok] = await laToken(k, 'update', id)
  const r3 = await signed(app, k, 'POST', '/v1/live-activity', {
    device: id,
    slot: 'update',
    token_sha256: sha256(laTok),
    event: 'end',
    content_state: { v: 1, w: 0, r: 0, plain: false },
    timestamp: 1,
    stale_date: 2,
    priority: 5,
  })
  assert.equal(r3.status, 429)
  assert.equal(apns.hits.length, 0, 'nothing is sent when over the limit')
  const [row] = await dbQuery('SELECT count, rejected FROM daily_counts WHERE server_id = $1 AND day = $2', [k.id, day])
  assert.equal(row.count, 10000)
  assert.equal(row.rejected, 2)
  // The next day
  const saved = clock.t
  clock.t = midnight + 1000
  try {
    const r4 = await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result' })
    assert.equal(r4.status, 200)
    assert.equal(r4.body.remaining_today, 9999)
  } finally {
    clock.t = saved
  }
})

test('BE-33 the count is atomic: limit 15, 40 concurrent requests let only 15 through and APNs receives only 15; over the limit alerts only once (log + webhook), carrying only the id, date and limit', async () => {
  const k = await server()
  const id = await device(k)
  await dbQuery('UPDATE servers SET daily_limit = 15 WHERE id = $1', [k.id])
  webhook.length = 0
  const logsBefore = logs.length
  const rs = await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      signed(app, k, 'POST', '/v1/push', { device: id, kind: 'need_you', n: (i % 9) + 1 }),
    ),
  )
  assert.equal(rs.filter((r) => r.status === 200).length, 15)
  assert.equal(rs.filter((r) => r.status === 429).length, 25)
  assert.equal(apns.hits.length, 15)
  await waitFor(() => webhook.length > 0)
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(webhook.length, 1, 'reported only once per day')
  const day = new Date(clock.now()).toISOString().slice(0, 10)
  assert.deepEqual(webhook[0].body, { event: 'server_daily_limit', server_id: k.id, day, daily_limit: 15 })
  const alerts = logs.slice(logsBefore).filter((l) => l.includes('server_daily_limit'))
  assert.equal(alerts.length, 1)
  const a = JSON.parse(alerts[0])
  assert.equal(a.server_id, k.id)
  assert.equal(a.day, day)
  assert.equal(a.daily_limit, 15)
  // No more reports when exceeded again
  await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result' })
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(webhook.length, 1)
  // Each server counts on its own
  const k2 = await server()
  const id2 = await device(k2)
  assert.equal((await signed(app, k2, 'POST', '/v1/push', { device: id2, kind: 'result' })).status, 200)
})

test('BE-33 an unregistered device (404), wrong fields (400) and a wrong signature (401) are not counted', async () => {
  const k = await server()
  const id = await device(k)
  await signed(app, k, 'POST', '/v1/push', { device: rid(), kind: 'result' })
  await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'bogus' })
  await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result' }, { signer: makeServerKey().priv })
  assert.equal((await dbQuery('SELECT 1 FROM daily_counts WHERE server_id = $1', [k.id])).length, 0)
})

// ---------------------------------------------------------------- 5. A push carries only the kind code

test('BE-33 a push carries only the fixed text for its kind code; the APNs request body has only aps.alert, sound and pp.kind', async () => {
  const k = await server()
  const tok = iosToken()
  const id = await device(k, tok)
  const r = await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'need_you', n: 1, lang: 'en' })
  assert.equal(r.status, 200)
  const hit = apns.hits.at(-1)!
  assert.equal(hit.path, `/3/device/${tok}`)
  assert.equal(hit.headers['apns-topic'], 'app.couchship.test')
  assert.equal(hit.headers['apns-push-type'], 'alert')
  assert.match(hit.headers.authorization, /^bearer [\w-]+\.[\w-]+\.[\w-]+$/)
  assert.deepEqual(JSON.parse(hit.body), {
    aps: { alert: { title: 'CouchShip', body: '1 thing needs you' }, sound: 'default', 'content-available': 1 },
    pp: { kind: 'need_you' },
  })
  await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'login_notice', lang: 'zh-CN' })
  assert.deepEqual(JSON.parse(apns.hits.at(-1)!.body).aps.alert, { title: 'CouchShip', body: '你的账号有新的登录' }) // zh-ok: zh-CN push text
  await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'quota_low', lang: 'de' })
  assert.deepEqual(JSON.parse(apns.hits.at(-1)!.body).aps.alert, {
    title: 'CouchShip',
    body: 'Usage limit almost reached',
  })
  apns.hits = []
  // Nothing else can be stuffed in
  for (const bad of [
    { device: id, kind: 'liveactivity' },
    { device: id, kind: 'need_you' },
    { device: id, kind: 'need_you', n: 0 },
    { device: id, kind: 'need_you', n: 100 },
    { device: id, kind: 'need_you', n: '3' },
    { device: id, kind: 'result', n: 3 },
    { device: id, kind: 'result', title: 'Your shop-web release is done' },
    { device: id, kind: 'result', body: 'x' },
    { device: id, kind: 'result', data: { project: 'shop-web' } },
    { device: id, kind: 'result', lang: 'zh-CN', extra: 1 },
    { device: 'd_abc', kind: 'result' },
  ])
    assert.equal((await signed(app, k, 'POST', '/v1/push', bad)).status, 400, JSON.stringify(bad))
  assert.equal((await signed(app, k, 'POST', '/v1/push?x=1', { device: id, kind: 'result' })).status, 400)
  assert.equal((await signed(app, k, 'POST', '/v1/push', '[1]')).status, 400)
  assert.equal((await signed(app, k, 'POST', '/v1/push', '{bad json')).status, 400)
  assert.equal(apns.hits.length, 0)
})

test('BE-33 when APNs says the token is revoked (410, BadDeviceToken): the relay deletes the registration and answers gone; other 400s answer failed without deleting; Android is disabled', async () => {
  const k = await server()
  const t1 = iosToken()
  const t2 = iosToken()
  const t3 = iosToken()
  const id1 = await device(k, t1)
  const id2 = await device(k, t2)
  const id3 = await device(k, t3)
  apns.replies.set(t1, { status: 410, reason: 'Unregistered' })
  apns.replies.set(t2, { status: 400, reason: 'BadDeviceToken' })
  apns.replies.set(t3, { status: 400, reason: 'BadTopic' })
  assert.equal((await signed(app, k, 'POST', '/v1/push', { device: id1, kind: 'result' })).body.result, 'gone')
  assert.equal((await signed(app, k, 'POST', '/v1/push', { device: id2, kind: 'result' })).body.result, 'gone')
  assert.equal((await signed(app, k, 'POST', '/v1/push', { device: id3, kind: 'result' })).body.result, 'failed')
  const left = (await dbQuery<{ rid: string }>('SELECT rid FROM devices WHERE server_id = $1', [k.id])).map(
    (r) => r.rid,
  )
  assert.deepEqual(left, [id3])
  const ida = rid()
  assert.equal(
    (await signed(app, k, 'PUT', `/v1/devices/${ida}`, { platform: 'android', env: 'fcm', token: iosToken() })).status,
    204,
  )
  apns.hits = []
  assert.equal((await signed(app, k, 'POST', '/v1/push', { device: ida, kind: 'result' })).body.result, 'disabled')
  assert.equal(apns.hits.length, 0)
})

test('BE-33 Live Activity push: the token must first be registered under this server\'s random device id; only forwarded in APNs\'s format; the alert text can only be a fixed sentence', async () => {
  const k = await server()
  const [id, tok] = await laToken(k, 'start', rid(), 'production')
  const cs = { v: 1, w: 2, r: 1, plain: true }
  const body = {
    device: id,
    slot: 'start',
    token_sha256: sha256(tok),
    event: 'start',
    content_state: cs,
    timestamp: 100,
    stale_date: 200,
    dismissal_date: 300,
    alert_n: 2,
    lang: 'en',
    priority: 5,
  }
  const r = await signed(app, k, 'POST', '/v1/live-activity', body)
  assert.equal(r.status, 200, r.raw)
  assert.equal(r.body.result, 'sent')
  const hit = apns.hits.at(-1)!
  assert.equal(hit.path, `/3/device/${tok}`)
  assert.equal(hit.headers['apns-topic'], 'app.couchship.test.push-type.liveactivity')
  assert.equal(hit.headers['apns-push-type'], 'liveactivity')
  assert.equal(hit.headers['apns-priority'], '5')
  assert.deepEqual(JSON.parse(hit.body), {
    aps: {
      timestamp: 100,
      event: 'start',
      'content-state': cs,
      'stale-date': 200,
      'attributes-type': 'PPActivityAttributes',
      attributes: {},
      'dismissal-date': 300,
      alert: { title: 'CouchShip', body: '2 things need you' },
    },
  })
  apns.hits = []
  // Unregistered id, another slot, a token that does not match, another server: 404, nothing is sent
  assert.equal((await signed(app, k, 'POST', '/v1/live-activity', { ...body, device: rid() })).status, 404)
  assert.equal((await signed(app, k, 'POST', '/v1/live-activity', { ...body, slot: 'update' })).status, 404)
  assert.equal(
    (await signed(app, k, 'POST', '/v1/live-activity', { ...body, token_sha256: sha256(iosToken()) })).status,
    404,
  )
  const other = await server()
  assert.equal((await signed(app, other, 'POST', '/v1/live-activity', body)).status, 404)
  // Arbitrary text cannot get in: an alert object, title/body, a count out of range are all 400
  const phishing = 'Your computer needs to verify again, click here to enter your password'
  for (const bad of [
    { ...body, alert: { title: 'CouchShip', body: phishing } },
    { ...body, title: phishing },
    { ...body, body: phishing },
    { ...body, alert_n: 0 },
    { ...body, alert_n: 100 },
    { ...body, alert_n: '3' },
    { ...body, event: 'pause' },
    { ...body, priority: 7 },
    { ...body, slot: 'other' },
    { ...body, token: tok },
    { ...body, token_sha256: 'abc' },
    { ...body, content_state: 'x' },
    { ...body, kind: 'need_you' },
    { ...body, content_state: { big: 'x'.repeat(4100) } },
  ])
    assert.equal((await signed(app, k, 'POST', '/v1/live-activity', bad)).status, 400, JSON.stringify(bad).slice(0, 80))
  assert.equal(apns.hits.length, 0)
  // Register a Live Activity token: field validation
  for (const bad of [
    { env: 'fcm', token: iosToken() },
    { env: 'sandbox' },
    { env: 'sandbox', token: iosToken(), platform: 'ios' },
  ])
    assert.equal((await signed(app, k, 'PUT', `/v1/devices/${id}/live-activity/update`, bad)).status, 400)
  assert.equal(
    (await signed(app, k, 'PUT', `/v1/devices/${id}/live-activity/other`, { env: 'sandbox', token: iosToken() }))
      .status,
    404,
  )
  // APNs says revoked: the relay deletes this slot
  apns.replies.set(tok, { status: 410, reason: 'Unregistered' })
  assert.equal((await signed(app, k, 'POST', '/v1/live-activity', body)).body.result, 'gone')
  assert.deepEqual(await dbQuery('SELECT 1 FROM la_tokens WHERE rid = $1', [id]), [])
  // Delete the device: regular and Live Activity tokens are deleted together
  const [id2] = await laToken(k, 'update')
  await signed(app, k, 'PUT', `/v1/devices/${id2}`, { platform: 'ios', env: 'sandbox', token: iosToken() })
  assert.equal((await signed(app, k, 'DELETE', `/v1/devices/${id2}`)).status, 204)
  assert.deepEqual(
    await dbQuery('SELECT 1 FROM la_tokens WHERE rid = $1 UNION ALL SELECT 1 FROM devices WHERE rid = $1', [id2]),
    [],
  )
})

// ---------------------------------------------------------------- 6. HTTPS, startup checks, cleanup

test('BE-33 HTTPS only: anything without an X-Forwarded-Proto: https written by a trusted proxy gets 400; health needs no signature', async () => {
  const k = await server()
  const r = await signed(app, k, 'POST', '/v1/push', { device: rid(), kind: 'result' }, { proto: null })
  assert.equal(r.status, 400)
  assert.equal(r.body.error.code, 'invalid_request')
  const r2 = await signed(app, k, 'POST', '/v1/push', { device: rid(), kind: 'result' }, { proto: 'http' })
  assert.equal(r2.status, 400)
  const h = await app.inject({ method: 'GET', url: '/v1/health', headers: { 'x-forwarded-proto': 'https' } })
  assert.equal(h.statusCode, 200)
  assert.deepEqual(JSON.parse(h.body), { ok: true })
  const nf = await signed(app, k, 'GET', '/v1/nope')
  assert.equal(nf.status, 404)
})

test('BE-33 production: no APNs, an APNS_HOST test double, a non-https webhook or no DATABASE_URL all refuse to start; non-production mode warns at startup', async () => {
  const key = '/dev/null'
  const full = {
    DATABASE_URL: testDbUrl(),
    APNS_KEY_FILE: key,
    APNS_KEY_ID: 'K',
    APNS_TEAM_ID: 'T',
    APNS_TOPIC: 'app.couchship.test',
  }
  assert.throws(() => configFromEnv({}))
  assert.throws(() => configFromEnv({ DATABASE_URL: testDbUrl() }), /APNS/)
  assert.throws(() => configFromEnv({ ...full, APNS_KEY_ID: '' }), /APNS/)
  assert.throws(() => configFromEnv({ ...full, APNS_HOST: 'http://127.0.0.1:1' }), /APNS_HOST/)
  assert.throws(
    () => configFromEnv({ ...full, ALERT_WEBHOOK_URL: 'http://hooks.couchship.test/x' }),
    /ALERT_WEBHOOK_URL/,
  )
  assert.throws(() => configFromEnv({ ...full, APP_ENV: 'Production', APNS_HOST: 'http://127.0.0.1:1' }), /APNS_HOST/)
  // Also checked when assembled directly without configFromEnv
  await assert.rejects(buildRelayApp({ config: { ...baseConfig(), appEnv: 'production' } }), /APNS/)
  await assert.rejects(
    buildRelayApp({
      config: {
        ...baseConfig(),
        appEnv: 'production',
        apns: { keyPem: apnsKeyPem(), keyId: 'K', teamId: 'T', topic: 'x' },
        apnsHost: 'http://127.0.0.1:1',
      },
    }),
    /APNS_HOST/,
  )
  // Non-production mode: APNs may be unset (nothing is sent), and it warns at startup
  const c = configFromEnv({ DATABASE_URL: testDbUrl(), APP_ENV: 'test', TRUSTED_PROXIES: '127.0.0.1' })
  assert.equal(c.apns, undefined)
  const lines: string[] = []
  const a2 = await buildRelayApp({ config: { ...c, logSink: (l) => lines.push(l) } })
  try {
    assert.ok(lines.some((l) => l.includes('APP_ENV=test')))
    const k = makeServerKey()
    assert.equal((await register(a2, k)).status, 201)
    await approveServer(k.id)
    const id = rid()
    assert.equal(
      (await signed(a2, k, 'PUT', `/v1/devices/${id}`, { platform: 'ios', env: 'sandbox', token: iosToken() })).status,
      204,
    )
    assert.equal((await signed(a2, k, 'POST', '/v1/push', { device: id, kind: 'result' })).body.result, 'disabled')
  } finally {
    await a2.close()
  }
})

test('BE-33 periodic cleanup: nonces more than 10 minutes past expiry and counters older than 7 days are deleted; unexpired ones stay (a replay is still recognized)', async () => {
  const k = await server()
  const id = await device(k)
  const nonce = 'CCCCCCCCCCCCCCCCCCCCCC'
  assert.equal((await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result' }, { nonce })).status, 200)
  await dbQuery("INSERT INTO daily_counts (server_id, day, count) VALUES ($1, '2026-11-01', 3)", [k.id])
  await app.sweep()
  assert.equal((await dbQuery('SELECT 1 FROM nonces WHERE nonce = $1', [nonce])).length, 1)
  assert.equal((await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result' }, { nonce })).status, 401)
  assert.equal((await dbQuery("SELECT 1 FROM daily_counts WHERE day = '2026-11-01'")).length, 0)
  clock.advance(11 * 60_000)
  await app.sweep()
  assert.equal((await dbQuery('SELECT 1 FROM nonces WHERE nonce = $1', [nonce])).length, 0)
})

test('BE-33 error paths (APNs 500, BadTopic, 410; a 400 for wrong fields carrying plain text and a token; broken JSON) are walked through too, for the log check at the end of the file', async () => {
  const k = await server()
  const t500 = iosToken()
  const tBad = iosToken()
  const id500 = await device(k, t500)
  const idBad = await device(k, tBad)
  apns.replies.set(t500, { status: 500, reason: 'InternalServerError' })
  apns.replies.set(tBad, { status: 400, reason: 'BadTopic' })
  assert.equal((await signed(app, k, 'POST', '/v1/push', { device: id500, kind: 'result' })).body.result, 'failed')
  assert.equal((await signed(app, k, 'POST', '/v1/push', { device: idBad, kind: 'result' })).body.result, 'failed')
  const [laId, laTok] = await laToken(k)
  apns.replies.set(laTok, { status: 500 })
  const plain = {
    v: 1,
    w: 1,
    r: 0,
    plain: true,
    top: { task: 'BE33errorpath-plaintext-task', cmd: 'deploy --BE33errorpath-command' },
  }
  const laBody = {
    device: laId,
    slot: 'update',
    token_sha256: sha256(laTok),
    event: 'update',
    content_state: plain,
    timestamp: 1,
    stale_date: 2,
    priority: 10,
  }
  assert.equal((await signed(app, k, 'POST', '/v1/live-activity', laBody)).body.result, 'failed')
  // 400: the request body carries a token and plain text
  const r400 = await signed(app, k, 'POST', '/v1/live-activity', {
    ...laBody,
    token: laTok,
    note: 'BE33errorpath-plaintext-task',
  })
  assert.equal(r400.status, 400)
  const r400b = await signed(app, k, 'PUT', `/v1/devices/${rid()}`, {
    platform: 'ios',
    env: 'sandbox',
    token: `${iosToken()} x`,
  })
  assert.equal(r400b.status, 400)
  const bad = await signed(app, k, 'POST', '/v1/push', `{"device":"${laId}","token":"${laTok}"`)
  assert.equal(bad.status, 400)
  // 404: the token does not match
  assert.equal(
    (await signed(app, k, 'POST', '/v1/live-activity', { ...laBody, token_sha256: sha256(iosToken()) })).status,
    404,
  )
})

test('BE-33 error paths (relay internal error 500, APNs timeout, APNs stream error, APNs dropped midway, APNs closing the stream without replying) are walked through too, for the log check at the end of the file', async () => {
  const k = await server()
  const tHang = iosToken()
  const tReset = iosToken()
  const tDrop = iosToken()
  const tClose = iosToken()
  const ids = [await device(k, tHang), await device(k, tReset), await device(k, tDrop), await device(k, tClose)]
  apns.replies.set(tClose, 'close')
  apns.replies.set(tHang, 'hang')
  apns.replies.set(tReset, 'reset')
  apns.replies.set(tDrop, 'drop')
  for (const id of ids)
    assert.equal((await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result' })).body.result, 'failed')
  assert.ok(logs.some((l) => l.includes('timeout')))
  // Relay internal error: temporarily rename the Live Activity token table so the database query fails on push -> 500; the request body carries plain text
  const [laId, laTok] = await laToken(k)
  await dbQuery('ALTER TABLE la_tokens RENAME TO la_tokens_off')
  try {
    const r = await signed(app, k, 'POST', '/v1/live-activity', {
      device: laId,
      slot: 'update',
      token_sha256: sha256(laTok),
      event: 'update',
      content_state: { v: 1, w: 1, r: 0, plain: true, top: { task: 'BE33internal-error-plaintext-task' } },
      timestamp: 1,
      stale_date: 2,
      priority: 10,
    })
    assert.equal(r.status, 500)
    assert.equal(r.body.error.code, 'internal')
  } finally {
    await dbQuery('ALTER TABLE la_tokens_off RENAME TO la_tokens')
  }
  assert.ok(logs.some((l) => l.includes('internal error')))
})

test('BE-33 end of file: the logs of the whole file contain no token, random device id, signature, request body or Live Activity plain text', () => {
  const all = logs.join('\n')
  assert.ok(all.length > 0)
  assert.ok(secrets.size > 100, `too few secrets recorded: ${secrets.size}`)
  for (const s of secrets) assert.ok(!all.includes(s), `found in the logs: ${s.slice(0, 24)}…`)
  for (const w of [
    'BE33plaintext',
    'BE33command',
    'BE33errorpath-plaintext-task',
    'BE33errorpath-command',
    'BE33internal-error-plaintext-task',
    'Your computer needs to verify again',
  ])
    assert.ok(!all.includes(w), `found in the logs: ${w}`)
})
