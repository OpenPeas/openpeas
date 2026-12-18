// C10: the iOS app in the simulator against the Rust core. Local account service (dev-stack.sh in services/account, 8090)
// → `couchship-core run` (pairing mode, keys in a file, auto) → simulator app logs in, pastes the pairing code (dev build has no camera) → core joins the account and connects to the relay
// → Claude Code in a terminal (Haiku, plugin loaded with --plugin-dir) wants to run a command → phone shows the card, task list and task detail, with screenshots; phone taps Allow, the command really runs.
//
// Rules: use Haiku, one window at a time, test folder outside the repo; do not touch ~/.claude/settings.json. Only borrow simulators from sim_pool;
// drive the UI with Maestro (sim/*.yaml, Maestro must be on PATH).
//
// Usage: start dev-stack.sh and Metro, run `sim_pool.py acquire iphone` and install, then
//   SIM_UDID=<udid> SIM_SLOT=duo SIM_APP=<built .app> node crates/core/scenarios/simulator.ts (Maestro cannot connect to the iOS 27.0 one, use the 27.1 duo)
// Screenshots go to /tmp/pp-c10-shots/. Test account and password are the local account service's test values.

import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

const ROOT = new URL('../../../', import.meta.url).pathname
const CORE = `${ROOT}target/debug/couchship-core`
const ACCOUNT = process.env.ACCOUNT_URL ?? 'http://127.0.0.1:8090'
const OUTBOX = process.env.EMAIL_OUTBOX ?? `${ROOT}services/account/.run-dev/email-outbox.jsonl`
const UDID = process.env.SIM_UDID ?? ''
process.env.MAESTRO_DRIVER_STARTUP_TIMEOUT ??= '240000'
const DIR = '/tmp/pp-c10'
const WORK = '/tmp/pp-c10-work'
const SHOTS = '/tmp/pp-c10-shots'
// A fresh account each round: if the account still has computers closed in earlier rounds, the new phone needs them to tap Allow (v3 rule)
const EMAIL = `c10-sim-${Date.now()}@example.com`
const PASSWORD = 'pp-test-password-1'
const PC_LABEL = 'C10 test Mac'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(fn: () => boolean | Promise<boolean>, ms: number, step = 200): Promise<number | null> {
  const t = Date.now()
  while (Date.now() - t < ms) {
    if (await fn()) return Date.now() - t
    await sleep(step)
  }
  return null
}
const results: Record<string, unknown> = {}
const report = (name: string, data: Record<string, unknown>) => {
  results[name] = data
  console.log(name, JSON.stringify(data))
}

// ------------------------------------------------------------------ account (local dev service only)
async function api(path: string, body: unknown) {
  const r = await fetch(ACCOUNT + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
    body: JSON.stringify(body),
  })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> }
}
async function ensureAccount() {
  const login = await api('/v1/auth/email/login', { email: EMAIL, password: PASSWORD })
  if (login.status === 200) return 'existed'
  const start = await api('/v1/auth/email/start', { email: EMAIL })
  const code = readFileSync(OUTBOX, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
    .filter((m) => m.to === EMAIL)
    .pop()?.code
  const v = await api('/v1/auth/email/verify', { challenge_id: start.body.challenge_id, code, password: PASSWORD })
  if (v.status !== 200) throw new Error(`creating the test account: ${v.status} ${JSON.stringify(v.body)}`)
  return 'created'
}

// ------------------------------------------------------------------ Maestro
function maestro(flow: string, env: Record<string, string>) {
  const args = ['--udid', UDID, 'test', '--test-output-dir', SHOTS, `${ROOT}crates/core/scenarios/sim/${flow}`]
  for (const [k, v] of Object.entries(env)) args.push('-e', `${k}=${v}`)
  const r = spawnSync('maestro', args, { encoding: 'utf8', timeout: 300_000 })
  appendFileSync(`${DIR}/maestro.log`, `\n=== ${flow}\n${r.stdout}\n${r.stderr}`)
  return r.status === 0
}

// ------------------------------------------------------------------ setup
rmSync(DIR, { recursive: true, force: true })
rmSync(WORK, { recursive: true, force: true })
mkdirSync(DIR, { recursive: true })
mkdirSync(WORK, { recursive: true })
mkdirSync(SHOTS, { recursive: true })
execFileSync('git', ['init', '-q', '-b', 'c10-branch', WORK])
writeFileSync(`${WORK}/README.md`, 'C10 test folder\n')
report('C10-0_account', { account: await ensureAccount() })

// The simulator starts from clean data (the app keeps login and paired computers in the keychain, which Maestro's clearState cannot clear):
// pool reset (factory) → acquire → install (connect to Metro). Without SIM_SLOT the simulator is left alone.
const SLOT = process.env.SIM_SLOT
const APP = process.env.SIM_APP ?? ''
if (SLOT) {
  if (!APP) throw new Error('SIM_SLOT needs SIM_APP (the path of the built CouchShip.app)')
  const pool = (...a: string[]) => execFileSync('python3', [`${ROOT}scripts/sim_pool.py`, ...a], { stdio: 'inherit' })
  pool('reset', SLOT)
  pool('acquire', SLOT)
  pool('install', SLOT, APP, '--metro', process.env.METRO_PORT ?? '8081')
  await sleep(20_000) // first launch has to fetch the bundle from Metro
}

// ------------------------------------------------------------------ core
writeFileSync(
  `${DIR}/core.json`,
  JSON.stringify({
    data_dir: DIR,
    label: PC_LABEL,
    pairing: { server: ACCOUNT, keys: 'files', allow_http: true, auto: true },
  }),
)
let log = ''
const core: ChildProcess = spawn(CORE, ['run', '--config', `${DIR}/core.json`], { stdio: ['ignore', 'ignore', 'pipe'] })
core.stderr?.on('data', (d) => {
  log += d
  appendFileSync(`${DIR}/core.log`, d)
})
const codeFile = `${DIR}/run/pairing-code.txt`
await until(() => existsSync(codeFile), 20_000)
const code = existsSync(codeFile) ? readFileSync(codeFile, 'utf8').trim() : ''

// 1 Simulator logs in and pastes the pairing code, core joins the account and connects to the relay
const t1 = Date.now()
const loggedIn = code ? maestro('login.yaml', { EMAIL, PASSWORD, CODE: code }) : false
const relayUp = await until(() => log.includes('relay: connected'), 60_000)
report('C10-1_pair_from_simulator', {
  codeWritten: code.length > 0,
  maestro: loggedIn,
  coreInAccount: log.includes('pairing: in the account'),
  relayConnectedMs: relayUp === null ? null : Date.now() - t1,
})

// If pairing fails, do not open a window (do not waste quota)
if (relayUp === null) {
  core.kill('SIGTERM')
  console.log('ALL', JSON.stringify(results), 'FAIL')
  process.exit(1)
}

// ------------------------------------------------------------------ the window (as in window.ts)
const E = String.fromCharCode(27)
const BEL = String.fromCharCode(7)
const plain = (s: string) =>
  s
    .replace(new RegExp(`${E}\\[[0-9;?]*[ -/]*[@-~]`, 'g'), '')
    .replace(new RegExp(`${E}\\][^${BEL}]*${BEL}`, 'g'), '')
    .replace(new RegExp(`${E}[()][A-Z0-9]`, 'g'), '')
let screen = ''
const win = spawn(
  '/usr/bin/python3',
  [
    '-I',
    `${ROOT}crates/core/scenarios/pty.py`,
    'claude',
    '--plugin-dir',
    `${ROOT}plugin`,
    '--model',
    'haiku',
    '--permission-mode',
    'default',
  ],
  {
    cwd: WORK,
    env: {
      HOME: process.env.HOME ?? '',
      PATH: `${process.env.HOME}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`,
      USER: process.env.USER ?? '',
      LOGNAME: process.env.LOGNAME ?? '',
      TMPDIR: process.env.TMPDIR ?? '/tmp',
      SHELL: process.env.SHELL ?? '/bin/zsh',
      TERM: 'xterm-256color',
      LANG: 'en_US.UTF-8',
      COUCHSHIP_DATA_DIR: DIR,
      COLUMNS: '120',
      LINES: '40',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  },
)
win.stdout?.on('data', (d: Buffer) => {
  const t = plain(d.toString())
  screen += t
  appendFileSync(`${DIR}/window.log`, t)
})
const key = (s: string) => win.stdin?.write(s)
if ((await until(() => /trust/i.test(screen), 30_000)) !== null) {
  await sleep(500)
  key('\x1b[B')
  await sleep(300)
  key('\r')
}
await sleep(4000)

// 2 Window wants to run a command → phone shows card, task list, detail; phone taps Allow, the command really runs
const MARK = `c10sim${Date.now() % 100000}`
key(`Use the Bash tool to run exactly this command and nothing else: touch ${WORK}/${MARK}.txt`)
await sleep(400)
key('\r')
const shown = maestro('pane.yaml', { PC_LABEL, MARK })
const ran = await until(() => existsSync(`${WORK}/${MARK}.txt`), 60_000)
report('C10-2_card_tasks_detail_on_simulator', { maestro: shown, allowedFromSimulatorFileMadeMs: ran })

// ------------------------------------------------------------------ clean up
key('\x03')
await sleep(300)
key('\x03')
await sleep(1000)
win.kill('SIGTERM')
core.kill('SIGTERM')
await until(() => core.exitCode !== null, 5000)
const ok = Object.values(results).every((r) => !Object.values(r as object).some((v) => v === false || v === null))
console.log('ALL', JSON.stringify(results), ok ? 'PASS' : 'FAIL')
process.exit(ok ? 0 : 1)
