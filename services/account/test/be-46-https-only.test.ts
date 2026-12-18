// BE-46: HTTPS and WSS only.
// It used to trust X-Forwarded-Proto: https from anyone. Now, as in BE-42:
//   - direct peer is a proxy listed in TRUSTED_PROXIES: use its X-Forwarded-Proto, which must be exactly `https`;
//   - otherwise: ignore X-Forwarded-Proto; only a TLS connection itself passes (the account service does no TLS itself, so this means reject all).
// In production RELAY_PUBLIC_URL (the relay address given to phones and computers) must be wss://, otherwise startup is refused.
// inject's remoteAddress simulates the direct TCP peer; injectTls simulates a TLS connection.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { configFromEnv } from '../src/config.ts'
import { Clock, injectTls, makeApp, resetDb, testEnv } from './helpers.ts'

const clock = new Clock()
let plain: Awaited<ReturnType<typeof makeApp>> // no trusted proxy configured (default)
let proxied: Awaited<ReturnType<typeof makeApp>> // trusted proxy configured
const plainLogs: string[] = []

before(async () => {
  await resetDb()
  plain = await makeApp(clock, { trustedProxies: [], logSink: (l: string) => plainLogs.push(l) })
  proxied = await makeApp(clock, { trustedProxies: ['192.0.2.10', '2001:db8::10'] })
})
after(async () => {
  await plain?.close()
  await proxied?.close()
})

async function get(app: typeof plain, remoteAddress: string, proto?: string | string[]) {
  const res = await app.inject({
    method: 'GET',
    url: '/v1/server-config',
    remoteAddress,
    headers: proto === undefined ? {} : { 'x-forwarded-proto': proto },
  })
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined }
}

test('BE-46 direct peer is not a trusted proxy: X-Forwarded-Proto: https is not trusted, 400 invalid_request', async () => {
  for (const ip of ['203.0.113.5', '192.0.2.11', '10.0.0.1', '127.0.0.1', '2001:db8::11']) {
    const r = await get(proxied, ip, 'https')
    assert.equal(r.status, 400, ip)
    assert.equal(r.body.error.code, 'invalid_request', ip)
  }
})

test('BE-46 no trusted proxy by default: anyone sending X-Forwarded-Proto: https is rejected (direct localhost too)', async () => {
  for (const ip of ['127.0.0.1', '::1', '203.0.113.5']) {
    const r = await get(plain, ip, 'https')
    assert.equal(r.status, 400, ip)
  }
})

test('BE-46 trusted proxy with X-Forwarded-Proto exactly https: allowed (IPv4, IPv4-mapped form, IPv6)', async () => {
  for (const ip of ['192.0.2.10', '::ffff:192.0.2.10', '2001:db8::10']) {
    const r = await get(proxied, ip, 'https')
    assert.equal(r.status, 200, ip)
  }
})

test('BE-46 trusted proxy but X-Forwarded-Proto is not https (http, missing, uppercase, multiple values, duplicated header): rejected', async () => {
  for (const proto of ['http', undefined, 'HTTPS', 'https, http', 'http, https', ' https', '', ['https', 'https']]) {
    const r = await get(proxied, '192.0.2.10', proto)
    assert.equal(r.status, 400, JSON.stringify(proto))
  }
})

test('BE-46 connection itself is TLS (no proxy): allowed without X-Forwarded-Proto; the value from a trusted proxy still decides', async () => {
  const direct = await injectTls(plain, { method: 'GET', url: '/v1/server-config', remoteAddress: '203.0.113.5' })
  assert.equal(direct.statusCode, 200)
  // an untrusted peer writing http does not matter: its header is ignored, the connection itself is TLS
  const lying = await injectTls(plain, {
    method: 'GET',
    url: '/v1/server-config',
    remoteAddress: '203.0.113.5',
    headers: { 'x-forwarded-proto': 'http' },
  })
  assert.equal(lying.statusCode, 200)
  // trusted proxy says the client used http: rejected (even if the proxy-to-here hop is TLS)
  const viaProxyHttp = await injectTls(proxied, {
    method: 'GET',
    url: '/v1/server-config',
    remoteAddress: '192.0.2.10',
    headers: { 'x-forwarded-proto': 'http' },
  })
  assert.equal(viaProxyHttp.statusCode, 400)
})

test('BE-46 CORS preflight too: an untrusted peer sending X-Forwarded-Proto: https gets 400, not 204', async () => {
  const res = await proxied.inject({
    method: 'OPTIONS',
    url: '/v1/auth/email/start',
    remoteAddress: '203.0.113.5',
    headers: {
      origin: 'https://phone.couchship.test',
      'access-control-request-method': 'POST',
      'x-forwarded-proto': 'https',
    },
  })
  assert.equal(res.statusCode, 400)
  assert.equal(res.headers['access-control-allow-methods'], undefined, 'not a preflight response')
})

test('BE-46 startup log warns when TRUSTED_PROXIES is not set: the account service does no TLS itself, so every request is rejected', () => {
  const warn = plainLogs.map((l) => JSON.parse(l)).find((l) => l.level >= 40 && /TRUSTED_PROXIES/.test(l.msg))
  assert.ok(warn, `no warning in the startup log: ${plainLogs.join('')}`)
  assert.match(warn.msg, /HTTPS/)
})

// ---------- WSS ----------

function prodEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...testEnv(),
    RELAY_PUBLIC_URL: 'wss://relay.couchship.test/mqtt',
    BROKER_ADMIN_PASSWORD: `admin-${Math.random().toString(36).slice(2)}`,
    BROKER_SERVICE_PASSWORD: `service-${Math.random().toString(36).slice(2)}`,
    SMTP_HOST: 'smtp.couchship.test',
    SMTP_USER: 'smtp-user',
    SMTP_PASSWORD: `smtp-${Math.random().toString(36).slice(2)}`,
    SMTP_FROM: 'no-reply@couchship.test',
    ...extra,
  }
  delete env.APP_ENV
  delete env.EMAIL_OUTBOX
  delete env.IDP_TEST_JWKS
  return env
}

test('BE-46 production RELAY_PUBLIC_URL is not wss://: startup refused, error says wss is required', () => {
  for (const url of [
    'ws://relay.couchship.test/mqtt',
    'http://relay.couchship.test',
    'https://relay.couchship.test',
    'mqtt://relay.couchship.test:1883',
    'WSS://relay.couchship.test',
  ]) {
    let msg = ''
    try {
      configFromEnv(prodEnv({ RELAY_PUBLIC_URL: url }))
    } catch (e) {
      msg = (e as Error).message
    }
    assert.match(msg, /RELAY_PUBLIC_URL/, url)
    assert.match(msg, /wss:\/\//, url)
  }
  assert.equal(configFromEnv(prodEnv()).relayPublicUrl, 'wss://relay.couchship.test/mqtt')
})

test('BE-46 non-production mode (local development): the relay may be ws:// to reach a local broker', () => {
  const c = configFromEnv({ ...prodEnv({ RELAY_PUBLIC_URL: 'ws://127.0.0.1:18992' }), APP_ENV: 'development' })
  assert.equal(c.relayPublicUrl, 'ws://127.0.0.1:18992')
})
