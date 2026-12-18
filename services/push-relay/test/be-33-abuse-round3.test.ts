// BE-33 abuse protection: the registration endpoint and the gate before signature verification. Basis: README sections 3 and 4.2.
// Points tested:
//   1. Registration endpoint: at most 20 registration requests per second per source (IPv4 address, IPv6 /48) [TBD], blocked before signature verification and database lookup (429 register_rate);
//      the per-day counts per IP and network became "add only if not over": blocked requests write nothing and take no network slot, neighbours can still register; replays do not raise them either.
//   2. In front of all signed endpoints: at most 200 requests per second per source [TBD], blocked before signature verification (429 source_rate), including those that would fail verification;
//      IPv6 by /64 (formerly /48; the /48 layer is in be-33-abuse-round4.test.ts).
//   3. A blocked server using the registration endpoint: the block is checked first, answers 200 status blocked, not counted per second, no nonce recorded.
//   4. Endpoints that take no body do not accept even a literal {}.
//   5. Defaults.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { block, unblock } from '../src/admin.ts'
import type { RelayApp } from '../src/app.ts'
import { LIMITS_DEFAULT, type RelayConfig } from '../src/config.ts'
import { makePool } from '../src/db.ts'
import {
  Clock,
  dbQuery,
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
const counter = async (key: string) =>
  ((await dbQuery<{ count: number }>('SELECT count FROM rate_counters WHERE key = $1', [key]))[0]?.count ?? 0) as number
const nonces = async () => (await dbQuery('SELECT count(*)::int AS n FROM nonces'))[0].n as number
let n = 0
const freshIp = () => `10.${(++n >> 8) & 255}.${n & 255}.1`

test('BE-33 defaults: 200 requests per second and 20 registration requests per source; unapproved servers 30 per second each and 60 per source together', () => {
  assert.equal(LIMITS_DEFAULT.sourceReqPerSec, 200)
  assert.equal(LIMITS_DEFAULT.registerReqPerSec, 20)
  assert.equal(LIMITS_DEFAULT.unapprovedReqPerSec, 30)
  assert.equal(LIMITS_DEFAULT.unapprovedIpReqPerSec, 60)
})

test('BE-33 registration: 500 concurrent from one IP in the same second, only 20 reach signature verification and the database (the rest 429 register_rate); the per-IP and per-network counts only rise to 3; 50 replays do not raise them; a neighbour in the same /24 can still register', async () => {
  await withApp({}, async (app, clock) => {
    const ip = '198.18.7.7'
    const rs = await Promise.all(Array.from({ length: 500 }, () => register(app, makeServerKey(), { ip })))
    assert.equal(rs.filter((r) => r.status === 201).length, 3)
    assert.equal(rs.filter((r) => r.status === 429 && r.body.limit === 'register_ip').length, 17)
    const gate = rs.filter(
      (r) => r.status === 429 && (r.body.limit === 'register_rate' || r.body.limit === 'source_rate'),
    )
    assert.equal(gate.length, 480, 'only 20 passed the gate')
    assert.equal(gate.filter((r) => r.body.limit === 'source_rate').length, 300, 'first pass the 200-per-second-per-source gate')
    assert.ok(gate.every((r) => r.headers['retry-after'] === '1'))
    assert.equal(await counter(`ip-register:${ip}`), 3, 'blocked requests do not add one')
    assert.equal(await counter('net-register:198.18.7.0/24'), 3, 'blocked requests take no network slot')
    // Replay unchanged (same signature headers) 50 times: no further increase
    const k = makeServerKey()
    clock.advance(1000)
    const ts = app.relayNow()
    const first = await register(app, k, { ip, nonce: 'AAAAAAAAAAAAAAAAAAAAAA', ts })
    assert.equal(first.status, 429)
    assert.equal(first.body.limit, 'register_ip')
    for (let i = 0; i < 50; i++) await register(app, k, { ip, nonce: 'AAAAAAAAAAAAAAAAAAAAAA', ts })
    assert.equal(await counter(`ip-register:${ip}`), 3)
    assert.equal(await counter('net-register:198.18.7.0/24'), 3)
    // Neighbour (another address in the same /24): the network used only 3, so it can still register
    clock.advance(1000)
    for (let i = 0; i < 7; i++)
      assert.equal((await register(app, makeServerKey(), { ip: `198.18.7.${20 + i}` })).status, 201)
    assert.equal((await register(app, makeServerKey(), { ip: '198.18.7.50' })).status, 429, 'the network is full at 10 per day')
    assert.equal(await counter('net-register:198.18.7.0/24'), 10)
  })
})

test('BE-33 the registration gate uses IPv6 /48: switching to a different /64 for every request inside one /48, still only 20 reach signature verification in the same second', async () => {
  await withApp({ limits: { registerPerIpDay: 100_000, registerPerNetDay: 100_000 } }, async (app) => {
    const rs = await Promise.all(
      Array.from({ length: 60 }, (_, i) =>
        register(app, makeServerKey(), { ip: `2001:db8:3:${(i + 1).toString(16)}::1` }),
      ),
    )
    assert.equal(rs.filter((r) => r.status === 201).length, 20)
    assert.equal(rs.filter((r) => r.status === 429 && r.body.limit === 'register_rate').length, 40)
  })
})

test('BE-33 in front of all signed endpoints: at most 200 requests per second per source, including those failing verification, blocked before verification (429 source_rate); IPv6 by /64; other sources are unaffected', async () => {
  await withApp({}, async (app, clock) => {
    const k = makeServerKey()
    assert.equal((await register(app, k, { ip: freshIp() })).status, 201)
    clock.advance(1000)
    const other = makeServerKey()
    // Wrong signature (signed with another private key): would all be 401 anyway; switch address inside the same /64
    const rs = await Promise.all(
      Array.from({ length: 300 }, (_, i) =>
        signed(
          app,
          k,
          'POST',
          '/v1/push',
          { device: rid(), kind: 'result' },
          {
            ip: `2001:db8:4:1::${(i + 1).toString(16)}`,
            signer: other.priv,
          },
        ),
      ),
    )
    assert.equal(rs.filter((r) => r.status === 401).length, 200)
    const no = rs.filter((r) => r.status === 429)
    assert.equal(no.length, 100)
    assert.ok(no.every((r) => r.body.limit === 'source_rate' && r.headers['retry-after'] === '1'))
    assert.equal(
      (await signed(app, k, 'POST', '/v1/push', { device: rid(), kind: 'result' }, { ip: '2001:db8:5::1' })).status,
      404,
    )
    assert.equal(
      (
        await app.inject({
          method: 'GET',
          url: '/v1/health',
          headers: { 'x-forwarded-proto': 'https', 'x-forwarded-for': '2001:db8:4:1::9' },
        })
      ).statusCode,
      200,
      'health checks are not counted',
    )
  })
})

test('BE-33 a blocked server using the registration endpoint: the block is checked first, answers 200 status blocked, not counted per second, no nonce recorded', async () => {
  await withApp({}, async (app, clock) => {
    const k: ServerKey = makeServerKey()
    assert.equal((await register(app, k, { ip: freshIp() })).status, 201)
    const db = makePool(testDbUrl())
    try {
      await block(db, k.id)
      clock.advance(1000)
      const before = await nonces()
      // 40 (more than the 30 per second of an unapproved server per server), each from a different source so it does not hit the registration gate
      const rs = await Promise.all(Array.from({ length: 40 }, () => register(app, k, { ip: freshIp() })))
      assert.ok(rs.every((r) => r.status === 200 && r.body.status === 'blocked'))
      assert.equal(await nonces(), before, 'no nonce recorded')
      await unblock(db, k.id)
    } finally {
      await db.end()
    }
    const after = await Promise.all(
      Array.from({ length: 30 }, () =>
        signed(app, k, 'POST', '/v1/push', { device: rid(), kind: 'result' }, { ip: freshIp() }),
      ),
    )
    assert.equal(after.filter((r) => r.status === 404).length, 30, 'registration while blocked took none of the per-second allowance')
  })
})

test('BE-33 an endpoint that takes no body (DELETE) does not accept even a literal {}', async () => {
  await withApp({}, async (app) => {
    const k = makeServerKey()
    assert.equal((await register(app, k, { ip: freshIp() })).status, 201)
    for (const url of [`/v1/devices/${rid()}`, `/v1/devices/${rid()}/push`]) {
      assert.equal((await signed(app, k, 'DELETE', url, '{}')).status, 400, url)
      assert.equal((await signed(app, k, 'DELETE', url)).status, 204, url)
    }
  })
})
