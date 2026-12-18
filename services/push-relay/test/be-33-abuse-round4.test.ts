// BE-33 abuse protection. Basis: README sections 3, 4.2 and 4.5.
// Points tested:
//   1. The registration gate decides by the matched route: a percent-encoded path (/v1/%73ervers) is still blocked by the 20-per-second registration gate.
//   2. The gate before signature verification allows 200 per second per /64 (IPv4 by full address) [TBD], plus another layer of 2000 per second per /48 (IPv4 per /24) [TBD]:
//      an attacker on another /64 in the same /48 fills only its own 200, and an approved server can still push; when the /48 layer is full it blocks too (429 source_net_rate).
//   3. A blocked server can call both delete endpoints (deleting only helps privacy), while push still gets 403.
//   4. The same new registration request replayed concurrently: nonce and registration count are in one transaction, so only one copy takes a slot in the IP, network and global counts.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { block } from '../src/admin.ts'
import type { RelayApp } from '../src/app.ts'
import { LIMITS_DEFAULT, type RelayConfig } from '../src/config.ts'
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
  signed,
  testDbUrl,
} from './helpers.ts'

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
const counter = async (key: string) =>
  ((await dbQuery<{ count: number }>('SELECT count FROM rate_counters WHERE key = $1', [key]))[0]?.count ?? 0) as number
let n = 0
const freshIp = () => `10.${(++n >> 8) & 255}.${n & 255}.1`
const https = (ip: string) => ({ 'x-forwarded-proto': 'https', 'x-forwarded-for': ip })

test('BE-33 the registration gate decides by the matched route: /v1/%73ervers and /v1/serv%65rs, even 150 in the same second let only 20 through to registration', async () => {
  await withApp({ limits: { registerPerIpDay: 100_000, registerPerNetDay: 100_000 } }, async (app, clock) => {
    for (const url of ['/v1/%73ervers', '/v1/serv%65rs']) {
      clock.advance(1000)
      const ip = freshIp()
      const rs = await Promise.all(
        Array.from({ length: 150 }, () => {
          const k = makeServerKey()
          return signed(app, k, 'POST', url, { public_key: k.pubRaw }, { ip })
        }),
      )
      assert.equal(rs.filter((r) => r.status === 201).length, 20, url)
      assert.equal(rs.filter((r) => r.status === 429 && r.body.limit === 'register_rate').length, 130, url)
    }
  })
})

test('BE-33 the gate before signature verification works per /64: another /64 in the same /48 filling 200 per second leaves an approved server able to push; the /48 layer blocks too once its 2000 per second is full', async () => {
  assert.equal(LIMITS_DEFAULT.sourceReqPerSec, 200)
  assert.equal(LIMITS_DEFAULT.sourceNetReqPerSec, 2000)
  await withApp({}, async (app, clock) => {
    const k = makeServerKey()
    assert.equal((await register(app, k, { ip: freshIp() })).status, 201)
    await approveServer(k.id)
    clock.advance(1000)
    // Attacker: does not sign, hits nonexistent paths, all from 2001:db8:7:1::/64
    const junk = await Promise.all(
      Array.from({ length: 250 }, (_, i) =>
        app.inject({ method: 'POST', url: '/v1/nope', headers: https(`2001:db8:7:1::${(i + 1).toString(16)}`) }),
      ),
    )
    assert.equal(junk.filter((r) => r.statusCode === 429).length, 50)
    const official = await signed(
      app,
      k,
      'POST',
      '/v1/push',
      { device: rid(), kind: 'result' },
      { ip: '2001:db8:7:2::1' },
    )
    assert.equal(official.status, 404, `another /64 in the same /48: ${official.raw}`)
  })
  // The /48 layer (configured small here: 10 per second per /64, 25 per second per /48)
  await withApp({ limits: { sourceReqPerSec: 10, sourceNetReqPerSec: 25 } }, async (app, clock) => {
    clock.advance(1000)
    const rs = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        app.inject({ method: 'POST', url: '/v1/nope', headers: https(`2001:db8:8:${(i % 3) + 1}::1`) }),
      ),
    )
    const no = rs.filter((r) => r.statusCode === 429)
    assert.equal(no.length, 5)
    assert.ok(no.every((r) => r.json().limit === 'source_net_rate' && r.headers['retry-after'] === '1'))
  })
})

test('BE-33 a blocked server can call both delete endpoints (deleting only helps privacy), while push and token registration still get 403', async () => {
  await withApp({}, async (app) => {
    const k = makeServerKey()
    assert.equal((await register(app, k, { ip: freshIp() })).status, 201)
    const a = rid()
    const b = rid()
    for (const id of [a, b]) {
      assert.equal(
        (await signed(app, k, 'PUT', `/v1/devices/${id}`, { platform: 'ios', env: 'sandbox', token: iosToken() }))
          .status,
        204,
      )
      assert.equal(
        (await signed(app, k, 'PUT', `/v1/devices/${id}/live-activity/start`, { env: 'sandbox', token: iosToken() }))
          .status,
        204,
      )
    }
    const db = makePool(testDbUrl())
    try {
      await block(db, k.id)
    } finally {
      await db.end()
    }
    assert.equal((await signed(app, k, 'POST', '/v1/push', { device: a, kind: 'result' })).status, 403)
    assert.equal(
      (await signed(app, k, 'PUT', `/v1/devices/${rid()}`, { platform: 'ios', env: 'sandbox', token: iosToken() }))
        .status,
      403,
    )
    assert.equal((await signed(app, k, 'DELETE', `/v1/devices/${a}/push`)).status, 204)
    assert.deepEqual(await dbQuery('SELECT 1 FROM devices WHERE rid = $1', [a]), [])
    assert.equal((await dbQuery('SELECT 1 FROM la_tokens WHERE rid = $1', [a])).length, 1)
    assert.equal((await signed(app, k, 'DELETE', `/v1/devices/${b}`)).status, 204)
    assert.deepEqual(await dbQuery('SELECT 1 FROM devices WHERE rid = $1', [b]), [])
    assert.deepEqual(await dbQuery('SELECT 1 FROM la_tokens WHERE rid = $1', [b]), [])
  })
})

test('BE-33 the same new registration request replayed 10 times concurrently: only 1 gets 201, the rest 401; the IP, network and global counts are taken only once', async () => {
  await withApp({}, async (app) => {
    const k = makeServerKey()
    const ip = '198.18.9.9'
    const ts = app.relayNow()
    const nonce = 'BBBBBBBBBBBBBBBBBBBBBB'
    const rs = await Promise.all(Array.from({ length: 10 }, () => register(app, k, { ip, nonce, ts })))
    assert.equal(rs.filter((r) => r.status === 201).length, 1)
    assert.equal(rs.filter((r) => r.status === 401).length, 9, rs.map((r) => r.status).join(','))
    assert.equal(await counter(`ip-register:${ip}`), 1)
    assert.equal(await counter('net-register:198.18.9.0/24'), 1)
    assert.equal(await counter('global-register'), 1)
  })
})

test('BE-33 when a blocked server calls the delete endpoints the per-second limit counts as unapproved (an approved-then-blocked server also gets only 30 per second)', async () => {
  await withApp({}, async (app, clock) => {
    const k = makeServerKey()
    assert.equal((await register(app, k, { ip: freshIp() })).status, 201)
    await approveServer(k.id)
    const db = makePool(testDbUrl())
    try {
      await block(db, k.id)
    } finally {
      await db.end()
    }
    clock.advance(1000)
    const rs = await Promise.all(
      Array.from({ length: 40 }, () => signed(app, k, 'DELETE', `/v1/devices/${rid()}`, undefined, { ip: freshIp() })),
    )
    assert.equal(rs.filter((r) => r.status === 204).length, 30)
    const no = rs.filter((r) => r.status === 429)
    assert.equal(no.length, 10)
    assert.ok(no.every((r) => r.body.limit === 'server_rate'))
  })
})
