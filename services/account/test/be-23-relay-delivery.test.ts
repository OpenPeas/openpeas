// BE-23: acknowledgement and resend, expired messages not executed, backlog received after reconnect (answers are not lost or duplicated; expired ones are not executed; backlog arrives after the network returns).
// Only the half the server can guarantee is tested here (broker started by selfcheck.sh with the dynamic security plugin, real credentials issued by the account service):
//   1. Messages sent to a device while it is disconnected are queued on the relay and received in sending order after reconnecting (same client id, persistent session):
//      PC -> phone QoS 1 (phone uses an MQTT 3.1.1 persistent session), phone -> PC QoS 0 (PC uses MQTT 5, session expiry 1 hour;
//      the broker has queue_qos0_messages, so QoS 0 is queued while offline too).
//   2. Acknowledgement and resend at the relay level: disconnect after receiving QoS 1 without PUBACK, the broker resends after reconnecting (with dup),
//      same order; acknowledged messages are not received again after reconnecting.
//   3. Expiry at the relay level: for messages with an MQTT 5 message expiry interval, the broker no longer delivers once the device has been offline longer than that; unexpired ones are delivered as usual.
// Not tested here (desktop and phone side): the application-level msg.ack (record first, then acknowledge),
// resend at 2, 4, 8 seconds without acknowledgement, de-duplication by msg_id so it runs once, expires_at in the envelope passed means no execution and no acknowledgement.
// How long and how many messages are queued offline is tested in be-22-relay-offline.test.ts.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import mqtt from 'mqtt'
import {
  Clock,
  claimPc,
  deviceCredentials,
  emailLogin,
  makeApp,
  type Pc,
  type Phone,
  registerPhone,
  resetDb,
  sleep,
  testEnv,
} from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>
let phone: Phone
let pc: Pc
let phoneCred: { mqtt_username: string; mqtt_password: string }
let pcCred: { mqtt_username: string; mqtt_password: string }
const opened: mqtt.MqttClient[] = []

// Phone: MQTT 3.1.1 persistent session (apps/mobile/src/relay/mqttLink.ts); PC: MQTT 5, session expiry 1 hour (apps/desktop/core/src/app.ts)
type Kind = { protocolVersion: 4 | 5; properties?: { sessionExpiryInterval: number } }
const PHONE: Kind = { protocolVersion: 4 }
const PC: Kind = { protocolVersion: 5, properties: { sessionExpiryInterval: 3600 } }

type Got = { payload: string; dup: boolean }

// Connect with device credentials (persistent session, clean = false); the message listener is attached before connecting so no queued message is missed.
// noAck: record a received QoS 1 message without sending PUBACK (simulates disconnecting before acknowledging).
function connect(
  cred: { mqtt_username: string; mqtt_password: string },
  clientId: string,
  kind: Kind,
  got: Got[],
  opts: { noAck?: boolean } = {},
): Promise<{ client: mqtt.MqttClient; sessionPresent: boolean }> {
  return new Promise((resolve, reject) => {
    const client = mqtt.connect(testEnv().BROKER_URL ?? '', {
      username: cred.mqtt_username,
      password: cred.mqtt_password,
      clientId,
      clean: false,
      protocolVersion: kind.protocolVersion,
      properties: kind.properties,
      reconnectPeriod: 0,
      connectTimeout: 5000,
    })
    opened.push(client)
    // mqtt.js hands a received QoS 1 message to handleMessage first and sends PUBACK only after its callback; without the callback it never acknowledges (same for 3.1.1 and 5)
    if (opts.noAck) client.handleMessage = () => {}
    client.on('message', (_t, m, packet) => got.push({ payload: m.toString(), dup: !!packet.dup }))
    client.once('connect', (ack) => resolve({ client, sessionPresent: !!ack.sessionPresent }))
    client.once('error', reject)
  })
}

// The device subscribes to its own inbox, then disconnects (goes offline)
async function goOffline(cred: typeof phoneCred, clientId: string, kind: Kind, inbox: string) {
  const { client } = await connect(cred, clientId, kind, [])
  await client.subscribeAsync(inbox, { qos: 1 })
  await client.endAsync()
}

// The other end publishes with its own credentials (clean session, leaves after publishing)
async function send(
  cred: typeof phoneCred,
  topic: string,
  payloads: string[],
  qos: 0 | 1,
  props?: { messageExpiryInterval: number },
) {
  const c = await mqtt.connectAsync(testEnv().BROKER_URL ?? '', {
    username: cred.mqtt_username,
    password: cred.mqtt_password,
    clientId: cred.mqtt_username === pc.id ? `pc-${pc.id}` : cred.mqtt_username,
    protocolVersion: 5,
    clean: true,
    reconnectPeriod: 0,
    connectTimeout: 5000,
  })
  try {
    for (const p of payloads) await c.publishAsync(topic, p, { qos, ...(props ? { properties: props } : {}) })
  } finally {
    await c.endAsync()
  }
}

async function waitFor(got: Got[], n: number, ms = 3000) {
  for (let i = 0; i < ms / 50 && got.length < n; i++) await sleep(50)
}

// A device may only connect with its bound clientId (phone: device id, PC: pc-device id); tests share one persistent session,
// so each test's goOffline connects once first to drain the queued messages left by the previous one
const cid = (name: string) => (name === 'pc' ? `pc-${pc.id}` : phone.id)
const toPhone = () => `pp/v1/d/${phone.id}/from/${pc.id}/ctl`
const toPc = () => `pp/v1/d/${pc.id}/from/${phone.id}/ctl`

before(async () => {
  await resetDb()
  app = await makeApp(clock)
  const login = await emailLogin(app, 'be23@example.com')
  phone = await registerPhone(app, login.access)
  pc = await claimPc(app, login.access, phone)
  phoneCred = await deviceCredentials(app, phone)
  pcCred = await deviceCredentials(app, pc)
})
after(async () => {
  for (const c of opened) await c.endAsync(true).catch(() => {})
  await app?.close()
})

test('BE-23 messages the PC sends as QoS 1 while the phone is disconnected are queued on the relay and all received in order after the phone reconnects', async () => {
  const id = cid('phone')
  await goOffline(phoneCred, id, PHONE, `pp/v1/d/${phone.id}/#`)
  const sent = ['p1', 'p2', 'p3', 'p4', 'p5']
  await send(pcCred, toPhone(), sent, 1)
  const got: Got[] = []
  const back = await connect(phoneCred, id, PHONE, got)
  assert.equal(back.sessionPresent, true, 'persistent session still present')
  await waitFor(got, sent.length)
  await sleep(200)
  assert.deepEqual(
    got.map((g) => g.payload),
    sent,
    'none missing, none extra, same order as sent',
  )
  await back.client.endAsync()
})

test('BE-23 messages the phone sends as QoS 0 while the PC is disconnected are also queued on the relay and all received in order after the PC reconnects', async () => {
  const id = cid('pc')
  await goOffline(pcCred, id, PC, `pp/v1/d/${pc.id}/#`)
  const sent = ['c1', 'c2', 'c3']
  await send(phoneCred, toPc(), sent, 0)
  const got: Got[] = []
  const back = await connect(pcCred, id, PC, got)
  assert.equal(back.sessionPresent, true)
  await waitFor(got, sent.length)
  await sleep(200)
  assert.deepEqual(
    got.map((g) => g.payload),
    sent,
  )
  await back.client.endAsync()
})

test('BE-23 disconnect after receiving QoS 1 without acknowledging: the relay resends after reconnect (dup set, same order); acknowledged ones are not received again', async () => {
  const id = cid('noack')
  const first: Got[] = []
  const live = await connect(phoneCred, id, PHONE, first, { noAck: true })
  await live.client.subscribeAsync(`pp/v1/d/${phone.id}/#`, { qos: 1 })
  const sent = ['r1', 'r2', 'r3']
  await send(pcCred, toPhone(), sent, 1)
  await waitFor(first, 1)
  assert.equal(first[0]?.payload, 'r1', 'received the first one while online (not acknowledged)')
  // Disconnect (no DISCONNECT sent, as if the network dropped)
  live.client.end(true)
  await sleep(200)

  const second: Got[] = []
  const back = await connect(phoneCred, id, PHONE, second)
  await waitFor(second, sent.length)
  await sleep(200)
  assert.deepEqual(
    second.map((g) => g.payload),
    sent,
    'the unacknowledged one is resent, the ones queued behind follow, same order',
  )
  assert.equal(second[0].dup, true, 'the one already sent once is marked dup (the receiver de-duplicates by msg_id)')
  // This time everything is acknowledged (mqtt.js sends PUBACK automatically): disconnect normally and reconnect, nothing more arrives
  await back.client.endAsync()
  const third: Got[] = []
  const again = await connect(phoneCred, id, PHONE, third)
  await sleep(600)
  assert.deepEqual(third, [], 'acknowledged messages are not resent')
  await again.client.endAsync()
})

test('BE-23 messages expire on the relay: when the device is offline longer than the message expiry the broker no longer delivers; unexpired ones are delivered as usual', async () => {
  const id = cid('expiry')
  await goOffline(phoneCred, id, PHONE, `pp/v1/d/${phone.id}/#`)
  await send(pcCred, toPhone(), ['expire-in-1s'], 1, { messageExpiryInterval: 1 })
  await send(pcCred, toPhone(), ['expire-in-60s'], 1, { messageExpiryInterval: 60 })
  await send(pcCred, toPhone(), ['no-expiry'], 1)
  await sleep(2200) // the broker uses real time
  const got: Got[] = []
  const back = await connect(phoneCred, id, PHONE, got)
  await waitFor(got, 2)
  await sleep(400)
  assert.deepEqual(
    got.map((g) => g.payload),
    ['expire-in-60s', 'no-expiry'],
    'the expired one is not delivered, the rest are delivered in order',
  )
  await back.client.endAsync()
})
