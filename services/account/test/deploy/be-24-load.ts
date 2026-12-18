// BE-24 load test, one lane (the outer script starts several e2e containers at once, each runs one lane with its own IP, so rate limits count per container just like real computers).
// Reads the output of be-24-setup.ts from stdin, takes share number SHARD (of SHARDS) of the accounts, and stays online DURATION seconds the way real computers and phones do:
//   computer: get relay credentials -> connect via wss://domain/mqtt and subscribe to its own inbox -> every HEARTBEAT seconds send a QoS1 heartbeat to the paired phone;
//         at the same time keep long-polling GET /v1/access-requests?wait=25 (each time asking for a challenge and signing it with the device key, like the Rust core), which also makes it count as "online".
//   phone: connect, subscribe to its own inbox, count the heartbeats received and their latency.
// Finally prints one JSON result line (summed up by the outer script). Changes no data; each side disconnects when done.
import { createPrivateKey } from 'node:crypto'
import { createInterface } from 'node:readline'
import type mqtt from 'mqtt'
import { actionMessage, challengeMessage, signWith } from '../helpers.ts'
import { api, relayConnect } from './remote.ts'

const SHARD = Number(process.env.SHARD ?? 0)
const SHARDS = Number(process.env.SHARDS ?? 1)
const DURATION = Number(process.env.DURATION ?? 300) * 1000
const RAMP = Number(process.env.RAMP ?? 60) * 1000
const HEARTBEAT = Number(process.env.HEARTBEAT ?? 10) * 1000

type Dev = { id: string; sign: import('node:crypto').KeyObject }
const accounts: { phone: Dev; pcs: Dev[] }[] = []
let line = 0
for await (const l of createInterface({ input: process.stdin })) {
  if (!l.trim()) continue
  if (line++ % SHARDS !== SHARD) continue
  const a = JSON.parse(l)
  const dev = (d: { id: string; sign: string }): Dev => ({ id: d.id, sign: createPrivateKey(d.sign) })
  accounts.push({ phone: dev(a.phone), pcs: a.pcs.map(dev) })
}

const stats = {
  shard: SHARD,
  pcs: 0,
  phones: 0,
  mqttConnected: 0,
  mqttConnectFail: 0,
  mqttReconnects: 0,
  hbSent: 0,
  hbAcked: 0,
  hbReceived: 0,
  hbLatencyMs: [] as number[],
  challengeMs: [] as number[],
  tokenMs: [] as number[],
  longPolls: 0,
  http: {} as Record<string, number>,
  errors: [] as string[],
}
const countStatus = (s: number) => {
  stats.http[s] = (stats.http[s] ?? 0) + 1
}
const note = (e: unknown) => {
  if (stats.errors.length < 20) stats.errors.push(String((e as Error)?.message ?? e).slice(0, 200))
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let running = true

async function challenge(d: Dev): Promise<string> {
  const t = Date.now()
  const c = await api('POST', `/v1/devices/${d.id}/challenge`)
  stats.challengeMs.push(Date.now() - t)
  countStatus(c.status)
  if (c.status !== 200) throw new Error(`challenge ${c.status}`)
  return c.body.nonce
}

async function creds(d: Dev) {
  const nonce = await challenge(d)
  const t = Date.now()
  const r = await api('POST', `/v1/devices/${d.id}/token`, {
    body: { nonce, signature: signWith(d.sign, challengeMessage(d.id, nonce)) },
  })
  stats.tokenMs.push(Date.now() - t)
  countStatus(r.status)
  if (r.status !== 200) throw new Error(`token ${r.status} ${r.raw.slice(0, 120)}`)
  return r.body as { mqtt_username: string; mqtt_password: string }
}

async function connect(d: Dev): Promise<mqtt.MqttClient | null> {
  try {
    const c = await creds(d)
    // What is under load is the computer: a computer may only use pc-<device id> as clientId
    const m = await relayConnect(c.mqtt_username, c.mqtt_password, {
      reconnectPeriod: 2000,
      clientId: `pc-${c.mqtt_username}`,
    })
    m.on('reconnect', () => stats.mqttReconnects++)
    await m.subscribeAsync(`pp/v1/d/${d.id}/#`, { qos: 1 })
    stats.mqttConnected++
    return m
  } catch (e) {
    stats.mqttConnectFail++
    note(e)
    return null
  }
}

async function pcLoop(pc: Dev, phone: Dev, startAt: number) {
  await sleep(startAt)
  stats.pcs++
  const m = await connect(pc)
  const hb = m
    ? setInterval(() => {
        if (!running) return // no more sending at the end (the phone is about to disconnect and would not receive it anyway)
        stats.hbSent++
        m.publishAsync(`pp/v1/d/${phone.id}/from/${pc.id}/hb`, String(Date.now()), { qos: 1 })
          .then(() => stats.hbAcked++)
          .catch(note)
      }, HEARTBEAT)
    : null
  while (running) {
    try {
      const nonce = await challenge(pc)
      const path = '/v1/access-requests'
      const r = await api('GET', `${path}?wait=25`, {
        headers: {
          'x-device-id': pc.id,
          'x-nonce': nonce,
          'x-signature': signWith(pc.sign, actionMessage(pc.id, nonce, 'GET', path)),
        },
      })
      countStatus(r.status)
      stats.longPolls++
      if (r.status !== 200) await sleep(5000)
    } catch (e) {
      note(e)
      await sleep(5000)
    }
  }
  if (hb) clearInterval(hb)
  await m?.endAsync(true).catch(() => {})
}

async function phoneLoop(phone: Dev, startAt: number) {
  await sleep(startAt)
  stats.phones++
  const m = await connect(phone)
  if (!m) return
  m.on('message', (_t, p) => {
    stats.hbReceived++
    const sent = Number(p.toString())
    if (sent) stats.hbLatencyMs.push(Date.now() - sent)
  })
  while (running) await sleep(1000)
  await sleep(5000) // after heartbeats stop, wait 5 more seconds to collect what is still in flight
  await m.endAsync(true).catch(() => {})
}

const all: Promise<void>[] = []
const total = accounts.reduce((n, a) => n + a.pcs.length + 1, 0)
let k = 0
for (const a of accounts) {
  all.push(phoneLoop(a.phone, (RAMP * k++) / total))
  for (const pc of a.pcs) all.push(pcLoop(pc, a.phone, (RAMP * k++) / total))
}
await sleep(RAMP + DURATION)
running = false
await Promise.race([Promise.all(all), sleep(40_000)])

const pct = (xs: number[], p: number) => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]
}
const sum = (xs: number[]) => ({
  n: xs.length,
  p50: pct(xs, 50),
  p95: pct(xs, 95),
  p99: pct(xs, 99),
  max: pct(xs, 100),
})
console.log(
  JSON.stringify({
    ...stats,
    hbLatencyMs: sum(stats.hbLatencyMs),
    challengeMs: sum(stats.challengeMs),
    tokenMs: sum(stats.tokenMs),
  }),
)
process.exit(0)
