// Retained messages of the daily suggestion, real broker.
//   A retained daily suggestion is published with an MQTT 5 message expiry interval, the broker deletes it when due, and a new subscriber after expiry gets nothing (control: before expiry it does);
//   the same daily topic accepts at most 1 publish per hour, beyond that the broker refuses (and warns).
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import {
  brokerConnect,
  Clock,
  deviceCredentials,
  emailLogin,
  makeApp,
  phoneFor,
  registerPc,
  resetDb,
  sleep,
} from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>
type Dev = { id: string; keys: import('./helpers.ts').DeviceKeys }

before(async () => {
  await resetDb()
  app = await makeApp(clock)
})
after(async () => {
  await app?.close()
})

async function connect(dev: Dev) {
  const cred = await deviceCredentials(app, dev)
  return brokerConnect(cred.mqtt_username, cred.mqtt_password)
}
async function retainedOn(dev: Dev, topic: string): Promise<string[]> {
  const live = await connect(dev)
  const got: string[] = []
  live.on('message', (t: string, m: Buffer, packet: { retain?: boolean }) => {
    if (t === topic && packet.retain && m.length > 0) got.push(m.toString())
  })
  await live.subscribeAsync(`pp/v1/d/${dev.id}/#`, { qos: 1 })
  await sleep(1200)
  await live.endAsync(true).catch(() => {})
  return got
}

test('LT1-BR1 a retained daily suggestion carries a message expiry interval: a new subscriber gets it before expiry, after expiry the broker deletes it and nothing is received', async () => {
  const s = await emailLogin(app, 'lt1-br1@example.com')
  const pc = await registerPc(app, s.access, 'lt1 br1')
  const phone = await phoneFor(app, s.access)
  const topic = `pp/v1/d/${phone.id}/from/${pc.id}/daily`
  const p = await connect(pc)
  await p.publishAsync(topic, 'batch-expiring', { qos: 1, retain: true, properties: { messageExpiryInterval: 3 } })
  await p.endAsync(true).catch(() => {})
  assert.deepEqual(await retainedOn(phone, topic), ['batch-expiring'], 'control: gettable before expiry')
  await sleep(3500)
  assert.deepEqual(await retainedOn(phone, topic), [], 'after the message expiry interval the broker should have deleted the retained message')
})

// Not built yet: the broker has no once-an-hour limit on the daily topic. Kept as a to-do so it still runs and shows.
test('LT1-BR2 a second publish to the same daily topic within an hour: the broker refuses it, the phone gets only the first', { todo: 'rate limiting on Mosquitto is not built yet: the test runs and reports, but does not fail the run' }, async () => {
  const s = await emailLogin(app, 'lt1-br2@example.com')
  const pc = await registerPc(app, s.access, 'lt1 br2')
  const phone = await phoneFor(app, s.access)
  const topic = `pp/v1/d/${phone.id}/from/${pc.id}/daily`
  const p = await connect(pc)
  await p.publishAsync(topic, 'batch-1', { qos: 1, retain: true })
  await p.publishAsync(topic, 'batch-2', { qos: 1, retain: true }).catch(() => {})
  await p.endAsync(true).catch(() => {})
  assert.deepEqual(await retainedOn(phone, topic), ['batch-1'], 'a second publish within an hour should be refused, the retained one is still the first')
})
