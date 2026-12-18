// BE-60, BE-61, BE-63 (and BE-42, BE-46 made real at deployment): tested from outside the reverse proxy on the stack started by deploy/compose.yaml.
// Runs in the e2e container of the deploy tests (only on the compose edge network; like a device it can only come in through the reverse proxy).
// What is tested:
//   1. BE-60 server config over HTTPS through the reverse proxy; the relay address is wss://domain/mqtt.
//   2. BE-46 a client-written X-Forwarded-Proto: http is overridden by the reverse proxy (no 400 "HTTPS only"); plain HTTP only redirects and is not forwarded to the account service.
//   3. BE-42 a client-written X-Forwarded-For is overridden: varying it still counts as one source (remaining rate-limit count keeps going down).
//   4. BE-63 /metrics and /healthz are not reachable through the reverse proxy.
//   5. BE-60 a device connects to the relay through wss://domain/mqtt and receives messages sent to it.
//   6. BE-61, BE-46 only the reverse proxy opens public ports; the account service, migration, and broker-config-generating containers use the same image.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import type mqtt from 'mqtt'
import { sleep } from '../helpers.ts'
import {
  api,
  credentials,
  HTTP_BASE,
  inspect,
  internalConnect,
  internalGet,
  projectServices,
  registerPhone,
  relayConnect,
  secret,
  signup,
  testEmail,
} from './remote.ts'

const clients: mqtt.MqttClient[] = []
after(async () => {
  for (const c of clients) await c.endAsync(true).catch(() => {})
})

test('BE-60 server config over HTTPS through the reverse proxy; the relay address is wss://', async () => {
  const r = await api('GET', '/v1/server-config')
  assert.equal(r.status, 200, r.raw)
  assert.match(r.body.relay_url, /^wss:\/\/[^/]+\/mqtt$/)
  // Include the public HTTPS port (the reverse proxy of this test setup listens on the host PP_HTTPS_PORT)
  assert.equal(r.body.relay_url, `wss://${process.env.PP_DOMAIN}:${process.env.PP_HTTPS_PORT}/mqtt`)
})

test('BE-46 a client-written X-Forwarded-Proto: http is overridden by the reverse proxy; plain HTTP only redirects to HTTPS', async () => {
  const r = await api('GET', '/v1/server-config', { headers: { 'x-forwarded-proto': 'http' } })
  assert.equal(r.status, 200, 'the reverse proxy overrode the client-written value with its own https')
  const plain = await api('GET', '/v1/server-config', { base: HTTP_BASE() })
  assert.ok([301, 302, 307, 308].includes(plain.status), `plain HTTP should redirect, actual ${plain.status}`)
  assert.match(plain.headers.get('location') ?? '', /^https:\/\//)
  assert.equal(plain.body, undefined, 'the plain request was not forwarded to the account service (no JSON response from it)')
})

test('BE-42 a client-written X-Forwarded-For is overridden: varying it still counts as one source', async () => {
  const remaining: number[] = []
  for (const ip of ['198.51.100.7', '203.0.113.9']) {
    const r = await api('POST', '/v1/auth/email/start', {
      body: { email: testEmail('xff') },
      headers: { 'x-forwarded-for': ip },
    })
    assert.equal(r.status, 202, r.raw)
    remaining.push(Number(r.headers.get('ratelimit-remaining')))
  }
  assert.equal(remaining[1], remaining[0] - 1, 'both count against the same source (the forged X-Forwarded-For was not trusted)')
})

test('BE-63 /metrics and /healthz are not reachable through the reverse proxy: the 404 comes from the reverse proxy itself, not forwarded to the account service', async () => {
  // Control: for an unknown path the account service answers with its own JSON 404
  const other = await api('GET', '/v1/no-such-path')
  assert.equal(other.status, 404)
  assert.equal(other.body?.error?.code, 'not_found', 'control group: the 404 of the account service carries JSON')
  for (const p of ['/metrics', '/healthz', '/metrics/', '/healthz?x=1']) {
    const r = await api('GET', p)
    assert.equal(r.status, 404, p)
    assert.equal(r.raw, '', `${p}: the reverse proxy's respond 404 is empty, not the JSON of the account service (so the Caddy rule took effect)`)
    assert.doesNotMatch(r.raw, /pp_up|# TYPE|"status":"ok"/, p)
  }
})

test('BE-46 the broker admin identity and the account service identity are always refused over WSS (8083), devices work as usual', async () => {
  for (const [user, pw] of [
    [process.env.BROKER_ADMIN_USER || 'pp-admin', secret('broker_admin_password')],
    ['account-service', secret('broker_service_password')],
  ]) {
    await assert.rejects(relayConnect(user, pw), (e: Error & { code?: number }) => {
      assert.equal(e.code, 135, `${user} over WSS should be 135 not authorized`)
      return true
    })
    // The same identity can log in from the internal network on 1883 (so the block is per listener, not a wrong password)
    const c = await internalConnect(user, pw)
    clients.push(c)
  }
})

test('BE-63 the runtime database identity (with business-table permissions only) can also produce all metrics', async () => {
  const r = await internalGet('/metrics')
  assert.equal(r.status, 200)
  assert.match(r.text, /^pp_dependency_up\{dependency="database"\} 1$/m)
  assert.match(r.text, /^pp_online_pcs \d+$/m)
  assert.match(
    r.text,
    /^pp_db_wal_archive_last_success_timestamp_seconds [1-9]\d+$/m,
    'pg_stat_archiver is readable and has already archived',
  )
})

test('BE-60 a device connects to the relay through wss://domain/mqtt and receives messages sent to it', async () => {
  const access = await signup(testEmail('relay'))
  const phone = await registerPhone(access)
  const cred = await credentials(phone)
  const dev = await relayConnect(cred.mqtt_username, cred.mqtt_password)
  clients.push(dev)
  const got: string[] = []
  dev.on('message', (_t, m) => got.push(m.toString()))
  await dev.subscribeAsync(`pp/v1/d/${phone.id}/#`, { qos: 1 })
  // The account service own broker identity can publish under pp/v1/d/# (src/broker/dynsec.ts); publish one from the internal 1883 using it
  const svc = await internalConnect('account-service', secret('broker_service_password'))
  clients.push(svc)
  await svc.publishAsync(`pp/v1/d/${phone.id}/from/e2e/ping`, 'hello', { qos: 1 })
  for (let i = 0; i < 30 && got.length === 0; i++) await sleep(100)
  assert.deepEqual(got, ['hello'])
})

test('BE-61, BE-46 only the reverse proxy opens public ports; account service, migration, broker config use the same image', () => {
  const services = projectServices()
  for (const s of ['account', 'postgres', 'mosquitto', 'caddy', 'migrate', 'broker-conf', 'secrets-init']) {
    assert.ok(services.includes(s), `this stack has ${s}`)
  }
  for (const s of services) {
    if (s === 'e2e' || s === 'tests') continue
    const { ports } = inspect(s)
    if (s === 'caddy') {
      assert.match(ports, /"443\/tcp"/)
      continue
    }
    assert.ok(ports === '{}' || ports === 'null', `${s} must not open public ports: ${ports}`)
  }
  const image = inspect('account').image
  for (const s of ['migrate', 'broker-conf', 'secrets-init'])
    assert.equal(inspect(s).image, image, `${s} uses the same image as the account service`)
})
