// BE-65: a crashed service restarts automatically and devices reconnect by themselves (local part; automatic recovery of a whole crashed cloud machine relies on EC2 auto recovery and cannot be verified here).
// Runs in the e2e container of the deploy tests: kill the main process inside a container (simulating a crash) and watch docker bring it back per restart: unless-stopped,
// the health check turn healthy again, and the device (an MQTT client that reconnects on its own, like the app) reconnect and receive new messages.
// What is tested:
//   1. The account service process is killed: the container restarts and becomes healthy; the device can call the API again (fetch relay credentials).
//   2. The broker is killed: the container restarts; connected devices reconnect on their own and receive later messages; the account service admin connection to the broker also recovers (it can still issue credentials).
//   3. PostgreSQL is killed: the container restarts; the account service recovers without a restart (health check back to healthy, API usable).
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import type mqtt from 'mqtt'
import { sleep } from '../helpers.ts'
import {
  api,
  crash,
  credentials,
  type Device,
  inspect,
  internalConnect,
  internalGet,
  registerPhone,
  relayConnect,
  secret,
  signup,
  testEmail,
  waitFor,
} from './remote.ts'

let phone: Device
const clients: mqtt.MqttClient[] = []

before(async () => {
  phone = await registerPhone(await signup(testEmail('restart')))
})
after(async () => {
  for (const c of clients) await c.endAsync(true).catch(() => {})
})

async function healthyAfterRestart(service: string, before: number) {
  await waitFor(`${service} restarts automatically`, () => inspect(service).restarts > before)
  await waitFor(`${service} is healthy again`, () => inspect(service).health === 'healthy')
}

test('BE-65 account service process killed: container restarts and becomes healthy, a device can call the API again', async () => {
  const before = inspect('account').restarts
  assert.equal(inspect('account').health, 'healthy')
  crash('account', 'node')
  await healthyAfterRestart('account', before)
  await waitFor('reachable through the reverse proxy again', async () => (await api('GET', '/v1/server-config')).status === 200, 60_000)
  const cred = await credentials(phone)
  assert.ok(cred.mqtt_password)
})

test('BE-65 broker killed: container restarts, the device reconnects by itself and gets later messages; the account service admin connection recovers too', async () => {
  const cred = await credentials(phone)
  const dev = await relayConnect(cred.mqtt_username, cred.mqtt_password, { reconnectPeriod: 500 })
  clients.push(dev)
  // Count events instead of polling connected: the broker is back within a second or two and the device reconnects half a second later, so polling would miss the disconnect
  let connects = 0
  let closes = 0
  dev.on('connect', () => connects++)
  dev.on('close', () => closes++)
  const got: string[] = []
  dev.on('message', (_t, m) => got.push(m.toString()))
  await dev.subscribeAsync(`pp/v1/d/${phone.id}/#`, { qos: 1 })

  const before = inspect('mosquitto').restarts
  // Start watching the account service internal port before the kill: while the broker is gone, /healthz must return 503 and pp_dependency_up{broker} must be 0
  let saw503 = false
  let sawBrokerDown = false
  let watching = true
  const watcher = (async () => {
    while (watching) {
      const [h, m] = await Promise.all([
        internalGet('/healthz').catch(() => null),
        internalGet('/metrics').catch(() => null),
      ])
      if (h?.status === 503) saw503 = true
      if (m && /^pp_dependency_up\{dependency="broker"\} 0$/m.test(m.text)) sawBrokerDown = true
      await sleep(100)
    }
  })()
  crash('mosquitto', 'mosquitto')
  await waitFor('device notices the disconnect', () => closes >= 1, 30_000)
  await healthyAfterRestart('mosquitto', before)
  await waitFor('device reconnects by itself', () => dev.connected && connects >= 1, 60_000)
  // After reconnecting mqtt.js resubscribes; wait a moment for the subscription ack
  await sleep(1000)
  const svc = await internalConnect('account-service', secret('broker_service_password'))
  clients.push(svc)
  await waitFor(
    'new message received after reconnecting',
    async () => {
      await svc.publishAsync(`pp/v1/d/${phone.id}/from/e2e/after-restart`, 'after', { qos: 1 })
      await sleep(500)
      return got.includes('after')
    },
    30_000,
  )
  watching = false
  await watcher
  assert.ok(saw503, 'while the broker was gone, /healthz returned 503')
  assert.ok(sawBrokerDown, 'while the broker was gone, pp_dependency_up{dependency="broker"} was 0')
  // The account service did not restart and reconnects to the broker itself: issuing credentials needs changing the password on the broker (dynamic-security plugin), so success means the admin connection recovered
  assert.equal(inspect('account').health, 'healthy')
  await waitFor(
    'account service broker admin connection recovered',
    async () => {
      await credentials(phone)
      return true
    },
    60_000,
  )
})

test('BE-65 PostgreSQL killed: the account service reports unhealthy (/healthz 503, pp_dependency_up=0), recovers by itself after the database restarts, no restart needed', async () => {
  const before = inspect('postgres').restarts
  const accountRestarts = inspect('account').restarts
  // Start watching the internal port before the kill: the database is back within seconds and Docker health status (checked every 15 s, 3 in a row) cannot change in time, so look at /healthz and the metrics directly
  let saw503 = false
  let sawDbDown = false
  let watching = true
  const watcher = (async () => {
    while (watching) {
      const [h, m] = await Promise.all([
        internalGet('/healthz').catch(() => null),
        internalGet('/metrics').catch(() => null),
      ])
      if (h?.status === 503 && /"status":"unavailable"/.test(h.text)) saw503 = true
      if (m && /^pp_dependency_up\{dependency="database"\} 0$/m.test(m.text)) sawDbDown = true
      await sleep(100)
    }
  })()
  crash('postgres', 'postgres')
  await healthyAfterRestart('postgres', before)
  await waitFor('account service healthy again', () => inspect('account').health === 'healthy', 90_000)
  await waitFor(
    'API usable (needs the database)',
    async () => {
      await credentials(phone)
      return true
    },
    60_000,
  )
  watching = false
  await watcher
  assert.ok(saw503, 'while the database was gone, /healthz returned 503')
  assert.ok(sawDbDown, 'while the database was gone, pp_dependency_up{dependency="database"} was 0')
  const after = await internalGet('/healthz')
  assert.equal(after.status, 200, '/healthz is 200 again after the database is back')
  assert.equal(inspect('account').restarts, accountRestarts, 'the account service reconnected to the database by itself, no restart needed')
})
