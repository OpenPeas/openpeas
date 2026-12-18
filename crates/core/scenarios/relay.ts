// The Rust core against a real Mosquitto: reruns the reliability scenarios.
// The desktop MQTT client library changed (Node MQTT.js -> Rust rumqttc), so the desktop-side scenarios all need a rerun.
//
// Local only: the Mosquitto from Homebrew; config, passwords, topic permissions and persistence live in a temp dir, deleted afterwards.
// - Desktop: the real `couchship-core run`, connected to the broker through a proxy that can delay, drop and black-hole (the desktop link is what is under test).
// - Phone: the phone's own sync core (apps/mobile/src/sync/core.ts) and MQTT client (WebSocket), straight to the broker.
// - Plugin: a fake plugin sends HTTP over the real local socket (report windows, raise cards, fetch answers).
//
// Usage: cargo build -p pocketpane-core first, then node crates/core/scenarios/relay.ts (Node 26).
// Results print one line per scenario.

import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { newKeyPair } from '../../../apps/mobile/src/crypto/e2e.ts'
import { connectMqtt } from '../../../apps/mobile/src/relay/mqttClient.ts'
import { SyncCore } from '../../../apps/mobile/src/sync/core.ts'
import { chaosProxy } from '../../../spikes/mqtt-relay/chaos.mjs'

const ROOT = new URL('../../../', import.meta.url).pathname
const CORE = `${ROOT}target/debug/couchship-core`
const DIR = process.env.PP_SCN_DIR ?? `/tmp/ppr-${process.pid}`
const TCP = Number(process.env.PP_SCN_TCP ?? 18761)
const WS = TCP + 1
const PROXY = TCP + 2
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64')
const results: Record<string, unknown> = {}
const failed: string[] = []
// A step passes when every card was taken exactly once (no other outcome) and its own check holds:
// the run exits 1 when any step did not.
const report = (name: string, data: Record<string, unknown>, extra = true) => {
  results[name] = data
  const other = data.other as unknown[] | undefined
  const pass = extra && (other === undefined || (other.length === 0 && (data.applied as number) > 0))
  if (!pass) failed.push(name)
  console.log(name, JSON.stringify(data), pass ? 'PASS' : 'FAIL')
}
async function until(fn: () => boolean | Promise<boolean>, ms: number, step = 50): Promise<number | null> {
  const t = Date.now()
  while (Date.now() - t < ms) {
    if (await fn()) return Date.now() - t
    await sleep(step)
  }
  return null
}
const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]
const p95 = (a: number[]) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * 0.95))]

// ------------------------------------------------------------------ devices and broker
const pcKeys = newKeyPair()
const phoneKeys = newKeyPair()
const PC = `d_pc_${randomUUID().slice(0, 8)}`
const PHONE = `d_phone_${randomUUID().slice(0, 8)}`

rmSync(DIR, { recursive: true, force: true })
mkdirSync(`${DIR}/broker/data`, { recursive: true })
writeFileSync(`${DIR}/broker/passwd`, '', { mode: 0o600 })
for (const u of ['pc', 'phone', 'stranger'])
  execFileSync('/opt/homebrew/bin/mosquitto_passwd', ['-b', `${DIR}/broker/passwd`, u, `pw-${u}`])
// Topic permissions: the desktop reads its own inbox and writes to its own phone; the phone the other way round.
writeFileSync(
  `${DIR}/broker/acl`,
  `user pc\ntopic read pp/v1/d/${PC}/#\ntopic write pp/v1/d/${PHONE}/from/${PC}/#\n` +
    `user phone\ntopic read pp/v1/d/${PHONE}/#\ntopic write pp/v1/d/${PC}/from/${PHONE}/#\n` +
    `user stranger\ntopic read pp/v1/d/stranger/#\n`,
)
writeFileSync(
  `${DIR}/broker/mosquitto.conf`,
  `per_listener_settings false\nallow_anonymous false\npassword_file ${DIR}/broker/passwd\nacl_file ${DIR}/broker/acl\n` +
    `persistence true\npersistence_location ${DIR}/broker/data/\nautosave_interval 1\nmax_queued_messages 10000\nqueue_qos0_messages true\n` +
    `listener ${TCP} 127.0.0.1\nprotocol mqtt\nlistener ${WS} 127.0.0.1\nprotocol websockets\nlog_dest file ${DIR}/broker/broker.log\nlog_type all\nlog_timestamp_format %H:%M:%S\n`,
)
let broker: ChildProcess
const startBroker = async () => {
  broker = spawn('/opt/homebrew/sbin/mosquitto', ['-c', `${DIR}/broker/mosquitto.conf`], { stdio: 'ignore' })
  await sleep(400)
}
const killBroker = (sig: NodeJS.Signals = 'SIGKILL') =>
  new Promise<void>((ok) => {
    broker.once('exit', () => ok())
    broker.kill(sig)
  })
await startBroker()
const proxy = chaosProxy({ listen: PROXY, target: TCP })

// ------------------------------------------------------------------ the core
writeFileSync(
  `${DIR}/core.json`,
  JSON.stringify({
    data_dir: `${DIR}/core`,
    me: { id: PC, agree_priv: b64(pcKeys.privateKey) },
    phones: [{ id: PHONE, agree_pub: b64(phoneKeys.publicKey) }],
    relay: { url: `mqtt://127.0.0.1:${PROXY}`, username: 'pc', password: 'pw-pc', keep_alive_s: 10 },
    label: 'Scenario test computer',
  }),
)
let core: ChildProcess
const startCore = async () => {
  core = spawn(CORE, ['run', '--config', `${DIR}/core.json`], { stdio: ['ignore', 'ignore', 'pipe'] })
  core.stderr?.on('data', (d) => process.env.PP_TRACE && process.stderr.write(`[core] ${d}`))
  await until(() => {
    try {
      execFileSync('test', ['-S', SOCK])
      return true
    } catch {
      return false
    }
  }, 5000)
  await sleep(300)
}
const killCore = (sig: NodeJS.Signals = 'SIGKILL') =>
  new Promise<void>((ok) => {
    core.once('exit', () => ok())
    core.kill(sig)
  })
const SOCK = `${DIR}/core/run/plugin.sock`

// ------------------------------------------------------------------ the fake plugin
// biome-ignore lint/suspicious/noExplicitAny: the core's JSON replies, read field by field in a test script
function req(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
  return new Promise((resolve) => {
    const data = body === undefined ? undefined : JSON.stringify(body)
    const r = http.request(
      {
        socketPath: SOCK,
        method,
        path,
        headers: { 'content-type': 'application/json', ...(data ? { 'content-length': Buffer.byteLength(data) } : {}) },
      },
      (res) => {
        let s = ''
        res.on('data', (c) => (s += c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, json: s ? JSON.parse(s) : null }))
      },
    )
    r.on('error', () => resolve({ status: 0, json: null }))
    if (data) r.write(data)
    r.end()
  })
}
const instance = randomUUID()
const hello = () =>
  req('POST', '/v1/hello', {
    window: 'w1',
    instance,
    bridge: 1,
    plugin_version: 'scenario',
    cwd: '/work/scenario',
    surface: 'terminal',
  })
/** Raise a card; returns a Promise that settles when the plugin gets the answer (or lets go), with the time it got it. */
function raiseCard(id: string) {
  return (async () => {
    for (;;) {
      const r = await req('POST', '/v1/cards', {
        window: 'w1',
        instance,
        card_id: id,
        tool: 'Bash',
        input: { command: `echo ${id}` },
      })
      if (r.status === 200) break
      if (r.status === 409) await hello()
      else await sleep(200) // core is down: a real plugin lets go and the window asks as usual; here we wait for it to come back
    }
    for (;;) {
      const r = await req('GET', `/v1/cards/${id}/decision?wait=20000`)
      if (r.status === 200 && r.json.state === 'decided') return { at: Date.now(), decision: r.json.decision }
      if (r.status === 200 && r.json.state === 'pass') return { at: Date.now(), decision: null }
      if (r.status === 409) {
        await hello()
        await req('POST', '/v1/cards', {
          window: 'w1',
          instance,
          card_id: id,
          tool: 'Bash',
          input: { command: `echo ${id}` },
        })
      }
      if (r.status !== 200) await sleep(200)
    }
  })()
}

// ------------------------------------------------------------------ the phone
const toPc = `pp/v1/d/${PC}/from/${PHONE}/ctl`
let link: ReturnType<typeof connectMqtt>
const phone = new SyncCore({
  me: { id: PHONE, agreePriv: phoneKeys.privateKey },
  myAgreePub: phoneKeys.publicKey,
  pc: { id: PC, agreePub: pcKeys.publicKey },
  topicToPc: toPc,
  publish: (t, p) => link.publish(t, p),
  now: () => Date.now(),
})
link = connectMqtt({
  url: `ws://127.0.0.1:${WS}`,
  clientId: PHONE,
  username: 'phone',
  password: 'pw-phone',
  subscribe: [{ topic: `pp/v1/d/${PHONE}/#`, qos: 1 }],
  onMessage: (t, p) => phone.receive(t, p),
  onStatus: (up) => up && phone.onConnected(),
  reconnectMinMs: 200,
  reconnectMaxMs: 2000,
})
const ticker = setInterval(() => phone.tick(), 200)
const answers = new Map<string, string>() // card → answer msg id
const hold = new Set<string>() // the phone does not answer these cards; the scenario answers them itself
/** The phone answers (allow) as soon as it sees a card. */
const autoAnswer = setInterval(() => {
  for (const c of phone.ledger.cards)
    if (!answers.has(c.id) && !hold.has(c.id)) answers.set(c.id, phone.answer(c.id, 'allow'))
}, 20)
const outcome = (card: string) => {
  const id = answers.get(card)
  const s = id ? phone.statusOf(id) : undefined
  return s?.kind === 'done' ? s.result.outcome : s?.kind
}

// ------------------------------------------------------------------ scenarios
/** PP_ONLY=4,4,4: run only these scenarios (repeats allowed). */
const ONLY = process.env.PP_ONLY?.split(',').map(Number)
const want = (n: number) => !ONLY || ONLY.includes(n)
await startCore()
await hello()
await until(() => phone.ledger.version > 0 && phone.pcOnline(), 10_000)

/** n cards one after another, the phone answers each and the plugin fetches it; returns the milliseconds from raising each card to the plugin getting its answer. */
async function cards(prefix: string, n: number, gapMs = 0) {
  const times: number[] = []
  const all: Promise<void>[] = []
  for (let i = 0; i < n; i++) {
    const id = `${prefix}_${i}`
    const t = Date.now()
    all.push(raiseCard(id).then((r) => void times.push(r.at - t)))
    if (gapMs) await sleep(gapMs)
  }
  await Promise.all(all)
  return times
}
const exactlyOnce = async (prefix: string, n: number) => {
  await until(() => [...Array(n).keys()].every((i) => outcome(`${prefix}_${i}`) === 'applied'), 30_000)
  const out = [...Array(n).keys()].map((i) => outcome(`${prefix}_${i}`))
  return { applied: out.filter((o) => o === 'applied').length, other: out.filter((o) => o !== 'applied') }
}

// 1 Confirm: 20 cards, each exactly once
if (want(1)) {
  const t = await cards('a', 20)
  report('C5-1_ack', { cards: 20, medianMs: median(t), p95Ms: p95(t), ...(await exactlyOnce('a', 20)) })
}

// 2 Core down: the core is off when the phone answers; once it is back the answer arrives and runs only once
if (want(2)) {
  hold.add('b_0')
  await req('POST', '/v1/cards', { window: 'w1', instance, card_id: 'b_0', tool: 'Bash', input: { command: 'echo b' } })
  await until(() => phone.ledger.cards.some((c) => c.id === 'b_0'), 5000)
  await killCore('SIGTERM')
  answers.set('b_0', phone.answer('b_0', 'allow'))
  await sleep(6000)
  const whileDown = outcome('b_0')
  const t = Date.now()
  await startCore()
  const r = await raiseCard('b_0') // plugin says hello again, registers the same card again, fetches the answer
report('C5-2_core_away', {
    phoneAfter6s: whileDown,
    deliveredAfterStartMs: r.at - t,
    decision: r.decision?.behavior,
    ...(await exactlyOnce('b', 1)),
  })
}

// 3 Broker killed and restarted: 30 cards span the restart
if (want(3)) {
  const all = cards('c', 30, 100)
  await sleep(1200)
  await killBroker()
  await sleep(1000)
  const t = Date.now()
  await startBroker()
  await all
  report('C5-3_broker_killed', { recoveredMs: Date.now() - t, ...(await exactlyOnce('c', 30)) })
}

// 4 Weak network with frequent drops (desktop link: 0.3-0.7 s delay, a drop every 6 s = 10 a minute): 60 cards
if (want(4)) {
  proxy.set({ latencyMs: 300, jitterMs: 400 })
  const drops = setInterval(() => proxy.dropAll(), 6000)
  const t = Date.now()
  const times = await cards('d', 60, 200)
  clearInterval(drops)
  proxy.set({ latencyMs: 0, jitterMs: 0 })
  report('C5-4_weak_and_dropping', {
    cards: 60,
    allMs: Date.now() - t,
    medianMs: median(times),
    p95Ms: p95(times),
    ...(await exactlyOnce('d', 60)),
  })
}

// 5 Network switch: the desktop link drops entirely at once; see how long it takes to recover
if (want(5)) {
  proxy.dropAll()
  const t = Date.now()
  const r = await raiseCard('e_0')
  report('C5-5_network_switch', { cardRoundTripMs: r.at - t, ...(await exactlyOnce('e', 1)) })
}

// 6 Silent outage for 30 s (packets swallowed, no disconnect): how long cards raised meanwhile take to arrive after recovery
if (want(6)) {
  proxy.set({ blackhole: true })
  const p = raiseCard('f_0')
  await sleep(30_000)
  const during = outcome('f_0')
  // do not disconnect it: the core must notice the dead connection by its own heartbeat (keep-alive 10 s)
  proxy.set({ blackhole: false })
  const t = Date.now()
  const r = await p
  report('C5-6_silent_30s', {
    duringBlackhole: during ?? 'phone_never_saw_card',
    afterRestoreMs: r.at - t,
    ...(await exactlyOnce('f', 1)),
  })
}

// 7 Desktop frozen (process paused, like asleep): how long until the phone shows offline; after resume, how long until online and until answers given while frozen arrive
if (want(7)) {
  hold.add('g_0')
  const p = raiseCard('g_0')
  await until(() => phone.ledger.cards.some((c) => c.id === 'g_0'), 5000)
  core.kill('SIGSTOP')
  const t = Date.now()
  // answered by the phone while the desktop sleeps
  answers.set('g_0', phone.answer('g_0', 'allow'))
  const offlineMs = await until(() => !phone.pcOnline(), 60_000)
  await sleep(2000)
  core.kill('SIGCONT')
  const t2 = Date.now()
  const onlineMs = await until(() => phone.pcOnline(), 30_000)
  const r = await p
  report(
    'C5-7_core_frozen',
    {
      phoneShowsOfflineAfterMs: offlineMs === null ? null : offlineMs,
      frozenMs: Date.now() - t,
      onlineAgainMs: onlineMs,
      answerTakenAfterResumeMs: r.at - t2,
      ...(await exactlyOnce('g', 1)),
    },
    offlineMs !== null && onlineMs !== null,
  )
}

// 8 Core killed and restarted (storage): killed after the phone answered but before the plugin fetched; after restart the same ledger generation still has the answer, run only once
if (want(8)) {
  const versionBefore = phone.ledger.version
  const epochBefore = phone.ledger.epoch
  // the plugin side does not fetch the answer: only raises the card
  await req('POST', '/v1/cards', { window: 'w1', instance, card_id: 'h_0', tool: 'Bash', input: { command: 'echo h' } })
  await until(() => answers.has('h_0') && phone.statusOf(answers.get('h_0') ?? '')?.kind === 'acked', 10_000)
  await killCore('SIGKILL')
  await startCore()
  const r = await raiseCard('h_0') // plugin says hello again, re-registers the same card per reopen_cards, fetches the answer
  await sleep(1500)
  report(
    'C5-8_core_killed_restarted',
    {
      sameEpoch: phone.ledger.epoch === epochBefore,
      versionWentOn: phone.ledger.version >= versionBefore,
      decision: r.decision?.behavior,
      ...(await exactlyOnce('h', 1)),
    },
    phone.ledger.epoch === epochBefore,
  )
}

// 9 Topic permissions (broker side; recheck after the client library change): others cannot receive from the desktop's inbox; posing as the desktop on the phone's topic is refused
if (want(9)) {
  const got: string[] = []
  const spy = connectMqtt({
    url: `ws://127.0.0.1:${WS}`,
    clientId: 'stranger',
    username: 'stranger',
    password: 'pw-stranger',
    clean: true,
    subscribe: [
      { topic: `pp/v1/d/${PC}/#`, qos: 1 },
      { topic: `pp/v1/d/${PHONE}/#`, qos: 1 },
    ],
    onMessage: (t) => got.push(t),
    onStatus: (up) => up && spy.publish(`pp/v1/d/${PHONE}/from/${PC}/ctl`, '{"forged":true}'),
  })
  await sleep(1000)
  const before = phone.stats.decryptFailed
  await cards('i', 3)
  await sleep(1000)
  spy.close()
  report(
    'C5-9_topic_rules',
    {
      strangerGot: got.length,
      forgedReachedPhone: phone.stats.decryptFailed - before,
      ...(await exactlyOnce('i', 3)),
    },
    got.length === 0,
  )
}

// ------------------------------------------------------------------ clean up
clearInterval(ticker)
clearInterval(autoAnswer)
link.close()
proxy.close()
await killCore('SIGTERM')
await killBroker('SIGTERM')
// the command text cannot be found in what the broker stored (end-to-end encryption)
let plaintextInBroker = false
try {
  execFileSync('grep', ['-rq', 'echo a_1', `${DIR}/broker/data`])
  plaintextInBroker = true
} catch {}
report('C5-10_broker_storage', { plaintextFound: plaintextInBroker }, !plaintextInBroker)
if (!process.env.PP_KEEP) rmSync(DIR, { recursive: true, force: true })
console.log('ALL', JSON.stringify(results), failed.length ? `FAIL ${failed.join(',')}` : 'PASS')
process.exit(failed.length ? 1 : 0)
