// BE-63: metrics in Prometheus format: liveness, online PC count, error rate, latency, rate-limit and permission-denied
// counts, email-code failure counts; the metrics contain no emails, tokens or content.
// What is tested:
//   1. /metrics on the internal port is Prometheus text format, every family has HELP and TYPE, and the required ones exist.
//   2. Request counts and latency are recorded by route template (/v1/pairings/:id), not the actual path; unknown paths are recorded as unmatched.
//   3. Rate limiting (429), permission denials (401, 403) and wrong email codes each increment their counters.
//   4. Online PC count: a PC that called the API with a device signature counts as online.
//   5. The metrics contain no emails, tokens, device ids, IPs or codes; label names are a fixed set, and label values are fixed enums or registered route templates.
//   6. /metrics and /healthz are not on the public interface (the public port returns 404); the internal port listens on localhost only by default.
//   7. /healthz: returns 200 when both the database and the broker are reachable.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  Clock,
  call,
  dbQuery,
  deviceCredentials,
  deviceRequest,
  emailSignup,
  lastEmailCode,
  makeApp,
  phoneFor,
  registerPc,
  resetDb,
  signWith,
  TEST_PASSWORD,
  testEnv,
} from './helpers.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const clock = new Clock()
const routes = new Set<string>()
let app: Awaited<ReturnType<typeof makeApp>>
let internal: { url: string; close(): Promise<void> }
let INTERNAL_MOD: typeof import('../src/metrics/internal-server.ts')
let LISTEN_MOD: typeof import('../src/listen-host.ts')

// Sensitive values used in the tests; at the end we check that none of them appears in the metrics
const secrets: string[] = []
const FAKE_IP = '203.0.113.77'
const FAKE_IP6 = '2001:db8:77::1234'

before(async () => {
  await resetDb()
  app = await makeApp(clock, {}, { onRoute: (r) => routes.add(r.url) })
  await app.ready()
  INTERNAL_MOD = await import('../src/metrics/internal-server.ts')
  LISTEN_MOD = await import('../src/listen-host.ts')
  internal = await INTERNAL_MOD.startInternalServer(app, { host: '127.0.0.1', port: 0 })
})

after(async () => {
  await internal?.close()
  await app?.close()
})

interface Sample {
  name: string
  labels: Record<string, string>
  value: number
}

async function scrape(): Promise<{ text: string; type: string; samples: Sample[] }> {
  const res = await fetch(`${internal.url}/metrics`)
  assert.equal(res.status, 200)
  const text = await res.text()
  const samples: Sample[] = []
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue
    const m = line.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{(.*)\})? (\S+)$/)
    assert.ok(m, `not a line of Prometheus text format: ${line}`)
    const labels: Record<string, string> = {}
    if (m[2]) {
      for (const lm of m[2].matchAll(/([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g)) labels[lm[1]] = lm[2]
    }
    samples.push({ name: m[1], labels, value: Number(m[3]) })
  }
  return { text, type: res.headers.get('content-type') ?? '', samples }
}

const sum = (s: Sample[], name: string, match: Record<string, string> = {}) =>
  s
    .filter((x) => x.name === name && Object.entries(match).every(([k, v]) => x.labels[k] === v))
    .reduce((a, x) => a + x.value, 0)

const FAMILIES: Record<string, string> = {
  pp_up: 'gauge',
  pp_dependency_up: 'gauge',
  pp_online_pcs: 'gauge',
  pp_http_requests_total: 'counter',
  pp_http_request_duration_seconds: 'histogram',
  pp_http_rate_limited_total: 'counter',
  pp_http_denied_total: 'counter',
  pp_email_code_failures_total: 'counter',
  pp_db_wal_archive_failed_total: 'counter',
  pp_db_wal_archive_last_success_timestamp_seconds: 'gauge',
  pp_backup_last_full_success_timestamp_seconds: 'gauge',
  pp_backup_last_expire_success_timestamp_seconds: 'gauge',
  process_start_time_seconds: 'gauge',
  pp_peer_outbox_items: 'gauge',
  pp_job_failures_total: 'counter',
  pp_id_claim_surge_total: 'counter',
}

test('BE-63 /metrics on the internal port is Prometheus text format and has the required families', async () => {
  const { text, type, samples } = await scrape()
  assert.match(type, /^text\/plain; version=0\.0\.4/)
  for (const [name, kind] of Object.entries(FAMILIES)) {
    assert.match(text, new RegExp(`^# HELP ${name} \\S`, 'm'), `${name} is missing HELP`)
    assert.match(text, new RegExp(`^# TYPE ${name} ${kind}$`, 'm'), `TYPE of ${name} should be ${kind}`)
  }
  assert.equal(sum(samples, 'pp_up'), 1, 'alive')
  assert.equal(sum(samples, 'pp_dependency_up', { dependency: 'database' }), 1, 'database reachable')
  assert.equal(sum(samples, 'pp_dependency_up', { dependency: 'broker' }), 1, 'broker reachable')
})

test('BE-63 metrics behind the three unified-ID alerts: scheduled-job failures by kind, sudden ID-claim surges, and the outbound queue length', async () => {
  const { jobFailed, idClaimSurges } = await import('../src/metrics/jobs.ts')
  const before = await scrape()
  jobFailed('sweepIds')
  jobFailed('probeRecoveries')
  idClaimSurges.inc()
  const after = await scrape()
  assert.equal(sum(after.samples, 'pp_job_failures_total', { kind: 'sweepIds' }) - sum(before.samples, 'pp_job_failures_total', { kind: 'sweepIds' }), 1)
  assert.equal(sum(after.samples, 'pp_job_failures_total', { kind: 'probeRecoveries' }) - sum(before.samples, 'pp_job_failures_total', { kind: 'probeRecoveries' }), 1)
  assert.equal(sum(after.samples, 'pp_id_claim_surge_total') - sum(before.samples, 'pp_id_claim_surge_total'), 1)
  assert.ok(after.samples.some((x) => x.name === 'pp_peer_outbox_items'), 'queue length is reported while the database is reachable')
})

test('BE-63 request counts and latency are recorded by route template, not the actual path; unknown paths are recorded as unmatched', async () => {
  const id = `d_${randomBytes(12).toString('hex')}`
  const r = await call(app, 'DELETE', `/v1/devices/${id}`)
  assert.equal(r.status, 401, 'not logged in')
  const nf = await call(app, 'GET', `/v1/no-such-path-${id}`)
  assert.equal(nf.status, 404)
  const { text, samples } = await scrape()
  assert.ok(!text.includes(id), 'the id from the actual path must not appear in the metrics')
  const route = '/v1/devices/:id'
  assert.ok(routes.has(route), 'the /v1/devices/:id route exists')
  assert.ok(
    sum(samples, 'pp_http_requests_total', { method: 'DELETE', route, status: '401' }) >= 1,
    '401 recorded by route template',
  )
  assert.ok(
    sum(samples, 'pp_http_requests_total', { route: 'unmatched', status: '404' }) >= 1,
    'unknown path recorded as unmatched',
  )
  assert.ok(sum(samples, 'pp_http_request_duration_seconds_count', { route }) >= 1, 'latency is also recorded by template')
  assert.ok(
    samples.some((s) => s.name === 'pp_http_request_duration_seconds_bucket' && s.labels.le === '+Inf'),
    'latency is a histogram with a +Inf bucket',
  )
})

test('BE-63 rate limiting (429), permission denials (401, 403) and wrong email codes are counted separately', async () => {
  const before = (await scrape()).samples
  const email = `metrics-${Date.now()}@couchship.test`
  secrets.push(email)
  const headers = { 'x-forwarded-for': FAKE_IP }
  const s1 = await call(app, 'POST', '/v1/auth/email/start', { body: { email }, headers })
  assert.equal(s1.status, 202)
  // the same email asks again within 60 seconds: 429
  const s2 = await call(app, 'POST', '/v1/auth/email/start', { body: { email }, headers })
  assert.equal(s2.status, 429)
  const code = lastEmailCode(email)
  secrets.push(code, s1.body.challenge_id)
  const wrong = code === '000000' ? '111111' : '000000'
  const v = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: s1.body.challenge_id, code: wrong, password: 'pp-metrics-password-1' },
    headers,
  })
  assert.equal(v.status, 401)
  assert.equal(v.body.error.code, 'invalid_code')
  const noToken = await call(app, 'GET', '/v1/devices')
  assert.equal(noToken.status, 401)
  const after = (await scrape()).samples
  assert.equal(sum(after, 'pp_http_rate_limited_total') - sum(before, 'pp_http_rate_limited_total'), 1, 'rate limiting counted once')
  assert.ok(sum(after, 'pp_http_rate_limited_total', { route: '/v1/auth/email/start' }) >= 1, 'rate limiting recorded by route template')
  assert.equal(
    sum(after, 'pp_email_code_failures_total') - sum(before, 'pp_email_code_failures_total'),
    1,
    'wrong email code counted once',
  )
  assert.ok(sum(after, 'pp_email_code_failures_total', { reason: 'invalid_code' }) >= 1)
  assert.equal(
    sum(after, 'pp_http_denied_total') - sum(before, 'pp_http_denied_total'),
    2,
    'exactly two permission denials: the 401 without a token and the 401 for a wrong code (the rate-limit 429 does not count)',
  )
  assert.equal(
    sum(after, 'pp_http_denied_total', { route: '/v1/auth/email/verify', status: '401', code: 'invalid_code' }) -
      sum(before, 'pp_http_denied_total', { route: '/v1/auth/email/verify', status: '401', code: 'invalid_code' }),
    1,
  )
  assert.ok(sum(after, 'pp_http_denied_total', { status: '401', code: 'unauthenticated' }) >= 1)
})

test('BE-63 403 also counts as a permission denial, with its error code', async () => {
  const email = `metrics-403-${Date.now()}@couchship.test`
  const s = await emailSignup(app, email)
  secrets.push(email, s.access, s.refresh, s.accountId, TEST_PASSWORD)
  const before = sum((await scrape()).samples, 'pp_http_denied_total', { status: '403', code: 'reauth_required' })
  // deleting the account more than 5 minutes after login: 403 reauth_required
  clock.advance(6 * 60_000)
  const r = await call(app, 'POST', '/v1/account/delete', { token: s.access, body: { confirm: 'DELETE' } })
  assert.equal(r.status, 403, r.raw)
  assert.equal(r.body.error.code, 'reauth_required')
  const after = sum((await scrape()).samples, 'pp_http_denied_total', { status: '403', code: 'reauth_required' })
  assert.equal(after, before + 1)
})

test('BE-63 online PC count: a PC that called the API with a device signature counts as online', async () => {
  const before = sum((await scrape()).samples, 'pp_online_pcs')
  const email = `metrics-pc-${Date.now()}@couchship.test`
  const s = await emailSignup(app, email)
  secrets.push(email, s.access, s.refresh, s.accountId)
  const pc = await registerPc(app, s.access)
  secrets.push(pc.id, pc.offerId)
  secrets.push(pc.keys.signPub, pc.keys.agreePub)
  const r = await deviceRequest(app, pc, 'GET', '/v1/access-requests')
  assert.equal(r.status, 200, r.raw)
  const after = sum((await scrape()).samples, 'pp_online_pcs')
  assert.equal(after, before + 1, 'one more online PC')
  // Control: a phone that just fetched credentials (last_seen_ms is updated too) does not count; neither does a disabled PC that just called the API
  const phone = await phoneFor(app, s.access)
  await deviceCredentials(app, phone)
  const seen = await dbQuery<{ n: string }>('SELECT last_seen_ms AS n FROM devices WHERE id = $1', [phone.id])
  assert.equal(Number(seen[0].n), clock.now(), 'the phone\'s last_seen_ms was indeed updated')
  const off = await registerPc(app, s.access, 'disabled-pc')
  await dbQuery("UPDATE devices SET status = 'disabled', last_seen_ms = $2 WHERE id = $1", [off.id, clock.now()])
  secrets.push(phone.id, off.id)
  assert.equal(sum((await scrape()).samples, 'pp_online_pcs'), before + 1, 'neither the phone nor the disabled PC counts as an online PC')
  // Call once more with a signature, nonce and an IPv6 X-Forwarded-For (the signature is wrong, 401); later we check none of these values appear in the metrics
  const sig = signWith(pc.keys.signPriv, `pp-metrics-probe-${Date.now()}`)
  const nonce = Buffer.from(`nonce-${Date.now()}`).toString('base64')
  secrets.push(sig, nonce)
  const bad = await call(app, 'GET', '/v1/access-requests', {
    headers: { 'x-device-id': pc.id, 'x-nonce': nonce, 'x-signature': sig, 'x-forwarded-for': FAKE_IP6 },
  })
  assert.equal(bad.status, 401)
  // Online = called within the last 90 seconds (ONLINE_WINDOW_MS, access/service.ts): 89.999 seconds still counts, exactly 90 does not
  clock.advance(89_999)
  assert.equal(sum((await scrape()).samples, 'pp_online_pcs'), before + 1, '89.999 seconds still counts as online')
  clock.advance(1)
  assert.equal(sum((await scrape()).samples, 'pp_online_pcs'), before, 'exactly 90 seconds does not count as online')
})

const LABELS: Record<string, RegExp> = {
  method: /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|OTHER)$/,
  status: /^[1-5]\d\d$/,
  code: /^[a-z_]+$/,
  reason: /^(invalid_code|expired)$/,
  dependency: /^(database|broker)$/,
  kind: /^(normal|longpoll|sweepIds|sweepRecoveries|probeRecoveries)$/, // the last three are scheduled-job failures (metrics/jobs.ts)
  le: /^(\+Inf|\d+(\.\d+)?)$/,
}

test('BE-63 the metrics contain no emails, tokens, device ids, IPs or codes; only a fixed set of labels', async () => {
  assert.ok(secrets.length >= 8, 'the earlier tests collected values to check')
  const { text, samples } = await scrape()
  for (const v of [...secrets, FAKE_IP, FAKE_IP6])
    assert.ok(!text.includes(v), `the metrics contain a value that must not be there: ${v.slice(0, 6)}…`)
  assert.ok(!/@/.test(text), 'the metrics must not contain emails')
  assert.ok(!/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(text), 'the metrics must not contain IPv4 addresses')
  assert.ok(!/\b[0-9a-f]{1,4}(:[0-9a-f]{0,4}){2,7}\b/i.test(text), 'the metrics must not contain IPv6 addresses')
  // Only these registered families; before adding one, make sure it holds no sensitive values
  const families = [...text.matchAll(/^# TYPE (\S+) /gm)].map((m) => m[1]).sort()
  assert.deepEqual(families, [...Object.keys(FAMILIES), 'process_resident_memory_bytes'].sort())
  for (const s of samples) {
    for (const [k, v] of Object.entries(s.labels)) {
      if (k === 'route') {
        assert.ok(v === 'unmatched' || routes.has(v), `the route label must be a registered route template: ${v}`)
        continue
      }
      assert.ok(LABELS[k], `unregistered label name: ${k} (${s.name})`)
      assert.match(v, LABELS[k], `value of ${k} is outside the allowed range: ${v}`)
    }
  }
})

test('BE-63 /metrics and /healthz are not on the public interface; the internal port listens on localhost only by default', async () => {
  for (const p of ['/metrics', '/healthz']) {
    const r = await call(app, 'GET', p)
    assert.equal(r.status, 404, `${p} must not exist on the public port`)
  }
  const server = readFileSync(path.join(ROOT, 'src/server.ts'), 'utf8')
  assert.match(server, /listenHostFrom\(process\.env\.METRICS_HOST\)/, 'the internal port listens on localhost only when not configured (or empty)')
  const { listenHostFrom } = await import('../src/listen-host.ts')
  for (const v of [undefined, '', '   ']) assert.equal(listenHostFrom(v), '127.0.0.1', JSON.stringify(v))
  assert.equal(listenHostFrom('0.0.0.0'), '0.0.0.0')
  assert.equal(listenHostFrom(' 10.0.0.5 '), '10.0.0.5')
  assert.match(server, /startInternalServer\(/, 'server.ts must start the internal port')
})

test('BE-63 database unreachable: /healthz returns 503, pp_dependency_up{database} is 0, and the online PC count is not reported', async () => {
  const broken = await makeApp(clock, { databaseUrl: 'postgres://pp@127.0.0.1:1/pp_nowhere' })
  const srv = await (await import('../src/metrics/internal-server.ts')).startInternalServer(broken, {
    host: '127.0.0.1',
    port: 0,
  })
  try {
    const h = await fetch(`${srv.url}/healthz`)
    assert.equal(h.status, 503)
    assert.deepEqual(await h.json(), { status: 'unavailable' })
    const text = await (await fetch(`${srv.url}/metrics`)).text()
    assert.match(text, /^pp_up 1$/m, 'the process is alive')
    assert.match(text, /^pp_dependency_up\{dependency="database"\} 0$/m)
    assert.match(text, /^pp_dependency_up\{dependency="broker"\} 1$/m)
    assert.doesNotMatch(text, /^pp_online_pcs \d/m, 'the online PC count is not reported when the database is unreachable (not 0, to avoid implying everyone is offline)')
    // A public endpoint really returns 500 (one that queries the database): the request count records status="500", code="internal"
    const r = await call(broken, 'POST', '/v1/auth/password/check', { body: { password: 'pp-metrics-password-1' } })
    assert.equal(r.status, 500)
    assert.equal(r.body.error.code, 'internal')
    const after = await (await fetch(`${srv.url}/metrics`)).text()
    assert.match(
      after,
      /^pp_http_requests_total\{code="internal",method="POST",route="\/v1\/auth\/password\/check",status="500"\} 1$/m,
    )
  } finally {
    await srv.close()
    await broken.close()
  }
})

// TCP forwarder for tests: the account service reaches the broker through it, so cutting it is like cutting the broker link (the real broker is untouched, other tests keep working)
async function tcpProxy(target: URL) {
  const socks = new Set<net.Socket>()
  let server: net.Server
  let port = 0
  const start = () =>
    new Promise<void>((resolve) => {
      server = net.createServer((c) => {
        const up = net.connect(Number(target.port), target.hostname)
        socks.add(c)
        socks.add(up)
        const done = () => {
          c.destroy()
          up.destroy()
          socks.delete(c)
          socks.delete(up)
        }
        c.pipe(up)
        up.pipe(c)
        for (const x of [c, up]) {
          x.on('error', done)
          x.on('close', done)
        }
      })
      server.listen(port, '127.0.0.1', () => {
        port = (server.address() as net.AddressInfo).port
        resolve()
      })
    })
  await start()
  return {
    url: () => `mqtt://127.0.0.1:${port}`,
    cut: () =>
      new Promise<void>((resolve) => {
        for (const x of socks) x.destroy()
        server.close(() => resolve())
      }),
    resume: start,
  }
}

const waitUntil = async (what: string, check: () => Promise<boolean>, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (await check()) return
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`did not happen within ${ms / 1000} seconds: ${what}`)
}

test('BE-63 broker down: /healthz returns 503 and pp_dependency_up{broker} is 0; when reconnected it recovers to 200 by itself', async () => {
  const proxy = await tcpProxy(new URL(testEnv().BROKER_URL as string))
  const viaProxy = await makeApp(clock, { brokerUrl: proxy.url() })
  const srv = await (await import('../src/metrics/internal-server.ts')).startInternalServer(viaProxy, {
    host: '127.0.0.1',
    port: 0,
  })
  const health = async () => (await fetch(`${srv.url}/healthz`)).status
  const metrics = async () => (await fetch(`${srv.url}/metrics`)).text()
  try {
    assert.equal(await health(), 200)
    assert.match(await metrics(), /^pp_dependency_up\{dependency="broker"\} 1$/m)
    await proxy.cut()
    await waitUntil('/healthz becomes 503 after the broker disconnects', async () => (await health()) === 503)
    const text = await metrics()
    assert.match(text, /^pp_dependency_up\{dependency="broker"\} 0$/m)
    assert.match(text, /^pp_dependency_up\{dependency="database"\} 1$/m, 'database unaffected')
    assert.match(text, /^pp_up 1$/m)
    await proxy.resume()
    await waitUntil('/healthz returns to 200 after the broker reconnects', async () => (await health()) === 200)
    assert.match(await metrics(), /^pp_dependency_up\{dependency="broker"\} 1$/m)
  } finally {
    await srv.close()
    await viaProxy.close()
    await proxy.cut().catch(() => {})
  }
})

test('BE-63 submitting a code after the wrong-attempt limit is used up is recorded as expired', async () => {
  const before = sum((await scrape()).samples, 'pp_email_code_failures_total', { reason: 'expired' })
  const email = `metrics-exp-${Date.now()}@couchship.test`
  secrets.push(email)
  const st = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  assert.equal(st.status, 202)
  const code = lastEmailCode(email)
  secrets.push(code, st.body.challenge_id)
  const wrong = code === '000000' ? '111111' : '000000'
  const statuses: number[] = []
  for (let i = 0; i < 6; i++) {
    const v = await call(app, 'POST', '/v1/auth/email/verify', {
      body: { challenge_id: st.body.challenge_id, code: wrong, password: 'pp-metrics-password-1' },
    })
    statuses.push(v.status)
  }
  assert.deepEqual(statuses, [401, 401, 401, 401, 401, 410], 'invalidated after 5 wrong attempts (410 expired)')
  const after = sum((await scrape()).samples, 'pp_email_code_failures_total', { reason: 'expired' })
  assert.equal(after, before + 1)
})

test('BE-63 only invalid_code and expired on the code-submit route count as email-code failures; the same error codes on other routes do not', async () => {
  const { AppMetrics } = await import('../src/metrics/app-metrics.ts')
  const m = new AppMetrics()
  const fake = (url: string, status: number) => {
    const req = { routeOptions: { url }, is404: false, method: 'POST', query: {} }
    const reply = { statusCode: status, elapsedTime: 3, request: req }
    return { req, reply }
  }
  const count = () =>
    [...m.codeFailures.render().matchAll(/^pp_email_code_failures_total\{[^}]*\} (\d+)$/gm)].reduce(
      (a, x) => a + Number(x[1]),
      0,
    )
  for (const [url, code] of [
    ['/v1/auth/email/login', 'invalid_code'],
    ['/v1/auth/password', 'invalid_code'],
    ['/v1/devices/:id', 'expired'],
  ] as const) {
    const { req, reply } = fake(url, 401)
    m.noteError(req as never, code)
    m.onResponse(req as never, reply as never)
  }
  assert.equal(count(), 0, 'other routes do not count')
  const { req, reply } = fake('/v1/auth/email/verify', 401)
  m.noteError(req as never, 'invalid_code')
  m.onResponse(req as never, reply as never)
  assert.equal(count(), 1, 'control: the code-submit route counts')
})

test('BE-63 the code in request counts equals the error code returned to the client: not_found for unknown paths, invalid_request for HTTPS-only rejections', async () => {
  const before = (await scrape()).samples
  const nf = await call(app, 'GET', `/v1/no-such-path-${Date.now()}`)
  assert.equal(nf.status, 404)
  assert.equal(nf.body.error.code, 'not_found')
  // without X-Forwarded-Proto: https (the direct peer is a trusted proxy saying it is not https): 400 invalid_request
  const plain = await call(app, 'GET', '/v1/server-config', { headers: { 'x-forwarded-proto': 'http' } })
  assert.equal(plain.status, 400)
  assert.equal(plain.body.error.code, 'invalid_request')
  const after = (await scrape()).samples
  const d = (labels: Record<string, string>) =>
    sum(after, 'pp_http_requests_total', labels) - sum(before, 'pp_http_requests_total', labels)
  assert.equal(d({ route: 'unmatched', status: '404', code: 'not_found' }), 1)
  assert.equal(d({ route: '/v1/server-config', status: '400', code: 'invalid_request' }), 1)
  assert.equal(d({ code: 'other' }), 0, 'nothing fell into the catch-all other')
})

test('BE-63 PORT: unset or empty means 8080, a bad value fails startup (before connecting to the database)', () => {
  const { listenPortFrom } = LISTEN_MOD
  for (const v of [undefined, '', '  ']) assert.equal(listenPortFrom('PORT', v, 8080), 8080, JSON.stringify(v))
  assert.equal(listenPortFrom('PORT', '9000', 8080), 9000)
  for (const bad of ['abc', '0', '65536', '-1', '80x', '1.5']) {
    assert.throws(() => listenPortFrom('PORT', bad, 8080), /PORT must be an integer from 1 to 65535/, bad)
  }
  const r = spawnSync(process.execPath, ['src/server.ts'], {
    cwd: ROOT,
    env: { PATH: process.env.PATH, PORT: 'abc' },
    encoding: 'utf8',
    timeout: 15000,
  })
  assert.notEqual(r.status, 0)
  assert.match(r.stderr, /PORT must be an integer from 1 to 65535/)
  assert.doesNotMatch(r.stderr, /Missing environment variable/, 'the port is checked first, without waiting for the rest of the config')
})

test('BE-63 long-poll requests that hang with wait are recorded as kind=longpoll (alerts only look at normal)', async () => {
  const s = await emailSignup(app, `metrics-lp-${Date.now()}@couchship.test`)
  secrets.push(s.access, s.refresh)
  const pc = await registerPc(app, s.access)
  const before = sum((await scrape()).samples, 'pp_http_request_duration_seconds_count', {
    route: '/v1/access-requests',
    kind: 'longpoll',
  })
  const r = await deviceRequest(app, pc, 'GET', '/v1/access-requests?wait=1')
  assert.equal(r.status, 200, r.raw)
  const plain = await deviceRequest(app, pc, 'GET', '/v1/access-requests')
  assert.equal(plain.status, 200)
  const samples = (await scrape()).samples
  assert.equal(
    sum(samples, 'pp_http_request_duration_seconds_count', { route: '/v1/access-requests', kind: 'longpoll' }),
    before + 1,
  )
  assert.ok(
    sum(samples, 'pp_http_request_duration_seconds_count', { route: '/v1/access-requests', kind: 'normal' }) >= 1,
  )
})

test('BE-63 a bad METRICS_PORT refuses startup (before connecting to the database)', () => {
  const { metricsPortFrom } = INTERNAL_MOD
  for (const bad of ['abc', '0', '65536', '-1', '9464x', '1.5']) {
    assert.throws(() => metricsPortFrom(bad), /METRICS_PORT/, bad)
  }
  assert.equal(metricsPortFrom(undefined), 9464)
  assert.equal(metricsPortFrom('9100'), 9100)
  const r = spawnSync(process.execPath, ['src/server.ts'], {
    cwd: ROOT,
    env: { PATH: process.env.PATH, METRICS_PORT: 'abc' },
    encoding: 'utf8',
    timeout: 15000,
  })
  assert.notEqual(r.status, 0)
  assert.match(r.stderr, /METRICS_PORT/)
  assert.doesNotMatch(r.stderr, /Missing environment variable/, 'the port is checked first, without waiting for the rest of the config')
})

test('BE-63 the scheduled-backup status file is exported as pp_backup_* metrics; a malformed file exports nothing', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pp-backup-status-'))
  const file = path.join(dir, 'status.json')
  const withStatus = await makeApp(clock, { backupStatusFile: file })
  const srv = await INTERNAL_MOD.startInternalServer(withStatus, { host: '127.0.0.1', port: 0 })
  const text = async () => (await fetch(`${srv.url}/metrics`)).text()
  try {
    assert.doesNotMatch(await text(), /^pp_backup_last_full_success_timestamp_seconds \d/m, 'no file yet: nothing exported')
    writeFileSync(file, '{"last_full_ok":1794470000,"last_expire_ok":1794473600}\n')
    const t = await text()
    assert.match(t, /^pp_backup_last_full_success_timestamp_seconds 1794470000$/m)
    assert.match(t, /^pp_backup_last_expire_success_timestamp_seconds 1794473600$/m)
    for (const bad of [
      '{"last_full_ok":"x","last_expire_ok":1}',
      '{"last_full_ok":-1,"last_expire_ok":1}',
      'not json',
      '{}',
    ]) {
      writeFileSync(file, bad)
      assert.doesNotMatch(await text(), /^pp_backup_last_\w+ \S/m, `malformed content (${bad}) exports nothing`)
    }
  } finally {
    await srv.close()
    await withStatus.close()
    rmSync(dir, { recursive: true, force: true }) // leave nothing in the temp directory
  }
})

test('BE-63 internal port: HEAD works; an unexpected failure computing metrics returns 500 with no details in the body', async () => {
  const head = await fetch(`${internal.url}/healthz`, { method: 'HEAD' })
  assert.equal(head.status, 200)
  const headM = await fetch(`${internal.url}/metrics`, { method: 'HEAD' })
  assert.equal(headM.status, 200)
  const broken = await INTERNAL_MOD.startInternalServer(
    {
      renderMetrics: async () => {
        throw new Error('internal detail secret-detail-xyz')
      },
      healthy: async () => {
        throw new Error('internal detail secret-detail-xyz')
      },
    },
    { host: '127.0.0.1', port: 0 },
  )
  try {
    for (const p of ['/metrics', '/healthz']) {
      const r = await fetch(`${broken.url}${p}`)
      assert.equal(r.status, 500, p)
      const body = await r.text()
      assert.equal(body, 'error\n', `${p}: the body is only error`)
    }
  } finally {
    await broken.close()
  }
})

test('BE-63 /healthz: returns 200 when both the database and the broker are reachable; other paths give 404', async () => {
  const ok = await fetch(`${internal.url}/healthz`)
  assert.equal(ok.status, 200)
  assert.deepEqual(await ok.json(), { status: 'ok' })
  const other = await fetch(`${internal.url}/v1/server-config`)
  assert.equal(other.status, 404)
  const post = await fetch(`${internal.url}/metrics`, { method: 'POST' })
  assert.equal(post.status, 405)
})
