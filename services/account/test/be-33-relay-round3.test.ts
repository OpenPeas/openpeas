// BE-33, account service side: how each relay response is handled.
// Test points:
//   1. iOS push tokens and Live Activity tokens accept only 64 to 200 lowercase hex digits (same as the relay), otherwise 400 at the account service; Android unchanged.
//   2. The relay says this server is disabled (registration answers blocked, or a request answers 403 forbidden): the log reports once (with advice), after that pushes simply count as failed,
//      without registering again every time or hitting the relay; registers again after 1 hour to see whether it recovered.
//   3. 429 server_rate, ip_rate: retry once after a moment (default 1 second), otherwise count as failed; each kind reported once per UTC day and counted in /metrics.
//   4. 429 token_put, 422 limit_reached (server_tokens, global_tokens): registration counts as failed, no retry; each kind reported once per UTC day and counted in /metrics.
//   5. Telling the relay to delete a token: the relay's own JSON error (has error.code, not 401 or 429) cannot be deleted, so it is crossed out and logged once;
//      401, 429, 5xx, and a 4xx without a JSON error body (from a proxy or WAF) are kept for the next try; deletions still go to the relay while disabled is remembered.
//   6. Extra boundaries: a bad application address (http://, plain text) stays out of the log; by UTC day (reported at 23:30, over again at 00:30 reports again);
//      exactly 80% used after approval (8000) reports almost used up.
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { after, before, test } from 'node:test'
import { AppMetrics } from '../src/metrics/app-metrics.ts'
import { RELAY_BLOCKED_RECHECK_MS, RELAY_RATE_RETRY_MS, RelayPusher } from '../src/push/relay.ts'
import { Clock, dbQuery, deviceRequest, emailLogin, makeApp, phoneFor, resetDb } from './helpers.ts'

type Reply = { status: number; body?: unknown }
type Hit = { method: string; url: string; at: number }
const ACTIVE: Reply = { status: 201, body: { status: 'active', approved: true, daily_limit: 10000 } }
const SENT: Reply = { status: 200, body: { result: 'sent', remaining_today: 9000, daily_limit: 10000, approved: true } }
class Relay {
  hits: Hit[] = []
  handler: (h: Hit) => Reply = (h) => (h.url === '/v1/servers' ? ACTIVE : h.url === '/v1/push' ? SENT : { status: 204 })
  url = ''
  private server = createServer((req: IncomingMessage, res: ServerResponse) => {
    req.resume()
    req.on('end', () => {
      const h = { method: req.method ?? '', url: req.url ?? '', at: Date.now() }
      this.hits.push(h)
      const r = this.handler(h)
      res.writeHead(r.status, { 'content-type': 'application/json' })
      res.end(r.body === undefined ? '' : JSON.stringify(r.body))
    })
  })
  reset() {
    this.hits = []
    this.handler = (h) => (h.url === '/v1/servers' ? ACTIVE : h.url === '/v1/push' ? SENT : { status: 204 })
  }
  of(method: string, url: string) {
    return this.hits.filter(
      (h) => h.method === method && (url.endsWith('*') ? h.url.startsWith(url.slice(0, -1)) : h.url === url),
    )
  }
  async start() {
    await new Promise<void>((ok) => this.server.listen(0, '127.0.0.1', () => ok()))
    this.url = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`
  }
  async stop() {
    this.server.closeAllConnections()
    await new Promise<void>((ok) => this.server.close(() => ok()))
  }
}

const relay = new Relay()
const keyPem = () => generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }) as string
const target = () => ({
  device_id: `d_${randomBytes(12).toString('hex')}`,
  platform: 'ios',
  token: randomBytes(32).toString('hex'),
  env: 'sandbox',
  lang: 'en',
})
const msg = { kind: 'result' as const, args: {}, data: {} }
function pusher(start = Date.UTC(2026, 10, 12, 9, 0, 0)) {
  const lines: string[] = []
  let t = start
  const p = new RelayPusher({
    url: relay.url,
    keyPem: keyPem(),
    log: (l) => lines.push(l),
    now: () => t,
    retryDelayMs: 50,
  })
  return { p, lines, advance: (ms: number) => (t += ms) }
}
async function metricsOf(p: RelayPusher): Promise<string> {
  const ctx = {
    db: {
      query: async () => {
        throw new Error('no db')
      },
    },
    broker: { isConnected: () => true },
    config: {},
    push: p,
    now: Date.now,
  }
  return new AppMetrics().render(ctx as never)
}

before(async () => {
  await resetDb()
  await relay.start()
})
after(async () => {
  await relay.stop()
})

// ---------------------------------------------------------------- 1. Token format

test('BE-33 iOS push tokens and Live Activity tokens accept only 64 to 200 lowercase hex digits (same as the relay), otherwise 400; Android unchanged', async () => {
  const app = await makeApp(new Clock())
  try {
    const a = await emailLogin(app, `be33r3-${randomBytes(4).toString('hex')}@example.com`)
    const phone = await phoneFor(app, a.access)
    const hex = (n: number) => randomBytes(110).toString('hex').slice(0, n)
    const bad = [
      hex(63),
      hex(201),
      hex(64).toUpperCase().replace(/[0-9]/g, 'A'),
      `${hex(62)}:x`,
      `${hex(63)}g`,
      hex(16),
    ]
    for (const token of bad) {
      const r = await deviceRequest(app, phone, 'PUT', '/v1/push-token', { platform: 'ios', token, env: 'sandbox' })
      assert.equal(r.status, 400, `push ${token.length}`)
      const l = await deviceRequest(app, phone, 'PUT', '/v1/live-activity/token', {
        kind: 'start',
        token,
        env: 'sandbox',
        plain: true,
      })
      assert.equal(l.status, 400, `la ${token.length}`)
    }
    for (const n of [64, 200]) {
      assert.equal(
        (await deviceRequest(app, phone, 'PUT', '/v1/push-token', { platform: 'ios', token: hex(n), env: 'sandbox' }))
          .status,
        204,
      )
      assert.equal(
        (
          await deviceRequest(app, phone, 'PUT', '/v1/live-activity/token', {
            kind: 'start',
            token: hex(n),
            env: 'sandbox',
            plain: true,
          })
        ).status,
        204,
      )
    }
    const android = await deviceRequest(app, phone, 'PUT', '/v1/push-token', {
      platform: 'android',
      token: 'fcm:abc_DEF-ghi.jk',
      env: 'fcm',
    })
    assert.equal(android.status, 204)
  } finally {
    await app.close()
  }
})

// ---------------------------------------------------------------- 2. Disabled

test('BE-33 relay says this server is disabled (registration answers blocked): the log reports once, afterwards pushes fail without hitting the relay or registering every time; after 1 hour it registers once more and sends as usual if recovered', async () => {
  relay.reset()
  relay.handler = (h) =>
    h.url === '/v1/servers' ? { status: 200, body: { status: 'blocked', approved: true, daily_limit: 10000 } } : SENT
  assert.equal(RELAY_BLOCKED_RECHECK_MS, 3600_000)
  const { p, lines, advance } = pusher()
  for (let i = 0; i < 4; i++) {
    assert.equal(await p.send(target(), msg), 'failed')
    advance(i < 3 ? 19 * 60_000 : 2 * 60_000) // 0, 19, 38, 57 minutes
  }
  // 59 minutes: under 1 hour, no registering again
  assert.equal(await p.send(target(), msg), 'failed')
  assert.equal(relay.of('POST', '/v1/servers').length, 1, 'not registering again every time')
  assert.equal(relay.of('POST', '/v1/push').length, 0, 'while disabled the relay is not hit')
  const notes = lines.filter((l) => l.includes('disabled'))
  assert.equal(notes.length, 1, lines.join('\n'))
  assert.ok(notes[0].includes(p.serverId) && notes[0].includes('operator'))
  // 61 minutes: register once more, the relay still says disabled: the log does not report again
  advance(2 * 60_000)
  assert.equal(await p.send(target(), msg), 'failed')
  assert.equal(relay.of('POST', '/v1/servers').length, 2, 'registered once more after 1 hour')
  assert.equal(relay.of('POST', '/v1/push').length, 0)
  assert.equal(lines.filter((l) => l.includes('disabled')).length, 1, 'still disabled, not reported again')
  // After another hour: if recovered, send as usual
  advance(61 * 60_000)
  relay.handler = (h) => (h.url === '/v1/servers' ? ACTIVE : SENT)
  assert.equal(await p.send(target(), msg), 'sent')
  assert.equal(relay.of('POST', '/v1/servers').length, 3)
  assert.equal(lines.filter((l) => l.includes('disabled')).length, 1)
})

test('BE-33 relay answers 403 forbidden on a push (disabled after registration): also remembered, pushes within 1 hour fail without hitting the relay', async () => {
  relay.reset()
  relay.handler = (h) => (h.url === '/v1/servers' ? ACTIVE : { status: 403, body: { error: { code: 'forbidden' } } })
  const { p, lines, advance } = pusher()
  assert.equal(await p.send(target(), msg), 'failed')
  assert.equal(await p.send(target(), msg), 'failed')
  assert.equal(relay.of('POST', '/v1/push').length, 1)
  assert.equal(lines.filter((l) => l.includes('disabled')).length, 1)
  // 59 minutes: disabled is still remembered, no registering, no relay hit
  advance(59 * 60_000)
  assert.equal(await p.send(target(), msg), 'failed')
  assert.equal(relay.of('POST', '/v1/servers').length, 1)
  assert.equal(relay.of('POST', '/v1/push').length, 1)
  // 61 minutes: register once more, if recovered send as usual
  advance(2 * 60_000)
  relay.handler = (h) => (h.url === '/v1/servers' ? ACTIVE : SENT)
  assert.equal(await p.send(target(), msg), 'sent')
  assert.equal(relay.of('POST', '/v1/servers').length, 2)
})

// ---------------------------------------------------------------- 3. Per-second limits

test('BE-33 429 server_rate, ip_rate: retry once after a moment (default 1 second), a success counts as delivered, otherwise failed; each kind reported once per UTC day and counted in /metrics', async () => {
  assert.equal(RELAY_RATE_RETRY_MS, 1000)
  relay.reset()
  let n = 0
  let limit = 'server_rate'
  relay.handler = (h) => {
    if (h.url === '/v1/servers') return ACTIVE
    n++
    return n % 2 === 1 ? { status: 429, body: { limit, error: { code: 'rate_limited' } } } : SENT
  }
  const { p, lines } = pusher()
  assert.equal(await p.send(target(), msg), 'sent', 'passed after one retry')
  const pushes = relay.of('POST', '/v1/push')
  assert.equal(pushes.length, 2)
  assert.ok(pushes[1].at - pushes[0].at >= 40, 'retried only after a moment')
  relay.handler = (h) =>
    h.url === '/v1/servers' ? ACTIVE : { status: 429, body: { limit, error: { code: 'rate_limited' } } }
  assert.equal(await p.send(target(), msg), 'failed')
  assert.equal(relay.of('POST', '/v1/push').length, 4, 'retried only once')
  limit = 'ip_rate'
  assert.equal(await p.send(target(), msg), 'failed')
  assert.equal(lines.filter((l) => l.includes('requests per second') && l.includes('server_rate')).length, 1)
  assert.equal(lines.filter((l) => l.includes('requests per second') && l.includes('ip_rate')).length, 1)
  assert.ok(lines.some((l) => l.includes('ip_rate') && l.includes('unapproved')))
  const m = await metricsOf(p)
  assert.match(m, /^pp_push_relay_limited_total\{reason="server_rate"\} 3$/m)
  assert.match(m, /^pp_push_relay_limited_total\{reason="ip_rate"\} 2$/m)
})

// ---------------------------------------------------------------- 4. Token rate and total

test('BE-33 429 token_put, 422 limit_reached (server_tokens, global_tokens): registration counts as failed, no retry; each kind reported once per UTC day and counted in /metrics', async () => {
  relay.reset()
  let reply: Reply = { status: 429, body: { limit: 'token_put', error: { code: 'rate_limited' } } }
  relay.handler = (h) => (h.url === '/v1/servers' ? ACTIVE : reply)
  const { p, lines } = pusher()
  assert.equal(await p.register(target()), false)
  assert.equal(await p.register(target()), false)
  assert.equal(relay.of('PUT', '/v1/devices/*').length, 2, 'no retry')
  reply = { status: 422, body: { limit: 'server_tokens', error: { code: 'limit_reached' } } }
  assert.equal(await p.register(target()), false)
  reply = { status: 422, body: { limit: 'global_tokens', error: { code: 'limit_reached' } } }
  assert.equal(await p.register(target()), false)
  assert.equal(await p.register(target()), false)
  for (const k of ['token_put', 'server_tokens', 'global_tokens'])
    assert.equal(lines.filter((l) => l.includes(k)).length, 1, `${k}：${lines.join('\n')}`)
  const m = await metricsOf(p)
  assert.match(m, /^pp_push_relay_limited_total\{reason="token_put"\} 2$/m)
  assert.match(m, /^pp_push_relay_limited_total\{reason="server_tokens"\} 1$/m)
  assert.match(m, /^pp_push_relay_limited_total\{reason="global_tokens"\} 2$/m)
})

// ---------------------------------------------------------------- 5. Telling the relay to delete tokens

test('BE-33 telling the relay to delete a token: 4xx such as 403 and 404 cannot be deleted, crossed out and logged once; 429 and 5xx are kept for the next try', async () => {
  relay.reset()
  const logs: string[] = []
  const app = await makeApp(new Clock(), {
    pushRelay: { url: relay.url, keyPem: keyPem() },
    logSink: (l) => logs.push(l),
  })
  try {
    await dbQuery('DELETE FROM push_relay_forget')
    const queue = async (id: string) =>
      dbQuery(
        "INSERT INTO push_relay_forget (device_id, queued_at_ms, seq) VALUES ($1, 1, nextval('push_relay_forget_seq'))",
        [id],
      )
    const left = async () =>
      (await dbQuery<{ device_id: string }>('SELECT device_id FROM push_relay_forget')).map((r) => r.device_id).sort()
    for (const [status, keep] of [
      [429, true],
      [500, true],
      [403, false],
      [404, false],
      [400, false],
    ] as const) {
      await dbQuery('DELETE FROM push_relay_forget')
      const id = `d_forget_${status}`
      await queue(id)
      relay.handler = (h) =>
        h.url === '/v1/servers'
          ? ACTIVE
          : h.method === 'DELETE'
            ? { status, body: { error: { code: status === 429 ? 'rate_limited' : 'x' } } }
            : SENT
      await app.drainRelayForget()
      assert.deepEqual(await left(), keep ? [id] : [], `${status}`)
    }
    const notes = logs.filter((l) => l.includes('cannot be deleted'))
    assert.equal(notes.length, 1, `"cannot be deleted" reported only once: ${logs.join('')}`)
  } finally {
    await dbQuery('DELETE FROM push_relay_forget')
    await app.close()
  }
})

// ---------------------------------------------------------------- 6. Boundaries

test('BE-33 a bad application address (http:// URL, plain text) stays out of the log; by UTC day: reported at 23:30, over again at 00:30 reports again; exactly 80% used after approval (8000) reports almost used up', async () => {
  relay.reset()
  let applyTo = 'http://example.com/apply'
  relay.handler = (h) =>
    h.url === '/v1/servers'
      ? ACTIVE
      : {
          status: 429,
          body: {
            limit: 'server_daily',
            daily_limit: 200,
            approved: false,
            apply_to: applyTo,
            error: { code: 'rate_limited' },
          },
        }
  const { p, lines, advance } = pusher(Date.UTC(2026, 10, 12, 23, 30, 0))
  await p.send(target(), msg)
  applyTo = 'please write to someone nice'
  advance(60 * 60_000)
  await p.send(target(), msg)
  const used = lines.filter((l) => l.includes('used up'))
  assert.equal(used.length, 2, 'reported at 23:30, again at 00:30 the next day')
  const all = lines.join('\n')
  assert.ok(!all.includes('http://example.com') && !all.includes('someone nice'), all)
  relay.handler = (h) =>
    h.url === '/v1/servers'
      ? ACTIVE
      : { status: 200, body: { result: 'sent', remaining_today: 2000, daily_limit: 10000, approved: true } }
  await p.send(target(), msg)
  const low = lines.filter((l) => l.includes('almost used up'))
  assert.equal(low.length, 1)
  assert.ok(low[0].includes('2000 left'))
})

test('BE-33 telling the relay to delete a token: 401 and a 4xx without a JSON error body (from a proxy or WAF) are kept for retry; deletions still go to the relay while disabled is remembered (the relay allows disabled servers to delete)', async () => {
  relay.reset()
  const logs: string[] = []
  const app = await makeApp(new Clock(), {
    pushRelay: { url: relay.url, keyPem: keyPem() },
    logSink: (l) => logs.push(l),
  })
  try {
    await dbQuery('DELETE FROM push_relay_forget')
    const id = 'd_forget_keep'
    await dbQuery(
      "INSERT INTO push_relay_forget (device_id, queued_at_ms, seq) VALUES ($1, 1, nextval('push_relay_forget_seq'))",
      [id],
    )
    const left = async () => (await dbQuery('SELECT 1 FROM push_relay_forget WHERE device_id = $1', [id])).length
    for (const reply of [
      { status: 401, body: { error: { code: 'unauthenticated' } } },
      { status: 403 },
      { status: 404, body: '<html>not found</html>' },
      { status: 400, body: { message: 'bad gateway config' } },
    ] as Reply[]) {
      relay.handler = (h) => (h.url === '/v1/servers' ? ACTIVE : h.method === 'DELETE' ? reply : SENT)
      await app.drainRelayForget()
      assert.equal(await left(), 1, `${reply.status} ${JSON.stringify(reply.body)}`)
    }
    // The relay says this server is disabled (registration answers blocked): pushes do not hit the relay, deletions still go (the relay allows disabled servers to delete)
    relay.handler = (h) =>
      h.url === '/v1/servers'
        ? { status: 200, body: { status: 'blocked', approved: true, daily_limit: 10000 } }
        : { status: 204 }
    const app2 = await makeApp(new Clock(), {
      pushRelay: { url: relay.url, keyPem: keyPem() },
      logSink: (l) => logs.push(l),
    })
    try {
      const before = relay.of('DELETE', '/v1/devices/*').length
      await app2.drainRelayForget()
      assert.equal(relay.of('DELETE', '/v1/devices/*').length, before + 1, 'while disabled, deleting a token still hits the relay')
      assert.equal(await left(), 0, 'the relay deleted it, crossed out')
    } finally {
      await app2.close()
    }
    assert.ok(!logs.some((l) => l.includes('cannot be deleted')))
  } finally {
    await dbQuery('DELETE FROM push_relay_forget')
    await app.close()
  }
})

test('BE-33 disabled already remembered and under 1 hour: the same instance still deletes tokens at the relay, and that push_relay_forget row is crossed out', async () => {
  relay.reset()
  relay.handler = (h) =>
    h.url === '/v1/servers'
      ? { status: 200, body: { status: 'blocked', approved: true, daily_limit: 10000 } }
      : h.method === 'DELETE'
        ? { status: 204 }
        : SENT
  const app = await makeApp(new Clock(), { pushRelay: { url: relay.url, keyPem: keyPem() }, logSink: () => {} })
  try {
    await dbQuery('DELETE FROM push_relay_forget')
    const queue = (id: string) =>
      dbQuery(
        "INSERT INTO push_relay_forget (device_id, queued_at_ms, seq) VALUES ($1, 1, nextval('push_relay_forget_seq'))",
        [id],
      )
    // Round 1: registration answers blocked, disabled is remembered (this round also deletes)
    await queue('d_blocked_first')
    await app.drainRelayForget()
    assert.equal(relay.of('POST', '/v1/servers').length, 1)
    const dels = relay.of('DELETE', '/v1/devices/*').length
    assert.equal(dels, 1)
    // Round 2: disabled is already remembered (under 1 hour), same instance deletes a token: no re-registering, still hits the relay to delete, crossed out
    await queue('d_blocked_second')
    await app.drainRelayForget()
    assert.equal(relay.of('POST', '/v1/servers').length, 1, 'no re-registering')
    assert.equal(relay.of('DELETE', '/v1/devices/*').length, dels + 1, 'while disabled is remembered, deleting a token still hits the relay')
    assert.deepEqual(await dbQuery('SELECT device_id FROM push_relay_forget'), [])
  } finally {
    await dbQuery('DELETE FROM push_relay_forget')
    await app.close()
  }
})
