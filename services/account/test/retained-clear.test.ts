// When pairing is removed, the retained messages between that pair are cleared.
// The code is src/pairings/service.ts unpairDevice -> broker.clearRetained(dailyTopic(...)); it had no test guarding it.
// A computer publishes a retained daily suggestion into the phone inbox (pp/v1/d/{phone}/from/{computer}/daily), the phone re-subscribes and receives it (control);
// after the computer is removed from the account, the phone subscribing to its own inbox again must not receive that retained message any more.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import {
  brokerConnect,
  Clock,
  call,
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

// Connect fresh, subscribe to its own inbox, receive for 1.5 seconds, return the retained messages received
async function retainedFor(dev: Dev): Promise<string[]> {
  const live = await connect(dev)
  const got: string[] = []
  live.on('message', (topic: string, m: Buffer, packet: { retain?: boolean }) => {
    if (packet.retain && m.length > 0) got.push(`${topic} ${m.toString()}`)
  })
  await live.subscribeAsync(`pp/v1/d/${dev.id}/#`, { qos: 1 })
  await sleep(1500)
  await live.endAsync(true).catch(() => {})
  return got
}

test('LT1-R1 remove a computer: the retained message it left in the phone inbox (the daily suggestion) is cleared too', async () => {
  const s = await emailLogin(app, 'lt1-retained@example.com')
  const pc = await registerPc(app, s.access, 'lt1 computer')
  const phone = await phoneFor(app, s.access)
  const topic = `pp/v1/d/${phone.id}/from/${pc.id}/daily`
  const p = await connect(pc)
  await p.publishAsync(topic, 'daily-batch-1', { qos: 1, retain: true })
  await p.endAsync(true).catch(() => {})
  const before = await retainedFor(phone)
  assert.ok(
    before.some((x) => x === `${topic} daily-batch-1`),
    `control: before removal the phone should receive the retained message, got ${JSON.stringify(before)}`,
  )
  const del = await call(app, 'DELETE', `/v1/devices/${pc.id}`, { token: s.access })
  assert.equal(del.status, 204, del.raw)
  const afterRemove = await retainedFor(phone)
  assert.deepEqual(
    afterRemove.filter((x) => x.startsWith(topic)),
    [],
    'after the computer is removed there should be no retained message of it any more',
  )
})
