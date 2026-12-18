//   Deleting an account must clear all retained messages between the devices of that account; LT1-R1 tested only the "remove device" path.
//   The publish permission that pairing grants is pp/v1/d/<peer>/from/<self>/#, and the retained-message clearing handles only the daily topic; retained messages left on other subtopics
//   must also be cleared after unpairing (or retention simply not allowed), otherwise an attacker could stuff non-expiring retained messages into the broker. Real broker.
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
  testEnv,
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
// See whether a topic still holds a retained message: a deleted device can no longer connect itself, so on the test broker an observer is created with the admin identity of the dynamic-security plugin (only on the test-database broker, deleted after the test)
const OBS_USER = 'lt1-observer'
const OBS_PW = `obs-${Math.random().toString(36).slice(2)}`
async function dynsec(commands: unknown[]) {
  const e = testEnv()
  const admin = await brokerConnect(e.BROKER_ADMIN_USER!, e.BROKER_ADMIN_PASSWORD!)
  await admin.subscribeAsync('$CONTROL/dynamic-security/v1/response', { qos: 1 })
  const done = new Promise<void>((ok) => admin.on('message', () => ok()))
  await admin.publishAsync('$CONTROL/dynamic-security/v1', JSON.stringify({ commands }), { qos: 1 })
  await Promise.race([done, sleep(2000)])
  await admin.endAsync(true).catch(() => {})
}
async function retainedAt(topic: string): Promise<string[]> {
  const live = await brokerConnect(OBS_USER, OBS_PW)
  const got: string[] = []
  live.on('message', (t: string, m: Buffer, packet: { retain?: boolean }) => {
    if (t === topic && packet.retain && m.length > 0) got.push(m.toString())
  })
  await live.subscribeAsync(topic, { qos: 1 })
  await sleep(1200)
  await live.endAsync(true).catch(() => {})
  return got
}
before(async () => {
  await dynsec([
    { command: 'deleteClient', username: OBS_USER },
    { command: 'deleteRole', rolename: OBS_USER },
    {
      command: 'createRole',
      rolename: OBS_USER,
      acls: [
        { acltype: 'subscribePattern', topic: 'pp/v1/d/#', allow: true },
        { acltype: 'publishClientReceive', topic: 'pp/v1/d/#', allow: true },
      ],
    },
    { command: 'createClient', username: OBS_USER, password: OBS_PW, roles: [{ rolename: OBS_USER }] },
  ])
})
after(async () => {
  await dynsec([
    { command: 'deleteClient', username: OBS_USER },
    { command: 'deleteRole', rolename: OBS_USER },
  ])
})

test('LT1-R2 account deletion: the retained daily suggestion that the computer left in the phone inbox is cleared too', async () => {
  const s = await emailLogin(app, 'lt1-r2@example.com')
  const pc = await registerPc(app, s.access, 'lt1 r2')
  const phone = await phoneFor(app, s.access)
  const topic = `pp/v1/d/${phone.id}/from/${pc.id}/daily`
  const p = await connect(pc)
  await p.publishAsync(topic, 'daily-before-delete', { qos: 1, retain: true })
  await p.endAsync(true).catch(() => {})
  const seen = await retainedAt(topic)
  assert.deepEqual(
    seen,
    ['daily-before-delete'],
    `control: before deletion this retained message is on the broker (the observer can see it), actual ${JSON.stringify(seen)}`,
  )
  const del = await call(app, 'POST', '/v1/account/delete', { token: s.access, body: { confirm: 'DELETE' } })
  assert.equal(del.status, 204, del.raw)
  assert.deepEqual(await retainedAt(topic), [], 'after deletion this retained message must not be on the broker any more')
})

test('LT1-R3 unpairing (removing a computer): retained messages left on subtopics other than daily are cleared too', async () => {
  const s = await emailLogin(app, 'lt1-r3@example.com')
  const pc = await registerPc(app, s.access, 'lt1 r3')
  const phone = await phoneFor(app, s.access)
  const topic = `pp/v1/d/${phone.id}/from/${pc.id}/x/stuffing`
  const p = await connect(pc)
  await p.publishAsync(topic, 'stuffed', { qos: 1, retain: true })
  await p.endAsync(true).catch(() => {})
  const del = await call(app, 'DELETE', `/v1/devices/${pc.id}`, { token: s.access })
  assert.equal(del.status, 204, del.raw)
  assert.deepEqual(await retainedAt(topic), [], 'after removing the computer, the retained message it left on another subtopic is still on the broker')
})
