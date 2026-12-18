// BE-20: each device on the relay can only read/write its own topics and the inboxes of its paired peers; removal disconnects immediately.
// Topics: pp/v1/d/{receiving device}/from/{sending device}/…. Each device may only subscribe to / receive pp/v1/d/{self}/#;
// after pairing it may only publish to pp/v1/d/{peer}/from/{self}/# (src/broker/dynsec.ts).
// Publishing to a paired peer's inbox is tested in access.test.ts (canPublish); disconnect after removal in devices D8 and revoke R1.
// Added here: subscribing to other people's topics (paired peer, another account's device, wildcards) is rejected and nothing is received;
// publishing to an unpaired device, spoofing another sender, own inbox, arbitrary topics or broker admin topics fails and the target gets nothing.
// Everything connects to the broker started by selfcheck.sh (dynamic security plugin, deny by default) with real credentials issued by the account service.
// The PC uses MQTT 5, the phone MQTT 3.1.1 (apps/mobile/src/relay/mqttLink.ts); subscription escalation is tested on both protocols.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import mqtt from 'mqtt'
import {
  brokerConnect,
  Clock,
  claimPc,
  deviceCredentials,
  emailLogin,
  makeApp,
  registerPhone,
  resetDb,
  sleep,
  testEnv,
} from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>

type Dev = { id: string; keys: import('./helpers.ts').DeviceKeys }
type Live = Awaited<ReturnType<typeof brokerConnect>>

// Account 1: phone A paired with PC P. Account 2: phone C paired with PC Q (unrelated to A and P).
let A: Dev
let P: Dev
let C: Dev
let Q: Dev
const lives: Live[] = []
const inbox: Record<string, string[]> = {}

async function connect(dev: Dev): Promise<Live> {
  const cred = await deviceCredentials(app, dev)
  const live = await brokerConnect(cred.mqtt_username, cred.mqtt_password)
  lives.push(live)
  return live
}

// Connect the device, subscribe to its own inbox and record what arrives (to verify the peer did / did not receive it)
async function listen(dev: Dev): Promise<Live> {
  const live = await connect(dev)
  inbox[dev.id] = []
  live.on('message', (topic: string, m: Buffer) => inbox[dev.id].push(`${topic} ${m.toString()}`))
  assert.ok((await subscribe(live, `pp/v1/d/${dev.id}/#`)) < 128, 'own inbox can be subscribed')
  return live
}

const NOT_AUTHORIZED = 135 // MQTT 5 reason code 0x87

// Publish one message; returns 'sent' or the reason the broker rejected it (QoS 1 only gets an ack)
async function publish(live: Live, topic: string, payload: string, qos: 0 | 1 = 1): Promise<string> {
  return live.publishAsync(topic, payload, { qos }).then(
    () => 'sent',
    (e: Error & { code?: number }) => `rejected ${e.code ?? ''} ${e.message}`,
  )
}

// Subscribe to a filter and return the broker result: below 128 is granted (the QoS), 128 and above is the rejection reason code
async function subscribe(live: Live, filter: string): Promise<number> {
  return live.subscribeAsync(filter, { qos: 1 }).then(
    (granted) => granted[0].qos,
    (e: Error & { packet?: { granted?: number[] } }) => {
      if (e.packet?.granted?.[0] === undefined) throw e
      return e.packet.granted[0]
    },
  )
}

async function eventually(check: () => boolean, ms = 1500) {
  for (let i = 0; i < ms / 100 && !check(); i++) await sleep(100)
  return check()
}

before(async () => {
  await resetDb()
  app = await makeApp(clock)
  const one = await emailLogin(app, 'be20-one@example.com')
  const phoneA = await registerPhone(app, one.access, 'Phone A')
  const pcP = await claimPc(app, one.access, phoneA, 'PC P')
  const two = await emailLogin(app, 'be20-two@example.com')
  const phoneC = await registerPhone(app, two.access, 'Phone C')
  const pcQ = await claimPc(app, two.access, phoneC, 'PC Q')
  A = phoneA
  P = pcP
  C = phoneC
  Q = pcQ
  await listen(P)
  await listen(C)
  await listen(Q)
})
after(async () => {
  for (const l of lives) await l.endAsync(true).catch(() => {})
  await app?.close()
})

test('BE-20 subscribing to other people\'s topics is rejected: paired PC, another account\'s device, wildcards, broker system and admin topics', async () => {
  const a = await connect(A)
  for (const filter of [
    `pp/v1/d/${P.id}/#`, // paired peer: may publish to its inbox, not read it
    `pp/v1/d/${P.id}/from/${A.id}/ctl`, // the message it sent to the peer is not readable either
    `pp/v1/d/${C.id}/#`, // another account's phone
    `pp/v1/d/${Q.id}/from/${C.id}/#`,
    'pp/v1/d/+/#',
    'pp/v1/d/#',
    'pp/#',
    '#',
    '$SYS/#',
    '$CONTROL/dynamic-security/v1/response',
  ]) {
    const code = await subscribe(a, filter)
    assert.equal(code, NOT_AUTHORIZED, `subscribing to ${filter} should be rejected, broker returned ${code}`)
  }
})

test('BE-20 nothing arrives from other people\'s topics: A subscribes to the paired PC\'s and another account\'s phone inbox and receives none of the messages sent to them', async () => {
  const a = await connect(A)
  const aGot: string[] = []
  a.on('message', (topic: string, m: Buffer) => aGot.push(`${topic} ${m.toString()}`))
  for (const filter of [`pp/v1/d/${P.id}/#`, `pp/v1/d/${C.id}/#`, '#']) await subscribe(a, filter)
  // A publishes to P's inbox itself (P should receive it); Q publishes to C's inbox (C should receive it)
  assert.equal(await publish(a, `pp/v1/d/${P.id}/from/${A.id}/ctl`, 'be20-to-P'), 'sent')
  const q = lives.find((l) => (l.options as { username?: string }).username === Q.id)
  assert.ok(q, 'PC Q is connected to the relay')
  assert.equal(await publish(q, `pp/v1/d/${C.id}/from/${Q.id}/ctl`, 'be20-to-C'), 'sent')
  assert.ok(await eventually(() => inbox[P.id].some((m) => m.endsWith('be20-to-P'))), 'control: P received it')
  assert.ok(await eventually(() => inbox[C.id].some((m) => m.endsWith('be20-to-C'))), 'control: C received it')
  await sleep(300)
  assert.deepEqual(aGot, [], 'A cannot read messages in anyone else\'s inbox')
})

test('BE-20 publishing to an unpaired device fails: another account\'s phone and PC receive nothing (QoS 1 rejected, QoS 0 not delivered)', async () => {
  const a = await connect(A)
  for (const target of [C, Q]) {
    const topic = `pp/v1/d/${target.id}/from/${A.id}/ctl`
    const r = await publish(a, topic, `be20-unpaired-q1-${target.id}`, 1)
    assert.match(r, new RegExp(`^rejected ${NOT_AUTHORIZED}`), `publishing to unpaired ${topic} must be rejected: ${r}`)
    await publish(a, topic, `be20-unpaired-q0-${target.id}`, 0)
  }
  await sleep(500)
  for (const target of [C, Q]) {
    assert.deepEqual(
      inbox[target.id].filter((m) => m.includes('be20-unpaired')),
      [],
      `${target.id} did not receive the message from an unpaired device`,
    )
  }
})

test('BE-20 publishing to topics other than its own fails: spoofing another sender, own inbox, arbitrary topics, broker admin topic', async () => {
  const a = await connect(A)
  const topics = [
    `pp/v1/d/${P.id}/from/${C.id}/ctl`, // to the paired PC, but spoofing another device
    `pp/v1/d/${P.id}/ctl`, // under the paired PC's inbox but not under from/self
    `pp/v1/d/${A.id}/from/${P.id}/ctl`, // spoofing the PC writing to its own inbox
    `pp/v1/d/${A.id}/from/${A.id}/ctl`,
    'pp/v1/broadcast',
    'random/topic',
    '$CONTROL/dynamic-security/v1', // admin commands can only be sent by the broker admin identity
  ]
  for (const topic of topics) {
    const r = await publish(a, topic, JSON.stringify({ commands: [{ command: 'listClients' }] }), 1)
    assert.match(r, new RegExp(`^rejected ${NOT_AUTHORIZED}`), `publishing to ${topic} should be rejected: ${r}`)
  }
  for (const topic of topics) await publish(a, topic, 'be20-stray-q0', 0)
  await sleep(500)
  assert.deepEqual(
    inbox[P.id].filter((m) => !m.endsWith('be20-to-P')),
    [],
    'PC P only received what A sent in its own name, nothing spoofed',
  )
  // Control: A publishing to the paired PC's inbox in its own name is allowed
  assert.equal(await publish(a, `pp/v1/d/${P.id}/from/${A.id}/ctl`, 'be20-to-P'), 'sent')
})

test('BE-20 phone over MQTT 3.1.1: subscribing to the paired PC\'s or another account\'s inbox and to wildcards is rejected as well (0x80), and what is sent to them is not received', async () => {
  const cred = await deviceCredentials(app, A)
  const a = await mqtt.connectAsync(testEnv().BROKER_URL ?? '', {
    username: cred.mqtt_username,
    password: cred.mqtt_password,
    protocolVersion: 4,
    clean: false,
    clientId: A.id, // the phone may only use its own device id as clientId
    reconnectPeriod: 0,
    connectTimeout: 5000,
  })
  lives.push(a)
  const aGot: string[] = []
  a.on('message', (topic: string, m: Buffer) => aGot.push(`${topic} ${m.toString()}`))
  assert.ok((await subscribe(a, `pp/v1/d/${A.id}/#`)) < 128, 'control: own inbox can be subscribed')
  for (const filter of [`pp/v1/d/${P.id}/#`, `pp/v1/d/${C.id}/#`, `pp/v1/d/${Q.id}/#`, 'pp/v1/d/+/#', '#', '$SYS/#']) {
    const code = await subscribe(a, filter)
    assert.equal(code, 128, `3.1.1 subscribe to ${filter} should be rejected (0x80), broker returned ${code}`)
  }
  const q = lives.find((l) => (l.options as { username?: string }).username === Q.id)
  assert.ok(q, 'PC Q is connected to the relay')
  assert.equal(await publish(q, `pp/v1/d/${C.id}/from/${Q.id}/ctl`, 'be20-v4-to-C'), 'sent')
  const a5 = await connect(A)
  assert.equal(await publish(a5, `pp/v1/d/${P.id}/from/${A.id}/ctl`, 'be20-v4-to-P'), 'sent')
  assert.ok(await eventually(() => inbox[C.id].some((m) => m.endsWith('be20-v4-to-C'))), 'control: C received it')
  assert.ok(await eventually(() => inbox[P.id].some((m) => m.endsWith('be20-v4-to-P'))), 'control: P received it')
  await sleep(300)
  assert.deepEqual(
    aGot.filter((m) => m.includes('be20-v4-')),
    [],
    'the 3.1.1 phone cannot read messages in anyone else\'s inbox',
  )
})

test('BE-20 PC side (MQTT 5): publishing to unpaired devices, spoofing another sender and publishing to arbitrary topics are all rejected (135), the target receives nothing; subscribing to others\' topics is rejected too', async () => {
  // Earlier cases rotated A's credentials; reconnect A here. PC P uses one connection both to receive its inbox and to publish
  await listen(A)
  const p = await listen(P)
  const topics = [
    `pp/v1/d/${C.id}/from/${P.id}/ctl`, // unpaired phone (another account)
    `pp/v1/d/${Q.id}/from/${P.id}/ctl`, // another account's PC
    `pp/v1/d/${A.id}/from/${Q.id}/ctl`, // to the paired phone, but spoofing PC Q
    `pp/v1/d/${A.id}/from/${C.id}/ctl`, // to the paired phone, but spoofing phone C
    `pp/v1/d/${A.id}/ctl`, // under the paired phone's inbox but not under from/self
    `pp/v1/d/${C.id}/ctl`,
    `pp/v1/d/${P.id}/from/${A.id}/ctl`, // spoofing the phone writing to its own inbox
    'random/topic',
    '$CONTROL/dynamic-security/v1',
  ]
  for (const topic of topics) {
    const r = await publish(p, topic, 'be20-pc-stray-q1', 1)
    assert.match(r, new RegExp(`^rejected ${NOT_AUTHORIZED}`), `PC publishing to ${topic} should be rejected: ${r}`)
  }
  for (const topic of topics) await publish(p, topic, 'be20-pc-stray-q0', 0)
  // Control: the PC publishing to the paired phone's inbox in its own name is allowed and the phone receives it
  assert.equal(await publish(p, `pp/v1/d/${A.id}/from/${P.id}/ctl`, 'be20-pcok'), 'sent')
  assert.ok(await eventually(() => inbox[A.id].some((m) => m.endsWith('be20-pcok'))), 'control: A received it')
  await sleep(300)
  for (const d of [A, P, C, Q])
    assert.deepEqual(
      inbox[d.id].filter((m) => m.includes('be20-pc-stray')),
      [],
      `${d.id} did not receive the message the PC sent out of scope`,
    )
  for (const filter of [`pp/v1/d/${A.id}/#`, `pp/v1/d/${C.id}/#`, `pp/v1/d/${Q.id}/#`, 'pp/v1/d/+/#', '#']) {
    const code = await subscribe(p, filter)
    assert.equal(code, NOT_AUTHORIZED, `PC subscribing to ${filter} should be rejected, broker returned ${code}`)
  }
})
