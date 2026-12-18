// A few server security requirements, guarded as tests.
//   M3  Mosquitto has no max_packet_size configured (default about 256 MB): the generated mosquitto.conf must have it, and at most 1 MB
//   M5  the MQTT clientId of a device is not bound to an identity: another device could connect with its own credentials but the victim clientId and kick the victim offline
//   L5  DATA_KEY length is not checked at startup: if base64 decodes to other than 32 bytes, startup must be refused
//   L6  Caddy has no HSTS: the Caddyfile in compose must have Strict-Transport-Security
//   L11 SONIOX_API_URL is not checked for https
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import mqtt from 'mqtt'
import { configFromEnv } from '../src/config.ts'
import { Clock, deviceCredentials, emailLogin, makeApp, registerPc, resetDb, sleep, testEnv } from './helpers.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const REPO = join(ROOT, '..', '..')
const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  await resetDb()
  app = await makeApp(clock)
})
after(async () => {
  await app?.close()
})

function prodEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const e = testEnv()
  return {
    DATABASE_URL: e.DATABASE_URL,
    BROKER_URL: e.BROKER_URL,
    BROKER_ADMIN_USER: e.BROKER_ADMIN_USER,
    BROKER_ADMIN_PASSWORD: `admin-${Math.random().toString(36).slice(2)}`,
    BROKER_SERVICE_PASSWORD: `service-${Math.random().toString(36).slice(2)}`,
    DATA_KEY: e.DATA_KEY,
    RELAY_PUBLIC_URL: 'wss://relay.couchship.test/mqtt',
    SMTP_HOST: 'smtp.couchship.test',
    SMTP_USER: 'smtp-user',
    SMTP_PASSWORD: `smtp-${Math.random().toString(36).slice(2)}`,
    SMTP_FROM: 'no-reply@couchship.test',
    ...extra,
  }
}

test('SR-M3 the generated mosquitto.conf has max_packet_size, at most 1 MB (deployment uses broker-setup.sh, selfcheck uses the same broker-conf.ts)', () => {
  const generated = execFileSync(process.execPath, ['scripts/broker-conf.ts'], { cwd: ROOT, encoding: 'utf8' })
  const setup = readFileSync(join(ROOT, 'scripts', 'broker-setup.sh'), 'utf8')
  const all = `${generated}\n${setup}`
  const m = all.match(/^\s*max_packet_size\s+(\d+)/m)
  assert.ok(m, 'neither the output of broker-conf.ts nor broker-setup.sh has max_packet_size (default about 256 MB)')
  assert.ok(Number(m[1]) <= 1024 * 1024, `max_packet_size ${m[1]} is too large`)
})

test('SR-L6 Caddy in compose adds HSTS (Strict-Transport-Security) to the public site', () => {
  // Strip comment lines, then search
  const compose = readFileSync(join(REPO, 'deploy', 'compose.yaml'), 'utf8')
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n')
  assert.match(compose, /Strict-Transport-Security[^\n]*max-age=\d{7,}/, 'no HSTS in the Caddyfile')
})

test('SR-L5 DATA_KEY is not 32 bytes (16 bytes, 33 bytes, not base64): production config refuses to start; 32 bytes works as usual', () => {
  for (const bad of [
    Buffer.alloc(16, 1).toString('base64'),
    Buffer.alloc(33, 1).toString('base64'),
    'not base64 at all!!',
  ])
    assert.throws(() => configFromEnv(prodEnv({ DATA_KEY: bad })), /DATA_KEY/, `DATA_KEY=${bad} should be refused`)
  assert.doesNotThrow(() => configFromEnv(prodEnv({ DATA_KEY: Buffer.alloc(32, 7).toString('base64') })))
})

test('SR-L11 SONIOX_API_URL is not https://: refuses to start', () => {
  assert.throws(
    () =>
      configFromEnv(
        prodEnv({ VOICE_PROVIDER: 'soniox', SONIOX_API_KEY: 'k-test', SONIOX_API_URL: 'http://api.soniox.com' }),
      ),
    /SONIOX_API_URL/,
  )
})

test('SR-M5 another device connects to the broker with its own credentials but the victim clientId: it cannot connect, the victim is not kicked offline', async () => {
  const a = await emailLogin(app, 'lt1-sr-a@example.com')
  const victim = await registerPc(app, a.access, 'lt1 victim')
  const b = await emailLogin(app, 'lt1-sr-b@example.com')
  const attacker = await registerPc(app, b.access, 'lt1 impersonator')
  const vc = await deviceCredentials(app, victim)
  const ac = await deviceCredentials(app, attacker)
  const url = testEnv().BROKER_URL!
  const v = await mqtt.connectAsync(url, {
    username: vc.mqtt_username,
    password: vc.mqtt_password,
    clientId: `pc-${victim.id}`,
    protocolVersion: 5,
    reconnectPeriod: 0,
  })
  let kicked = false
  v.on('close', () => {
    kicked = true
  })
  let attackerIn = false
  try {
    const x = await mqtt.connectAsync(url, {
      username: ac.mqtt_username,
      password: ac.mqtt_password,
      clientId: `pc-${victim.id}`,
      protocolVersion: 5,
      reconnectPeriod: 0,
      connectTimeout: 3000,
    })
    attackerIn = x.connected
    await x.endAsync(true).catch(() => {})
  } catch {
    attackerIn = false
  }
  await sleep(500)
  const wasKicked = kicked || !v.connected
  await v.endAsync(true).catch(() => {})
  assert.equal(wasKicked, false, 'the victim device was kicked offline by the impersonating connection')
  assert.equal(attackerIn, false, 'the impersonating connection connected even though it used someone else clientId')
})

test('SR-M3b really send a 2 MB packet to the paired computer: the broker refuses it, the computer does not receive it', async () => {
  const { brokerConnect, phoneFor } = await import('./helpers.ts')
  const u = await emailLogin(app, 'lt1-sr-m3b@example.com')
  const pc = await registerPc(app, u.access, 'lt1 m3b')
  const phone = await phoneFor(app, u.access)
  const pcc = await deviceCredentials(app, pc)
  const phc = await deviceCredentials(app, phone)
  const p = await brokerConnect(pcc.mqtt_username, pcc.mqtt_password)
  let got = 0
  p.on('message', (_t: string, m: Buffer) => {
    if (m.length >= 2 * 1024 * 1024) got++
  })
  await p.subscribeAsync(`pp/v1/d/${pc.id}/#`, { qos: 1 })
  const ph = await brokerConnect(phc.mqtt_username, phc.mqtt_password)
  // Do not wait for PUBACK (when the broker refuses it may just drop the connection and never reply), wait only until the packet is written to the socket; then wait 3 more seconds to see whether the computer got it
  await new Promise<void>((ok) => {
    ph.publish(`pp/v1/d/${pc.id}/from/${phone.id}/ctl`, Buffer.alloc(2 * 1024 * 1024, 3), { qos: 0 }, () => ok())
    setTimeout(ok, 5000)
  })
  await sleep(3000)
  await ph.endAsync(true).catch(() => {})
  await p.endAsync(true).catch(() => {})
  assert.equal(got, 0, 'the 2 MB packet was accepted by the broker and forwarded to the computer')
})
