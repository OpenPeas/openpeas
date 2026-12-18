// BE-33, account service side: a server registers itself on first contact with the push relay and can use it at once; unapproved servers get only a small daily quota,
// approved ones at most 10,000 a day; beyond that the relay rate-limits and "notifies that server's admin". The relay does not store admin contact details, so notification can only mean:
// the account service logs one warning with advice in its own log and exposes counts in /metrics.
// Test points:
//   1. At startup the log has this server's id at the relay (self-hosters use it to apply for approval); after registration without approval it reports once "not yet approved, N a day, whom to ask".
//   2. Relay 429 server_daily: reported at most once per UTC day, with the server id and advice (unapproved: apply for approval, with the application address given by the relay);
//      global_daily reports a different sentence; every 429 is counted in /metrics.
//   3. Almost used up (80% or more of today used): reported at most once per UTC day with how many are left; /metrics has how many are left today and today's limit.
//   4. The application address given by the relay is accepted only as an e-mail or an https:// URL; anything else stays out of the log.
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { after, before, test } from 'node:test'
import { AppMetrics } from '../src/metrics/app-metrics.ts'
import { RelayPusher } from '../src/push/relay.ts'
import { Clock, makeApp, resetDb } from './helpers.ts'

const CONTACT = 'relay-approval@example.com'
const DAY = 24 * 3600 * 1000

type Reply = { status: number; body?: unknown }
class Relay {
  register: Reply = { status: 201, body: { status: 'active', approved: false, daily_limit: 200, apply_to: CONTACT } }
  push: Reply = { status: 200, body: { result: 'sent', remaining_today: 150, daily_limit: 200, approved: false } }
  url = ''
  private server = createServer((req: IncomingMessage, res: ServerResponse) => {
    req.resume()
    req.on('end', () => {
      const r =
        req.url === '/v1/servers'
          ? this.register
          : req.url === '/v1/push'
            ? this.push
            : { status: req.method === 'PUT' ? 204 : 404 }
      res.writeHead(r.status, { 'content-type': 'application/json' })
      res.end(r.body === undefined ? '' : JSON.stringify(r.body))
    })
  })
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
function pusher() {
  const lines: string[] = []
  let t = Date.UTC(2026, 10, 12, 9, 0, 0)
  const p = new RelayPusher({ url: relay.url, keyPem: keyPem(), log: (l) => lines.push(l), now: () => t })
  return { p, lines, advance: (ms: number) => (t += ms) }
}
/** Only to produce metrics: the database is unreachable, the broker is connected, and the push is this RelayPusher */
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
  await relay.start()
})
after(async () => {
  await relay.stop()
})

test('BE-33 the startup log has this server\'s id at the push relay; after registration without approval it reports once: how many a day, and whom to ask for 10,000 a day', async () => {
  await resetDb()
  const logs: string[] = []
  const app = await makeApp(new Clock(), {
    pushRelay: { url: relay.url, keyPem: keyPem() },
    logSink: (l) => logs.push(l),
  })
  await app.close()
  assert.ok(
    logs.some((l) => /push relay/.test(l) && /s_[a-f0-9]{24}/.test(l)),
    `the startup log must contain the server id: ${logs.join('')}`,
  )
  const { p, lines } = pusher()
  assert.equal(await p.register(target()), true, 'usable right after registration')
  await p.register(target())
  const notes = lines.filter((l) => l.includes('not yet approved'))
  assert.equal(notes.length, 1, lines.join('\n'))
  assert.ok(notes[0].includes(p.serverId))
  assert.ok(notes[0].includes('200'))
  assert.ok(notes[0].includes(CONTACT))
  assert.ok(notes[0].includes('10,000'))
})

test('BE-33 relay 429 server_daily: reported at most once per UTC day (with server id and application address); global_daily reports a different sentence; every 429 is counted in /metrics', async () => {
  const { p, lines, advance } = pusher()
  relay.push = {
    status: 429,
    body: {
      limit: 'server_daily',
      daily_limit: 200,
      approved: false,
      apply_to: CONTACT,
      resets_at: '2026-11-13T00:00:00.000Z',
      error: { code: 'rate_limited' },
    },
  }
  for (let i = 0; i < 3; i++) {
    assert.equal(await p.send(target(), msg), 'failed')
    advance(2 * 3600 * 1000)
  }
  const used = () => lines.filter((l) => l.includes('used up'))
  assert.equal(used().length, 1, 'reported once a day (not again two hours later)')
  assert.ok(used()[0].includes(p.serverId))
  assert.ok(used()[0].includes(CONTACT))
  assert.ok(used()[0].includes('200 per day'))
  assert.ok(used()[0].includes('approval'))
  advance(DAY)
  await p.send(target(), msg)
  assert.equal(used().length, 2, 'reported again the next day')
  relay.push = { status: 429, body: { limit: 'global_daily', error: { code: 'rate_limited' } } }
  await p.send(target(), msg)
  await p.send(target(), msg)
  assert.equal(lines.filter((l) => l.includes('all servers together')).length, 1)
  const m = await metricsOf(p)
  assert.match(m, /^pp_push_relay_limited_total\{reason="server_daily"\} 4$/m)
  assert.match(m, /^pp_push_relay_limited_total\{reason="global_daily"\} 2$/m)
  assert.match(m, /^# HELP pp_push_relay_limited_total \S/m)
})

test('BE-33 almost used up (80% or more of today used): reported at most once per UTC day with how many are left; /metrics has how many are left today and today\'s limit; not reported below 80%', async () => {
  const { p, lines, advance } = pusher()
  relay.push = { status: 200, body: { result: 'sent', remaining_today: 41, daily_limit: 200, approved: false } }
  assert.equal(await p.send(target(), msg), 'sent')
  assert.equal(lines.filter((l) => l.includes('almost used up')).length, 0, '159 used, below 80%')
  relay.push = {
    status: 200,
    body: { result: 'sent', remaining_today: 40, daily_limit: 200, approved: false, apply_to: CONTACT },
  }
  await p.send(target(), msg)
  relay.push = { status: 200, body: { result: 'sent', remaining_today: 39, daily_limit: 200, approved: false } }
  await p.send(target(), msg)
  const low = () => lines.filter((l) => l.includes('almost used up'))
  assert.equal(low().length, 1)
  assert.ok(low()[0].includes('40 left'))
  assert.ok(low()[0].includes(p.serverId))
  assert.ok(low()[0].includes(CONTACT))
  let m = await metricsOf(p)
  assert.match(m, /^pp_push_relay_daily_remaining 39$/m)
  assert.match(m, /^pp_push_relay_daily_limit 200$/m)
  advance(DAY)
  relay.push = { status: 200, body: { result: 'sent', remaining_today: 2001, daily_limit: 10000, approved: true } }
  await p.send(target(), msg)
  assert.equal(low().length, 1, 'after approval 7999 used, below 80%, not reported')
  m = await metricsOf(p)
  assert.match(m, /^pp_push_relay_daily_remaining 2001$/m)
  assert.match(m, /^pp_push_relay_daily_limit 10000$/m)
  relay.push = { status: 200, body: { result: 'sent', remaining_today: 1500, daily_limit: 10000, approved: true } }
  await p.send(target(), msg)
  assert.equal(low().length, 2, 'a new day reaching 80% reports once more')
  assert.ok(!low()[1].includes('not yet approved'), 'an approved server is no longer told to apply for approval')
})

test('BE-33 the application address given by the relay is accepted only as an e-mail or https:// URL, anything else stays out of the log; without a relay /metrics has none of these items', async () => {
  const { p, lines } = pusher()
  relay.push = {
    status: 429,
    body: {
      limit: 'server_daily',
      daily_limit: 200,
      approved: false,
      apply_to: 'x\nfake log line http://evil',
      error: { code: 'rate_limited' },
    },
  }
  await p.send(target(), msg)
  const all = lines.join('\n')
  assert.ok(!all.includes('fake log line'))
  assert.ok(!all.includes('evil'))
  assert.ok(lines.some((l) => l.includes('used up') && l.includes(p.serverId)))
  const m = await new AppMetrics().render({
    db: {
      query: async () => {
        throw new Error('no db')
      },
    },
    broker: { isConnected: () => true },
    config: {},
    push: {},
    now: Date.now,
  } as never)
  assert.ok(!m.includes('pp_push_relay_'))
  relay.push = { status: 200, body: { result: 'sent', remaining_today: 150, daily_limit: 200, approved: false } }
})

test('BE-33 relay 401 forces registering again: "not yet approved" is also reported only once (once per process)', async () => {
  const { p, lines } = pusher()
  relay.push = { status: 401, body: { error: { code: 'unauthenticated' } } }
  try {
    for (let i = 0; i < 3; i++) assert.equal(await p.send(target(), msg), 'failed')
  } finally {
    relay.push = { status: 200, body: { result: 'sent', remaining_today: 150, daily_limit: 200, approved: false } }
  }
  assert.equal(
    lines.filter((l) => l.includes('not yet approved') && l.includes('Registered at the push relay')).length,
    1,
    lines.join('\n'),
  )
})

test('BE-33 resets_at in a relay response and status in a registration response do not enter the log verbatim: values with newlines or unknown values are not written', async () => {
  const { p, lines } = pusher()
  relay.push = {
    status: 429,
    body: {
      limit: 'server_daily',
      daily_limit: 200,
      approved: true,
      resets_at: '2026-11-13T00:00:00.000Z\nFAKE resets line',
      error: { code: 'rate_limited' },
    },
  }
  await p.send(target(), msg)
  const used = lines.filter((l) => l.includes('used up'))
  assert.equal(used.length, 1)
  assert.ok(!used[0].includes('\n') && !used[0].includes('FAKE') && !used[0].includes('resets line'))
  // Only active and blocked are accepted for status in the registration response
  const reg = relay.register
  relay.register = { status: 200, body: { status: 'active\nFAKE status line', approved: true, daily_limit: 10000 } }
  try {
    const q = pusher()
    await q.p.register(target())
    const all = q.lines.join('\n')
    assert.ok(!all.includes('FAKE') && !all.includes('status line'), all)
    assert.ok(q.lines.some((l) => l.includes('push relay register: status 200')))
  } finally {
    relay.register = reg
    relay.push = { status: 200, body: { result: 'sent', remaining_today: 150, daily_limit: 200, approved: false } }
  }
})
