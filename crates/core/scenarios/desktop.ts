// C22: Claude desktop app windows. Local Mosquitto → Rust core → Claude desktop sessions (the plugin is installed by the core's
// installClaude into the real ~/.claude, uninstall restores it after the test); the phone is the phone side's own sync core (no simulator).
// The desktop UI is clicked by a person or a computer-use tool; this script only handles the background: it reads the control file to act for the phone and writes what the phone sees to the state file.
//
// Rules (only run on your own dev machine): fully back up ~/.claude/settings.json first, restore it after, compare shasum before and after;
// the core uses the default data directory (~/Library/Application Support/CouchShip, the only one the plugin in the desktop window reads); it must not exist before starting, delete it after.
//
// Usage: `cargo build -p pocketpane-core` first, then node crates/core/scenarios/desktop.ts (Node 26).
// Control file /tmp/pp-c22/cmd: one command per line, the number of the last finished line is kept in /tmp/pp-c22/done
//   allow | deny | answer <option number> | say <text> | stop | detail | install | uninstall | quit
// Env vars: C22_NO_INSTALL=1 do not install at start (fallback-hook retest: window open first, then install with the install command);
//   C22_PROBE=<file> adds this module to the marketplace copy of the plugin (log only, to see what the plugin receives when Deny is clicked in the desktop app); the plugin in the repo is untouched.
// State file /tmp/pp-c22/state.json: the tasks and cards the phone sees and the result of each command, written every second.

import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { newKeyPair } from '../../../apps/mobile/src/crypto/e2e.ts'
import { connectMqtt } from '../../../apps/mobile/src/relay/mqttClient.ts'
import { SyncCore } from '../../../apps/mobile/src/sync/core.ts'

const ROOT = new URL('../../../', import.meta.url).pathname
const CORE = `${ROOT}target/debug/couchship-core`
const DIR = process.env.PP_SCN_DIR ?? '/tmp/pp-c22'
const DATA = `${process.env.HOME}/Library/Application Support/CouchShip`
const TCP = Number(process.env.PP_SCN_TCP ?? 18781)
const WS = TCP + 1
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64')
const log = (...a: unknown[]) => {
  const line = `${new Date().toISOString().slice(11, 19)} ${a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}`
  console.log(line)
  appendFileSync(`${DIR}/run.log`, `${line}\n`)
}
async function until(fn: () => boolean, ms: number, step = 100): Promise<number | null> {
  const t = Date.now()
  while (Date.now() - t < ms) {
    if (fn()) return Date.now() - t
    await sleep(step)
  }
  return null
}

if (existsSync(DATA)) {
  console.error(`${DATA} already exists and was not made by this script: stopping (real data is never overwritten)`)
  process.exit(1)
}
rmSync(DIR, { recursive: true, force: true })
mkdirSync(`${DIR}/broker/data`, { recursive: true })

// The plugin's "marketplace" folder: same layout as in the app bundle (install.rs write_market), the plugin is the one in the repo
mkdirSync(`${DIR}/market/.claude-plugin`, { recursive: true })
execFileSync('cp', ['-R', `${ROOT}plugin`, `${DIR}/market/couchship`])
if (process.env.C22_PROBE) {
  execFileSync('cp', [process.env.C22_PROBE, `${DIR}/market/couchship/hooks/probe.tsx`])
  writeFileSync(
    `${DIR}/market/couchship/hooks/hooks.json`,
    JSON.stringify({ modules: ['./register.tsx', './probe.tsx'] }),
  )
}
writeFileSync(
  `${DIR}/market/.claude-plugin/marketplace.json`,
  JSON.stringify({
    name: 'couchship-local',
    owner: { name: 'CouchShip' },
    plugins: [
      {
        name: 'couchship',
        source: './couchship',
        description: 'Lets the CouchShip desktop app see this window and pass your answers back.',
      },
    ],
  }),
)

const pcKeys = newKeyPair()
const phoneKeys = newKeyPair()
const PC = `d_pc_${randomUUID().slice(0, 8)}`
const PHONE = `d_phone_${randomUUID().slice(0, 8)}`
writeFileSync(`${DIR}/broker/passwd`, '', { mode: 0o600 })
for (const u of ['pc', 'phone'])
  execFileSync('/opt/homebrew/bin/mosquitto_passwd', ['-b', `${DIR}/broker/passwd`, u, `pw-${u}`])
writeFileSync(
  `${DIR}/broker/acl`,
  `user pc\ntopic read pp/v1/d/${PC}/#\ntopic write pp/v1/d/${PHONE}/from/${PC}/#\nuser phone\ntopic read pp/v1/d/${PHONE}/#\ntopic write pp/v1/d/${PC}/from/${PHONE}/#\n`,
)
writeFileSync(
  `${DIR}/broker/mosquitto.conf`,
  `per_listener_settings false\nallow_anonymous false\npassword_file ${DIR}/broker/passwd\nacl_file ${DIR}/broker/acl\npersistence false\nqueue_qos0_messages true\n` +
    `listener ${TCP} 127.0.0.1\nprotocol mqtt\nlistener ${WS} 127.0.0.1\nprotocol websockets\nlog_dest file ${DIR}/broker/broker.log\n`,
)
const broker = spawn('/opt/homebrew/sbin/mosquitto', ['-c', `${DIR}/broker/mosquitto.conf`], { stdio: 'ignore' })
await sleep(400)

writeFileSync(
  `${DIR}/core.json`,
  JSON.stringify({
    me: { id: PC, agree_priv: b64(pcKeys.privateKey) },
    phones: [{ id: PHONE, agree_pub: b64(phoneKeys.publicKey) }],
    relay: { url: `mqtt://127.0.0.1:${TCP}`, username: 'pc', password: 'pw-pc', keep_alive_s: 10 },
    label: 'C22 test computer',
    plugin_market: `${DIR}/market`,
  }),
)
const core: ChildProcess = spawn(CORE, ['run', '--config', `${DIR}/core.json`], { stdio: ['ignore', 'ignore', 'pipe'] })
core.stderr?.on('data', (d) => appendFileSync(`${DIR}/core.log`, d))
await until(() => existsSync(`${DATA}/run/ui.sock`), 8000)
await sleep(300)

const ui = (method: string, path: string, body?: unknown) =>
  new Promise<any>((res, rej) => {
    const r = request(
      { socketPath: `${DATA}/run/ui.sock`, path, method, headers: { 'content-type': 'application/json' } },
      (resp) => {
        let t = ''
        resp.on('data', (d) => (t += d))
        resp.on('end', () => res(t ? JSON.parse(t) : null))
      },
    )
    r.on('error', rej)
    if (body !== undefined) r.write(JSON.stringify(body))
    r.end()
  })

const phone = new SyncCore({
  me: { id: PHONE, agreePriv: phoneKeys.privateKey },
  myAgreePub: phoneKeys.publicKey,
  pc: { id: PC, agreePub: pcKeys.publicKey },
  topicToPc: `pp/v1/d/${PC}/from/${PHONE}/ctl`,
  publish: (t, p) => link.publish(t, p),
  now: () => Date.now(),
})
const link = connectMqtt({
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
setInterval(() => phone.tick(), 200)

// Install into the real ~/.claude (the core backs it up first)
const install = async () => {
  log('installPlan', await ui('POST', '/v1/action', { type: 'installPlan' }))
  log('installClaude', await ui('POST', '/v1/action', { type: 'installClaude' }))
}
if (!process.env.C22_NO_INSTALL) await install()

const results: { line: number; cmd: string; msgId?: string | null; at: number }[] = []
const removed: { id: string; reason: unknown; at: number }[] = []
const seenCards = new Map<string, unknown>()
let detail: unknown = null
writeFileSync(`${DIR}/cmd`, '')
let doneLines = 0
let quit = false
while (!quit) {
  // What the phone sees
  const L = phone.ledger
  for (const c of L.cards) if (!seenCards.has(c.id)) seenCards.set(c.id, { ...c, seenAt: Date.now() })
  for (const id of seenCards.keys())
    if (!L.cards.some((c) => c.id === id) && !removed.some((r) => r.id === id))
      removed.push({ id, reason: (phone as any).removedCards?.get(id) ?? null, at: Date.now() })
  writeFileSync(
    `${DIR}/state.json`,
    JSON.stringify(
      {
        at: new Date().toISOString(),
        tasks: L.tasks.map((t) => ({
          id: t.id,
          name: t.name,
          project: t.project,
          branch: t.branch,
          window: t.window,
          busy: t.busy,
          windows: t.windows,
        })),
        cards: L.cards,
        removed,
        results: results.map((r) => ({ ...r, outcome: r.msgId ? phone.statusOf(r.msgId) : null })),
        detail,
      },
      null,
      2,
    ),
  )
  const lines = readFileSync(`${DIR}/cmd`, 'utf8')
    .split('\n')
    .filter((x) => x.trim())
  while (doneLines < lines.length) {
    const cmd = lines[doneLines]
    doneLines += 1
    const [verb, ...rest] = cmd.trim().split(' ')
    const card = phone.ledger.cards.at(-1)
    const task = phone.ledger.tasks.find((t) => t.window === 'open') ?? phone.ledger.tasks[0]
    let msgId: string | null | undefined = null
    if (verb === 'allow' || verb === 'deny') msgId = card ? phone.answer(card.id, verb) : null
    else if (verb === 'answer')
      msgId = card ? phone.answer(card.id, (card as any).options?.[Number(rest[0])]?.id ?? rest[0]) : null
    else if (verb === 'say') msgId = task ? phone.say(task.id, rest.join(' ')) : null
    else if (verb === 'stop') msgId = task ? phone.stop(task.id) : null
    else if (verb === 'detail') {
      if (task) {
        phone.requestDetail(task.id)
        await until(() => !!phone.details.get(task.id), 8000)
        detail = phone.details.get(task.id) ?? null
      }
    } else if (verb === 'install') await install()
    else if (verb === 'uninstall') log('uninstall', await ui('POST', '/v1/action', { type: 'uninstall' }))
    else if (verb === 'quit') quit = true
    log('cmd', cmd, { card: card?.id, task: task?.id, msgId })
    results.push({ line: doneLines, cmd, msgId, at: Date.now() })
  }
  await sleep(1000)
}

link.close?.()
core.kill('SIGTERM')
broker.kill('SIGTERM')
await sleep(800)
// Fails when a phone command found no card or task to act on, or never got its result.
const SENT = new Set(['allow', 'deny', 'answer', 'say', 'stop'])
const bad = results.filter(
  (r) => SENT.has(r.cmd.trim().split(' ')[0]) && (!r.msgId || phone.statusOf(r.msgId)?.kind !== 'done'),
)
log('stopped', bad.length ? { failed: bad.map((r) => r.cmd) } : 'PASS')
process.exit(bad.length ? 1 : 0)
