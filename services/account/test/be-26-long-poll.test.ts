// BE-26: each long-poll connection has a timeout, and the number held open per device is capped.
// Long-poll endpoints (the ones with wait): GET /v1/pc-offers/{id} (PC waits to be scanned), GET /v1/access-requests (PC waits for requests and verification),
// GET /v1/access (phone waits for approval and the PC nonce), GET /v1/notices (waits for login alerts).
// Test points:
//   1. However large wait is, the request is held only up to the cap (default 25 seconds; shortened in tests) and then returns.
//   2. More than the cap held at once by one device (LONGPOLL_MAX_PER_DEVICE, default 4): the extras get 429 rate_limited with Retry-After and are not held.
//   3. The cap is per device, counted across the four endpoints together; other devices are unaffected; requests that return immediately (wait=0, content already changed) do not count.
//   4. When a held request returns or the client disconnects, the slot is freed immediately.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { configFromEnv } from '../src/config.ts'
import {
  Clock,
  call,
  claimPc,
  deviceRequest,
  emailLogin,
  makeApp,
  newPcOffer,
  registerPhone,
  resetDb,
  sleep,
} from './helpers.ts'

const clock = new Clock()
const MAX = 2
const WAIT_MS = 1500
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  await resetDb()
  app = await makeApp(clock, { longPollMaxPerDevice: MAX, longPollMaxWaitMs: WAIT_MS })
})
after(async () => {
  await app?.close()
})

const FAR = '999999999999999' // notices cursor: larger than any alert, so the request is held waiting
let n = 0
async function setup() {
  n += 1
  const l = await emailLogin(app, `be26-${n}@example.com`)
  const phone = await registerPhone(app, l.access, `Phone ${n}`)
  const pc = await claimPc(app, l.access, phone, `PC ${n}`)
  return { access: l.access, phone, pc }
}

const phoneNotices = (access: string, wait = 25) =>
  call(app, 'GET', `/v1/notices?after=${FAR}&wait=${wait}`, { token: access })
const pcNotices = (pc: Parameters<typeof deviceRequest>[1]) =>
  deviceRequest(app, pc, 'GET', `/v1/notices?after=${FAR}&wait=25`)
async function pcRequestsWait(pc: Parameters<typeof deviceRequest>[1]) {
  const v = await deviceRequest(app, pc, 'GET', '/v1/access-requests?wait=0')
  assert.equal(v.status, 200)
  return deviceRequest(app, pc, 'GET', `/v1/access-requests?wait=25&since=${v.body.version}`)
}
async function phoneAccessWait(access: string) {
  const v = await call(app, 'GET', '/v1/access', { token: access })
  assert.equal(v.status, 200)
  return call(app, 'GET', `/v1/access?wait=25&since=${v.body.version}`, { token: access })
}

type Res = { status: number; body?: { error?: { code?: string } }; headers: Record<string, unknown> }
function assertTooMany(r: Res, what: string) {
  assert.equal(r.status, 429, `${what}: exceeding the per-device long-poll cap must be 429`)
  assert.equal(r.body?.error?.code, 'rate_limited')
  assert.match(String(r.headers['retry-after'] ?? ''), /^[1-9]\d*$/, '429 must carry Retry-After (seconds)')
  assert.equal(r.headers['ratelimit-limit'], undefined, 'no RateLimit-* headers')
}

// Send the held requests first and wait until they are really held (slot acquired) before sending the next
async function hang<T>(...ps: Promise<T>[]): Promise<Promise<T>[]> {
  await sleep(300)
  return ps
}

test('BE-26 each connection has a timeout: however large wait is, it is held only up to the cap', async () => {
  const s = await setup()
  const t0 = Date.now()
  const r = await call(app, 'GET', `/v1/notices?after=${FAR}&wait=999`, { token: s.access })
  const took = Date.now() - t0
  assert.equal(r.status, 200)
  assert.deepEqual(r.body.notices, [])
  assert.ok(took >= WAIT_MS - 300 && took < WAIT_MS + 1500, `should be held about ${WAIT_MS} ms, was ${took}`)
})

test('BE-26 check: by default each connection is held at most 25 seconds and each device at most 4 at once', async () => {
  const lp = (await import('../src/longpoll.ts')) as Record<string, unknown>
  assert.equal(lp.LONG_POLL_MAX_WAIT_MS, 25_000)
  const env: NodeJS.ProcessEnv = { ...process.env, RELAY_PUBLIC_URL: 'wss://relay.couchship.test/mqtt' }
  delete env.LONGPOLL_MAX_PER_DEVICE
  assert.equal(configFromEnv(env).longPollMaxPerDevice, 4)
  assert.equal(configFromEnv({ ...env, LONGPOLL_MAX_PER_DEVICE: '10' }).longPollMaxPerDevice, 10)
  for (const bad of ['0', '-1', 'x', '1.5', '101']) {
    assert.throws(
      () => configFromEnv({ ...env, LONGPOLL_MAX_PER_DEVICE: bad }),
      Error,
      `LONGPOLL_MAX_PER_DEVICE=${bad} must refuse to start`,
    )
  }
})

test('BE-26 more than the cap held at once by one phone: the extras get 429 and are not held', async () => {
  const s = await setup()
  const held = await hang(phoneNotices(s.access), phoneNotices(s.access))
  const t0 = Date.now()
  const third = await phoneNotices(s.access)
  assert.ok(Date.now() - t0 < 1000, 'the excess must return at once, not be held')
  assertTooMany(third, '3rd GET /v1/notices')
  for (const r of await Promise.all(held)) assert.equal(r.status, 200, 'the ones held earlier return as usual')
})

test('BE-26 the cap is per device, counted across the long-poll endpoints together (phone: notices + access)', async () => {
  const s = await setup()
  const held = await hang(phoneNotices(s.access), phoneAccessWait(s.access))
  assertTooMany(await phoneAccessWait(s.access), 'phone 3rd long poll (access)')
  assertTooMany(await phoneNotices(s.access), 'phone 3rd long poll (notices)')
  for (const r of await Promise.all(held)) assert.equal(r.status, 200)
})

test('BE-26 same for the PC (access-requests + notices), other devices are unaffected', async () => {
  const s = await setup()
  const other = await setup() // create it first: everything below must finish within the 1.5 seconds the PC is held
  const held = await hang(pcRequestsWait(s.pc), pcNotices(s.pc))
  assertTooMany(await pcRequestsWait(s.pc), 'PC 3rd long poll (access-requests)')
  assertTooMany(await pcNotices(s.pc), 'PC 3rd long poll (notices)')
  // The phone in the same account and a device of another account are held as usual; this PC is still full at that time
  const othersP = Promise.all([phoneNotices(s.access), pcNotices(other.pc), phoneNotices(other.access)])
  await sleep(300)
  assertTooMany(await pcNotices(s.pc), 'while other devices are held, this PC is still full')
  for (const r of await othersP) assert.equal(r.status, 200, 'other devices are not affected by this PC\'s cap')
  for (const r of await Promise.all(held)) assert.equal(r.status, 200)
})

test('BE-26 the PC watching the code (GET /v1/pc-offers/{id}?wait=) counts too', async () => {
  const pc = await newPcOffer(app, 'PC not yet scanned')
  const url = `/v1/pc-offers/${pc.offer.offer_id}?wait=25`
  const held = await hang(deviceRequest(app, pc, 'GET', url), deviceRequest(app, pc, 'GET', url))
  assertTooMany(await deviceRequest(app, pc, 'GET', url), '3rd code watch')
  for (const r of await Promise.all(held)) {
    assert.equal(r.status, 200)
    assert.equal(r.body.status, 'open')
  }
})

test('BE-26 requests that return immediately take no slot: once full, wait=0 and no since still return 200', async () => {
  const s = await setup()
  const held = await hang(phoneNotices(s.access), phoneNotices(s.access))
  const t0 = Date.now()
  assert.equal((await phoneNotices(s.access, 0)).status, 200, 'wait=0 is not a long poll')
  assert.equal((await call(app, 'GET', '/v1/access', { token: s.access })).status, 200, 'without since it returns immediately')
  assert.ok(Date.now() - t0 < 1000)
  for (const r of await Promise.all(held)) assert.equal(r.status, 200)
})

test('BE-26 when held requests return, the slots come back', async () => {
  const s = await setup()
  await Promise.all([phoneNotices(s.access), phoneNotices(s.access)])
  const again = await Promise.all([phoneNotices(s.access), phoneNotices(s.access)])
  for (const r of again) assert.equal(r.status, 200, 'after the earlier ones return, the cap can be filled again')
})

test('BE-26 when the client disconnects, the slot comes back at once (no waiting for the timeout)', async () => {
  const solo = await makeApp(clock, { longPollMaxPerDevice: 1, longPollMaxWaitMs: 4000 })
  try {
    const s = await (async () => {
      const l = await emailLogin(solo, 'be26-abort@example.com')
      await registerPhone(solo, l.access, 'Offline phone')
      return l
    })()
    await solo.listen({ port: 0, host: '127.0.0.1' })
    const port = (solo.server.address() as { port: number }).port
    const get = (signal?: AbortSignal) =>
      fetch(`http://127.0.0.1:${port}/v1/notices?after=${FAR}&wait=25`, {
        headers: { authorization: `Bearer ${s.access}`, 'x-forwarded-proto': 'https' },
        signal,
      })
    const ac = new AbortController()
    const first = get(ac.signal).catch(() => 'aborted')
    await sleep(300)
    ac.abort()
    assert.equal(await first, 'aborted')
    await sleep(600)
    const t0 = Date.now()
    const second = await get()
    assert.equal(second.status, 200, 'the disconnected slot must be returned, the new connection can be held')
    assert.ok(Date.now() - t0 > 2000, 'the new one is really held')
  } finally {
    await solo.close()
  }
})
