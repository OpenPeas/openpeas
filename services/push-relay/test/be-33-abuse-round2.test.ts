// BE-33 abuse protection (after "usable right after registration"): a server is free, so per-server limits cannot hold back one person.
// Basis: README section 3 "requests per second", 4.3 and 4.5.
// Points tested:
//   1. An unapproved server may make at most 30 signed requests per second [TBD] (approved: 100): of 40 concurrent only 30 pass, the rest get 429 server_rate, with no nonce recorded and nothing written to the database.
//   2. All unapproved servers together per source (IPv4 address, IPv6 /48) may make at most 60 signed requests per second [TBD]: 3 unapproved servers switching /64 inside the same /48
//      each sending 25 concurrently let only 60 through, the rest get 429 ip_rate; an approved server sending 20 first does not take from this count; other sources are unaffected.
//   3. A blocked server: gets 403 first, not counted per second, no nonce recorded (send more than the limit; after restoring, the same second still has the full allowance).
//   4. iOS tokens (regular and Live Activity) accept only 64 to 200 lowercase hex characters; Android is unchanged.
//   5. DELETE /v1/devices/{rid}/push deletes only the regular push token, the Live Activity token stays; the quota is returned; only your own is deleted.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { block, unblock } from '../src/admin.ts'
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
  type ServerKey,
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
let n = 0
const freshIp = () => `10.${(++n >> 8) & 255}.${n & 255}.1`
async function server(app: RelayApp, approve = false): Promise<ServerKey> {
  const k = makeServerKey()
  const r = await register(app, k, { ip: freshIp() })
  assert.equal(r.status, 201, r.raw)
  if (approve) await approveServer(k.id)
  return k
}
const nonces = async () => (await dbQuery('SELECT count(*)::int AS n FROM nonces'))[0].n as number
const push = (app: RelayApp, k: ServerKey, ip?: string) =>
  signed(app, k, 'POST', '/v1/push', { device: rid(), kind: 'result' }, ip ? { ip } : {})

test('BE-33 an unapproved server may make at most 30 signed requests per second (approved: 100): of 40 concurrent only 30 pass, the rest get 429 server_rate, no nonce recorded, nothing written to the rate table', async () => {
  assert.equal(LIMITS_DEFAULT.unapprovedReqPerSec, 30)
  assert.equal(LIMITS_DEFAULT.serverReqPerSec, 100)
  await withApp({}, async (app, clock) => {
    const k = await server(app)
    clock.advance(1000)
    const before = await nonces()
    const rows0 = (await dbQuery('SELECT count(*)::int AS n FROM rate_counters'))[0].n
    const rs = await Promise.all(Array.from({ length: 40 }, (_, i) => push(app, k, `10.200.${i}.1`)))
    assert.equal(rs.filter((r) => r.status === 404).length, 30)
    const no = rs.filter((r) => r.status === 429)
    assert.equal(no.length, 10)
    assert.ok(no.every((r) => r.body.limit === 'server_rate' && r.headers['retry-after'] === '1'))
    assert.equal(await nonces(), before + 30)
    assert.equal((await dbQuery('SELECT count(*)::int AS n FROM rate_counters'))[0].n, rows0, 'per-second counts do not go into the database')
    // Approved: 20 concurrent all pass
    const ka = await server(app, true)
    const ra = await Promise.all(Array.from({ length: 20 }, (_, i) => push(app, ka, `10.201.${i}.1`)))
    assert.equal(ra.filter((r) => r.status === 404).length, 20)
    clock.advance(1000)
    assert.equal((await push(app, k)).status, 404, 'recovers the next second')
  })
})

test('BE-33 unapproved servers on one source together may make at most 60 signed requests per second (IPv6 by /48: switching /64 inside one /48 still counts as one): 3 servers each sending 25 concurrently let only 60 through, the rest get 429 ip_rate; an approved one sends first and takes no count; other sources are unaffected', async () => {
  assert.equal(LIMITS_DEFAULT.unapprovedIpReqPerSec, 60)
  await withApp({}, async (app, clock) => {
    const ks = await Promise.all(Array.from({ length: 3 }, () => server(app)))
    const ka = await server(app, true)
    clock.advance(1000)
    const before = await nonces()
    // Under the same /48 (2001:db8:aa::/48), switch to a different /64 for every request
    const ip = (i: number) => `2001:db8:aa:${(i + 1).toString(16)}::1`
    // The approved one sends first: if it also counted against this source, the unapproved ones afterwards could not fill 60
    const official = await Promise.all(Array.from({ length: 20 }, (_, i) => push(app, ka, ip(200 + i))))
    assert.ok(
      official.every((r) => r.status === 404),
      'an approved server is not affected by the per-source limit',
    )
    const mine = await Promise.all(
      ks.flatMap((k, j) => Array.from({ length: 25 }, (_, i) => push(app, k, ip(j * 25 + i)))),
    )
    assert.equal(mine.filter((r) => r.status === 404).length, 60, 'an approved server takes no part of this count')
    const no = mine.filter((r) => r.status === 429)
    assert.equal(no.length, 15)
    assert.ok(no.every((r) => r.body.limit === 'ip_rate' && r.headers['retry-after'] === '1'))
    assert.equal(await nonces(), before + 80)
    // An unapproved server on another /48 still passes
    const other = await server(app)
    assert.equal((await push(app, other, '2001:db8:ab:1::1')).status, 404)
  })
})

test('BE-33 a blocked server: gets 403 first, not counted per second, no nonce recorded', async () => {
  await withApp({}, async (app, clock) => {
    const k = await server(app)
    const db = makePool(testDbUrl())
    try {
      await block(db, k.id)
    } finally {
      await db.end()
    }
    clock.advance(1000)
    const before = await nonces()
    // Send more than the per-second limit (30), all from the same source
    const rs = await Promise.all(Array.from({ length: 40 }, () => push(app, k, '10.99.0.1')))
    assert.ok(rs.every((r) => r.status === 403 && r.body.error.code === 'forbidden'))
    assert.equal(await nonces(), before)
    // Restored within the same second: this server's and this source's allowance are still full (blocking took none)
    const db2 = makePool(testDbUrl())
    try {
      await unblock(db2, k.id)
    } finally {
      await db2.end()
    }
    const after = await Promise.all(Array.from({ length: 30 }, () => push(app, k, '10.99.0.1')))
    assert.equal(after.filter((r) => r.status === 404).length, 30)
  })
})

test('BE-33 iOS tokens accept only 64 to 200 lowercase hex characters (regular and Live Activity alike); Android is unchanged', async () => {
  await withApp({}, async (app) => {
    const k = await server(app, true)
    const put = (token: string, platform = 'ios') =>
      signed(app, k, 'PUT', `/v1/devices/${rid()}`, { platform, env: platform === 'ios' ? 'sandbox' : 'fcm', token })
    const la = (token: string) =>
      signed(app, k, 'PUT', `/v1/devices/${rid()}/live-activity/start`, { env: 'sandbox', token })
    for (const bad of [
      'a'.repeat(63),
      `${'0123456789abcdef'.repeat(13).slice(0, 200)}a`,
      'a'.repeat(201),
      'A'.repeat(64),
      `${'a'.repeat(62)}:x`,
      `${'a'.repeat(63)}g`,
    ]) {
      assert.equal((await put(bad)).status, 400, `ios ${bad.slice(-4)} ${bad.length}`)
      assert.equal((await la(bad)).status, 400, `la ${bad.slice(-4)} ${bad.length}`)
    }
    const max = '0123456789abcdef'.repeat(13).slice(0, 200)
    assert.equal(max.length, 200)
    for (const ok of ['a'.repeat(64), max, iosToken()]) {
      assert.equal((await put(ok)).status, 204)
      assert.equal((await la(ok)).status, 204)
    }
    assert.equal((await put('fcm:abc_DEF-ghi.jk', 'android')).status, 204)
  })
})

test('BE-33 DELETE /v1/devices/{rid}/push deletes only the regular push token, the Live Activity token stays and the quota is returned; only what it registered itself is deleted; 204 even if none', async () => {
  await withApp({}, async (app) => {
    const k = await server(app)
    const other = await server(app)
    const id = rid()
    assert.equal(
      (await signed(app, k, 'PUT', `/v1/devices/${id}`, { platform: 'ios', env: 'sandbox', token: iosToken() })).status,
      204,
    )
    assert.equal(
      (await signed(app, k, 'PUT', `/v1/devices/${id}/live-activity/start`, { env: 'sandbox', token: iosToken() }))
        .status,
      204,
    )
    const tokens = async () => (await dbQuery('SELECT tokens FROM servers WHERE id = $1', [k.id]))[0].tokens
    assert.equal(await tokens(), 2)
    assert.equal((await signed(app, other, 'DELETE', `/v1/devices/${id}/push`)).status, 204)
    assert.equal((await dbQuery('SELECT 1 FROM devices WHERE rid = $1', [id])).length, 1, 'another server cannot delete it')
    assert.equal((await signed(app, k, 'DELETE', `/v1/devices/${id}/push`)).status, 204)
    assert.deepEqual(await dbQuery('SELECT 1 FROM devices WHERE rid = $1', [id]), [])
    assert.equal((await dbQuery('SELECT 1 FROM la_tokens WHERE rid = $1', [id])).length, 1, 'the Live Activity token stays')
    assert.equal(await tokens(), 1)
    assert.equal((await signed(app, k, 'DELETE', `/v1/devices/${id}/push`)).status, 204, '204 even if none')
    assert.equal((await signed(app, k, 'DELETE', `/v1/devices/${id}/push`, { x: 1 })).status, 400)
  })
})
