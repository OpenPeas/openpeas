// Measures how long `claude -p` takes to exit after answering, once the long poll is released at the end of a turn (moved into Rust).
// Rust core (`couchship-core run`, relay pointed at a port nobody listens on, plugin socket only) + the real plugin (--plugin-dir plugin) +
// `claude -p` (Haiku, clean environment, test folder outside the repo). Control: the same prompt without the core.
//
// Usage: first cargo build -p pocketpane-core, then node crates/core/scenarios/print-exit.ts [runs] (Node 26).
// Prints one line per run: core present or not, milliseconds taken, exit code. The core's data goes in /tmp/pp-c1x (COUCHSHIP_DATA_DIR) and is deleted afterwards.

import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { newKeyPair } from '../../../apps/mobile/src/crypto/e2e.ts'

const ROOT = new URL('../../../', import.meta.url).pathname
const CORE = `${ROOT}target/debug/couchship-core`
const DIR = '/tmp/pp-c1x'
const WORK = '/tmp/pp-c1x-work'
const N = Number(process.argv[2] ?? 2)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64')
const freePort = () =>
  new Promise<number>((ok) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port
      s.close(() => ok(p))
    })
  })

rmSync(DIR, { recursive: true, force: true })
rmSync(WORK, { recursive: true, force: true })
mkdirSync(DIR, { recursive: true })
mkdirSync(WORK, { recursive: true })
execFileSync('git', ['init', '-q', '-b', 'c1x', WORK])
writeFileSync(`${WORK}/README.md`, 'C1 print-exit test folder\n')

const pc = newKeyPair()
const phone = newKeyPair()
writeFileSync(
  `${DIR}/core.json`,
  JSON.stringify({
    data_dir: DIR,
    me: { id: `d_pc_${randomUUID().slice(0, 8)}`, agree_priv: b64(pc.privateKey) },
    phones: [{ id: `d_phone_${randomUUID().slice(0, 8)}`, agree_pub: b64(phone.publicKey) }],
    relay: { url: `mqtt://127.0.0.1:${await freePort()}`, username: 'pc', password: 'x', keep_alive_s: 10 },
    label: 'C1 test computer',
  }),
)

// Clean environment: USER, LOGNAME, TMPDIR and SHELL are needed for the login to be found.
const env: Record<string, string> = { COUCHSHIP_DATA_DIR: DIR }
for (const k of ['HOME', 'PATH', 'USER', 'LOGNAME', 'TMPDIR', 'SHELL', 'TERM', 'LANG']) {
  const v = process.env[k]
  if (v) env[k] = v
}

const once = (label: string) =>
  new Promise<void>((ok) => {
    const t0 = Date.now()
    const c = spawn(
      'claude',
      ['-p', 'Reply with the single word OK.', '--plugin-dir', `${ROOT}plugin`, '--model', 'haiku'],
      { cwd: WORK, env, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let out = ''
    c.stdout?.on('data', (d) => (out += d))
    c.stderr?.on('data', (d) => (out += d))
    c.on('exit', (code) => {
      console.log(label, JSON.stringify({ ms: Date.now() - t0, code, out: out.trim().slice(0, 80) }))
      ok()
    })
  })

let core: ChildProcess | null = spawn(CORE, ['run', '--config', `${DIR}/core.json`], { stdio: 'ignore' })
for (let i = 0; i < 50 && !existsSync(`${DIR}/run/plugin.sock`); i++) await sleep(100)
await sleep(300)
for (let i = 0; i < N; i++) await once('core_on')
await new Promise<void>((ok) => {
  core?.once('exit', () => ok())
  core?.kill('SIGTERM')
})
core = null
rmSync(`${DIR}/run/plugin.sock`, { force: true })
for (let i = 0; i < N; i++) await once('core_off')

rmSync(DIR, { recursive: true, force: true })
rmSync(WORK, { recursive: true, force: true })
