// BE-22: while a device is offline, messages sent to it are held on the relay for at most 7 days, with a per-device count limit; beyond it they are dropped.
// The relay is Mosquitto; holding relies on each device's persistent session. The broker uses real time that the test clock cannot control, so:
//   1. The TTL and limits are deployment config (RELAY_OFFLINE_TTL_SEC, RELAY_QUEUE_MAX_MESSAGES, RELAY_QUEUE_MAX_BYTES),
//      which scripts/broker-conf.ts turns into the matching lines of mosquitto.conf; selfcheck.sh and dev-stack.sh both use it.
//   2. Here a separate Mosquitto is started with the same generator, TTL shortened to 2 seconds and count limit 5, and really tested:
//      messages older than the TTL are not delivered (and the session is gone); messages within the TTL are; messages beyond the count are dropped.
//      The phone uses an MQTT 3.1.1 persistent session (apps/mobile/src/relay/mqttLink.ts), the PC uses MQTT 5 and reports its own session expiry; both are tested.
//      An MQTT 5 client reporting "never expires" must be capped to the TTL by the broker.
//   3. Checks: the default TTL is exactly 7 days; the broker started by selfcheck really uses these lines.
import assert from 'node:assert/strict'
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import mqtt from 'mqtt'
import { configFromEnv } from '../src/config.ts'
import { sleep } from './helpers.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MOSQUITTO = process.env.MOSQUITTO_BIN || '/opt/homebrew/sbin/mosquitto'
const TTL_SEC = 2
const MAX_MESSAGES = 5
const MAX_BYTES = 500

let broker: ChildProcess | undefined
let dir = ''
let url = ''

// While the implementation does not exist, the generator cannot be loaded here (tests still run and count as failed)
async function relayConf() {
  return (await import('../src/broker/relay-conf.ts')) as typeof import('../src/broker/relay-conf.ts')
}
async function relayLimitsFrom(env: NodeJS.ProcessEnv) {
  const m = (await import('../src/config.ts')) as Record<string, unknown>
  assert.equal(typeof m.relayLimitsFrom, 'function', 'src/config.ts must have relayLimitsFrom (reads the RELAY_* env vars)')
  return (m.relayLimitsFrom as (e: NodeJS.ProcessEnv) => import('../src/config.ts').RelayLimits)(env)
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port
      s.close(() => resolve(port))
    })
    s.on('error', reject)
  })
}

before(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'pp-be22-'))
  const port = await freePort()
  url = `mqtt://127.0.0.1:${port}`
  let lines = ''
  try {
    const { relayConfLines } = await relayConf()
    lines = relayConfLines(
      await relayLimitsFrom({
        RELAY_OFFLINE_TTL_SEC: String(TTL_SEC),
        RELAY_QUEUE_MAX_MESSAGES: String(MAX_MESSAGES),
        RELAY_QUEUE_MAX_BYTES: String(MAX_BYTES),
      }),
    )
  } catch {
    lines = '' // not implemented yet: the broker starts with Mosquitto defaults and the cases below fail
  }
  // Apart from the TTL and limits, same as the selfcheck.sh broker (persistence, QoS 0 queued while offline); permissions are not tested here, so no dynamic security plugin
  writeFileSync(
    path.join(dir, 'mosquitto.conf'),
    [
      'allow_anonymous true',
      'persistence true',
      `persistence_location ${dir}/`,
      'queue_qos0_messages true',
      lines,
      `listener ${port} 127.0.0.1`,
      'log_dest stderr',
      'log_type error',
    ].join('\n'),
  )
  broker = spawn(MOSQUITTO, ['-c', path.join(dir, 'mosquitto.conf')], { stdio: 'ignore' })
  for (let i = 0; i < 50; i++) {
    const up = await new Promise<boolean>((r) => {
      const s = net.connect(port, '127.0.0.1', () => {
        s.end()
        r(true)
      })
      s.on('error', () => r(false))
    })
    if (up) return
    await sleep(100)
  }
  throw new Error('the test broker did not start')
})

after(async () => {
  // Wait for the broker to exit (it writes the persistence file on exit), then remove the directory
  if (broker && broker.exitCode === null) {
    const exited = new Promise((r) => broker?.once('exit', r))
    broker.kill()
    await exited
  }
  if (dir) rmSync(dir, { recursive: true, force: true })
})

type Kind = { name: string; protocolVersion: 4 | 5; properties?: { sessionExpiryInterval: number } }
const PHONE: Kind = { name: 'phone (MQTT 3.1.1 persistent session)', protocolVersion: 4 }
const PC_FOREVER: Kind = {
  name: 'PC (MQTT 5, session expiry reported as "never")',
  protocolVersion: 5,
  properties: { sessionExpiryInterval: 0xffffffff },
}
const PC_HOUR: Kind = {
  name: 'PC (MQTT 5, session expiry 1 hour, apps/desktop/core/src/app.ts)',
  protocolVersion: 5,
  properties: { sessionExpiryInterval: 3600 },
}

// Connect with a persistent session; the message listener is attached before connecting so no queued message is missed
function connectDevice(
  kind: Kind,
  clientId: string,
  got: string[] = [],
): Promise<{ client: mqtt.MqttClient; sessionPresent: boolean }> {
  return new Promise((resolve, reject) => {
    const client = mqtt.connect(url, {
      clientId,
      protocolVersion: kind.protocolVersion,
      clean: false,
      properties: kind.properties,
      reconnectPeriod: 0,
      connectTimeout: 5000,
    })
    client.on('message', (_t, m) => got.push(m.toString()))
    client.once('connect', (ack) => resolve({ client, sessionPresent: !!ack.sessionPresent }))
    client.once('error', reject)
  })
}

// The device subscribes to its own inbox, then disconnects (goes offline)
async function goOffline(kind: Kind, clientId: string, topic: string) {
  const { client } = await connectDevice(kind, clientId)
  await client.subscribeAsync(topic, { qos: 1 })
  await client.endAsync()
}

async function send(topic: string, payloads: string[], qos: 0 | 1) {
  const p = await mqtt.connectAsync(url, { protocolVersion: 5, reconnectPeriod: 0, connectTimeout: 5000 })
  for (const m of payloads) await p.publishAsync(topic, m, { qos })
  await p.endAsync()
}

// Come back (same clientId, persistent session) and receive for a short while
async function comeBack(kind: Kind, clientId: string) {
  const got: string[] = []
  const { client, sessionPresent } = await connectDevice(kind, clientId, got)
  await sleep(600)
  await client.endAsync()
  return { got, sessionPresent }
}

let seq = 0
const ids = () => {
  seq += 1
  return { clientId: `be22-${process.pid}-${seq}`, topic: `pp/v1/d/be22-${seq}/from/pc/ctl` }
}

for (const kind of [PHONE, PC_FOREVER, PC_HOUR]) {
  test(`BE-22 ${kind.name}: offline within the TTL, queued messages are received on return`, async () => {
    const { clientId, topic } = ids()
    await goOffline(kind, clientId, topic)
    await send(topic, ['m1', 'm2'], 1)
    const r = await comeBack(kind, clientId)
    assert.equal(r.sessionPresent, true, 'session still present within the TTL')
    assert.deepEqual(r.got, ['m1', 'm2'])
  })

  test(`BE-22 ${kind.name}: offline beyond the TTL, queued messages are not delivered and the session is gone`, async () => {
    const { clientId, topic } = ids()
    await goOffline(kind, clientId, topic)
    await send(topic, ['old-qos1'], 1)
    await send(topic, ['old-qos0'], 0)
    await sleep((TTL_SEC + 2) * 1000)
    const r = await comeBack(kind, clientId)
    assert.equal(r.sessionPresent, false, 'the broker must delete the session after the TTL')
    assert.deepEqual(r.got, [], 'no message past the TTL may be delivered')
  })
}

test('BE-22 queued messages per device have a count limit (QoS 1): extras are dropped, only the first ones arrive on return', async () => {
  const { clientId, topic } = ids()
  await goOffline(PHONE, clientId, topic)
  const all = Array.from({ length: MAX_MESSAGES + 10 }, (_, i) => `q1-${i}`)
  await send(topic, all, 1)
  const r = await comeBack(PHONE, clientId)
  assert.deepEqual(r.got, all.slice(0, MAX_MESSAGES), `only ${MAX_MESSAGES} are kept, the rest are dropped`)
})

test('BE-22 the limit is per device: one being full does not affect another', async () => {
  const a = ids()
  const b = ids()
  await goOffline(PHONE, a.clientId, a.topic)
  await goOffline(PHONE, b.clientId, b.topic)
  await send(
    a.topic,
    Array.from({ length: MAX_MESSAGES + 3 }, (_, i) => `a-${i}`),
    1,
  )
  await send(b.topic, ['b-0', 'b-1'], 1)
  assert.equal((await comeBack(PHONE, a.clientId)).got.length, MAX_MESSAGES)
  assert.deepEqual((await comeBack(PHONE, b.clientId)).got, ['b-0', 'b-1'])
})

test('BE-22 queued QoS 0 (everything the phone sends to the PC is QoS 0) is limited as well: what exceeds the byte limit is dropped', async () => {
  // Measured on Mosquitto 2.1.2: the count limit only covers QoS 1 and 2; queued QoS 0 is only bounded by the byte limit
  const { clientId, topic } = ids()
  await goOffline(PC_HOUR, clientId, topic)
  const all = Array.from({ length: 30 }, (_, i) => `q0-${String(i).padStart(2, '0')}-`.padEnd(100, 'x'))
  await send(topic, all, 0)
  const r = await comeBack(PC_HOUR, clientId)
  assert.ok(r.got.length > 0, 'what is within the limit is delivered as usual')
  assert.ok(r.got.length * 100 <= MAX_BYTES, `queued data stays within ${MAX_BYTES} bytes, received ${r.got.length} messages`)
  assert.deepEqual(r.got, all.slice(0, r.got.length), 'the earlier ones are kept, later ones dropped')
})

test('BE-22 check: by default offline queueing is exactly 7 days with count and byte limits', async () => {
  const limits = await relayLimitsFrom({})
  assert.equal(limits.offlineTtlSec, 7 * 24 * 3600, 'default 7 days')
  assert.ok(limits.queueMaxMessages > 0, 'the count must be limited (0 means unlimited in Mosquitto)')
  assert.ok(limits.queueMaxBytes > 0, 'the bytes must be limited (0 means unlimited in Mosquitto)')
  const { relayConfLines } = await relayConf()
  const lines = relayConfLines(limits)
  assert.match(lines, /^persistent_client_expiration 604800s$/m)
  assert.match(lines, new RegExp(`^max_queued_messages ${limits.queueMaxMessages}$`, 'm'))
  assert.match(lines, new RegExp(`^max_queued_bytes ${limits.queueMaxBytes}$`, 'm'))
})

test('BE-22 check: the TTL may not exceed 7 days and limits may not be 0 (unlimited); a wrong value makes startup fail', async () => {
  assert.equal((await relayLimitsFrom({ RELAY_OFFLINE_TTL_SEC: '604800' })).offlineTtlSec, 604800, 'exactly 7 days is allowed')
  for (const bad of [
    { RELAY_OFFLINE_TTL_SEC: '604801' },
    { RELAY_OFFLINE_TTL_SEC: '0' },
    { RELAY_OFFLINE_TTL_SEC: '7d' },
    { RELAY_QUEUE_MAX_MESSAGES: '0' },
    { RELAY_QUEUE_MAX_BYTES: '0' },
    { RELAY_QUEUE_MAX_BYTES: '-1' },
  ]) {
    await assert.rejects(async () => relayLimitsFrom(bad), Error, JSON.stringify(bad))
  }
})

test('BE-22 check: the broker started by selfcheck really uses these lines, and dev-stack.sh uses the same generator', async () => {
  const conf = process.env.BROKER_CONF
  assert.ok(conf, 'selfcheck.sh must export BROKER_CONF (the mosquitto.conf it writes)')
  const text = readFileSync(conf, 'utf8')
  const { relayConfLines } = await relayConf()
  for (const line of relayConfLines(await relayLimitsFrom(process.env))
    .split('\n')
    .filter(Boolean)) {
    assert.ok(text.split('\n').includes(line), `selfcheck mosquitto.conf is missing "${line}"`)
  }
  assert.match(text, /^persistent_client_expiration 604800s$/m, 'selfcheck sets no RELAY_OFFLINE_TTL_SEC, so it uses 7 days')
  for (const f of ['scripts/selfcheck.sh', 'scripts/dev-stack.sh']) {
    assert.match(
      readFileSync(path.join(ROOT, f), 'utf8'),
      /node scripts\/broker-conf\.ts/,
      `${f} must use scripts/broker-conf.ts to generate the TTL and limits`,
    )
  }
})

const BAD_RELAY = [
  { RELAY_OFFLINE_TTL_SEC: '604801' },
  { RELAY_OFFLINE_TTL_SEC: '7d' },
  { RELAY_QUEUE_MAX_MESSAGES: '0' },
  { RELAY_QUEUE_MAX_BYTES: '-1' },
]

test('BE-22 check: the account service refuses to start with a wrong RELAY_*', () => {
  const env: NodeJS.ProcessEnv = { ...process.env, RELAY_PUBLIC_URL: 'wss://relay.couchship.test/mqtt' }
  for (const k of ['RELAY_OFFLINE_TTL_SEC', 'RELAY_QUEUE_MAX_MESSAGES', 'RELAY_QUEUE_MAX_BYTES']) delete env[k]
  assert.equal(configFromEnv(env).relayLimits?.offlineTtlSec, 604800, 'unset: the account service also reads 7 days')
  for (const bad of BAD_RELAY) {
    assert.throws(() => configFromEnv({ ...env, ...bad }), /RELAY_/, `${JSON.stringify(bad)} must refuse to start`)
  }
})

test('BE-22 check: scripts/broker-conf.ts exits non-zero on a wrong value and prints no config', () => {
  const run = (extra: NodeJS.ProcessEnv) => {
    const env: NodeJS.ProcessEnv = { ...process.env, ...extra }
    return spawnSync(process.execPath, ['scripts/broker-conf.ts'], { cwd: ROOT, env, encoding: 'utf8' })
  }
  const ok = run({})
  assert.equal(ok.status, 0)
  assert.match(ok.stdout, /^persistent_client_expiration \d+s$/m)
  for (const bad of BAD_RELAY) {
    const r = run(bad)
    assert.notEqual(r.status, 0, `${JSON.stringify(bad)} must exit non-zero`)
    assert.equal(r.stdout, '', `${JSON.stringify(bad)} must not print config lines`)
  }
})
