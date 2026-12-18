// C8: real window. Local Mosquitto -> Rust core -> Claude Code in a terminal (plugin loaded with --plugin-dir),
// the phone is the mobile app's own sync core (no simulator), pairing uses fixed test keys.
//
// Rules: use Haiku, one window at a time, test folders outside the repo; never touch ~/.claude/settings.json;
// launch claude with a clean environment. The core under test lives in a temp dir (COUCHSHIP_DATA_DIR), never the real one.
//
// Usage: cargo build -p pocketpane-core first, then node crates/core/scenarios/window.ts [step numbers,...] (Node 26).
// Each step prints one result line; the window's screen output goes to /tmp/pp-c8/window.log (colors stripped), look there on failures.

import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { newKeyPair } from '../../../apps/mobile/src/crypto/e2e.ts'
import { connectMqtt } from '../../../apps/mobile/src/relay/mqttClient.ts'
import { SyncCore } from '../../../apps/mobile/src/sync/core.ts'

const ROOT = new URL('../../../', import.meta.url).pathname
const CORE = `${ROOT}target/debug/couchship-core`
const DIR = process.env.PP_SCN_DIR ?? '/tmp/pp-c8'
const WORK = process.env.PP_SCN_WORK ?? `${DIR}-work`
const TCP = Number(process.env.PP_SCN_TCP ?? 18771)
const WS = Number(process.env.PP_SCN_WS ?? TCP + 1)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64')
const results: Record<string, unknown> = {}
const failed: string[] = []
// Each step says whether it passed: the run exits 1 when any step did not.
const report = (name: string, data: Record<string, unknown>, pass: boolean) => {
  results[name] = data
  if (!pass) failed.push(name)
  console.log(name, JSON.stringify(data), pass ? 'PASS' : 'FAIL')
}
async function until(fn: () => boolean | Promise<boolean>, ms: number, step = 100): Promise<number | null> {
  const t = Date.now()
  while (Date.now() - t < ms) {
    if (await fn()) return Date.now() - t
    await sleep(step)
  }
  return null
}
const ONLY = process.argv[2]?.split(',').map(Number)
const want = (n: number) => !ONLY || ONLY.includes(n)

// ------------------------------------------------------------------ folders, broker, keys
rmSync(DIR, { recursive: true, force: true })
rmSync(WORK, { recursive: true, force: true })
mkdirSync(`${DIR}/broker/data`, { recursive: true })
mkdirSync(WORK, { recursive: true })
execFileSync('git', ['init', '-q', '-b', 'c8-branch', WORK])
writeFileSync(`${WORK}/README.md`, 'C8 test folder\n')
// One commit: a repo with no commits cannot make a worktree (isolated branch: on)
execFileSync('git', [
  '-C',
  WORK,
  '-c',
  'user.name=c8',
  '-c',
  'user.email=c8@example.com',
  'commit',
  '-q',
  '--allow-empty',
  '-m',
  'c8',
])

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
  `per_listener_settings false\nallow_anonymous false\npassword_file ${DIR}/broker/passwd\nacl_file ${DIR}/broker/acl\npersistence true\npersistence_location ${DIR}/broker/data/\nautosave_interval 1\nqueue_qos0_messages true\n` +
    `listener ${TCP} 127.0.0.1\nprotocol mqtt\nlistener ${WS} 127.0.0.1\nprotocol websockets\nlog_dest file ${DIR}/broker/broker.log\n`,
)
let broker: ChildProcess
const startBroker = async () => {
  broker = spawn('/opt/homebrew/sbin/mosquitto', ['-c', `${DIR}/broker/mosquitto.conf`], { stdio: 'ignore' })
  await sleep(400)
}
const stopBroker = () =>
  new Promise<void>((ok) => {
    broker.once('exit', () => ok())
    broker.kill('SIGTERM')
  })
await startBroker()

// ------------------------------------------------------------------ core
writeFileSync(
  `${DIR}/core.json`,
  JSON.stringify({
    data_dir: DIR,
    me: { id: PC, agree_priv: b64(pcKeys.privateKey) },
    phones: [{ id: PHONE, agree_pub: b64(phoneKeys.publicKey) }],
    relay: { url: `mqtt://127.0.0.1:${TCP}`, username: 'pc', password: 'pw-pc', keep_alive_s: 10 },
    label: 'C8 test computer',
    // The `claude --bg` the core starts also carries this plugin (not needed once installed into Claude Code)
    claude_args: ['--plugin-dir', `${ROOT}plugin`, '--model', 'haiku'],
  }),
)
// C8_INSTALLED_AT=1 pretends it was installed a minute ago (installed-at in the data dir); windows opened after that and relying only on the fallback hook count as plugin-broken
if (process.env.C8_INSTALLED_AT) writeFileSync(`${DIR}/installed-at`, String(Date.now() - 60_000))
let core: ChildProcess
const startCore = async () => {
  core = spawn(CORE, ['run', '--config', `${DIR}/core.json`], { stdio: ['ignore', 'ignore', 'pipe'] })
  core.stderr?.on('data', (d) => appendFileSync(`${DIR}/core.log`, d))
  await until(() => existsSync(`${DIR}/run/plugin.sock`), 5000)
  await sleep(300)
}
const stopCore = () =>
  new Promise<void>((ok) => {
    core.once('exit', () => ok())
    core.kill('SIGTERM')
  })
await startCore()

// ------------------------------------------------------------------ phone
let link: ReturnType<typeof connectMqtt>
const phone = new SyncCore({
  me: { id: PHONE, agreePriv: phoneKeys.privateKey },
  myAgreePub: phoneKeys.publicKey,
  pc: { id: PC, agreePub: pcKeys.publicKey },
  topicToPc: `pp/v1/d/${PC}/from/${PHONE}/ctl`,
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
const result = (id: string) => {
  const s = phone.statusOf(id)
  return s?.kind === 'done' ? s.result.outcome : s?.kind
}
const newCard = async (seen: Set<string>, ms = 90_000) => {
  let card: (typeof phone.ledger.cards)[number] | undefined
  await until(() => {
    card = phone.ledger.cards.find((c) => !seen.has(c.id))
    return !!card
  }, ms)
  if (card) seen.add(card.id)
  return card
}
const seenCards = new Set<string>()

// ------------------------------------------------------------------ the window
// A pseudo-terminal through `script`; keystrokes go to its stdin, the screen comes out of its stdout.
// The terminal's escape codes, built from their character codes (no control characters in the source).
const E = String.fromCharCode(27)
const BEL = String.fromCharCode(7)
const CSI = new RegExp(`${E}\\[[0-9;?]*[ -/]*[@-~]`, 'g')
const OSC = new RegExp(`${E}\\][^${BEL}]*${BEL}`, 'g')
const CHARSET = new RegExp(`${E}[()][A-Z0-9]`, 'g')
const plain = (s: string) => s.replace(CSI, '').replace(OSC, '').replace(CHARSET, '')
let screen = ''
let win: ChildProcess
function openWindow() {
  const env = {
    HOME: process.env.HOME ?? '',
    PATH: `${process.env.HOME}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
    // The keychain login is looked up for the user: without these Claude Code says the login expired.
    USER: process.env.USER ?? '',
    LOGNAME: process.env.LOGNAME ?? '',
    TMPDIR: process.env.TMPDIR ?? '/tmp',
    SHELL: process.env.SHELL ?? '/bin/zsh',
    TERM: 'xterm-256color',
    LANG: 'en_US.UTF-8',
    COUCHSHIP_DATA_DIR: DIR,
    COLUMNS: '120',
    LINES: '40',
  }
  win = spawn(
    '/usr/bin/python3',
    [
      '-I',
      `${ROOT}crates/core/scenarios/pty.py`,
      'claude',
      // C8_NO_PLUGIN=1 runs without the plugin (simulates a window opened before install, fallback hook only)
      // C8_PLUGIN=<dir> swaps in another plugin copy (old plugin with the new core)
      ...(process.env.C8_NO_PLUGIN ? [] : ['--plugin-dir', process.env.C8_PLUGIN ?? `${ROOT}plugin`]),
      '--model',
      'haiku',
      '--permission-mode',
      // The plan-card steps need the window opened in plan mode (C8_MODE=plan)
      process.env.C8_MODE ?? 'default',
    ],
    { cwd: WORK, env, stdio: ['pipe', 'pipe', 'pipe'] },
  )
  win.stdout?.on('data', (d: Buffer) => {
    const t = plain(d.toString())
    screen += t
    appendFileSync(`${DIR}/window.log`, t)
  })
}
const key = (s: string) => win.stdin?.write(s)
const ENTER = '\r'
const DOWN = '\x1b[B'
const ESC = '\x1b'
async function type(text: string) {
  key(text)
  await sleep(400)
  key(ENTER)
}
/** Waits until the screen (since `from`) matches. */
const shows = (re: RegExp, ms: number, from = 0) => until(() => re.test(screen.slice(from)), ms, 200)

// ------------------------------------------------------------------ steps
openWindow()
// Trust prompt for a new folder: its default is "No", so Down then Enter.
if ((await shows(/trust/i, 30_000)) !== null) {
  await sleep(500)
  key(DOWN)
  await sleep(300)
  key(ENTER)
}

// 1 the window shows up on the phone
if (want(1)) {
  const t = await until(() => phone.ledger.tasks.some((x) => x.project === 'pp-c8-work'), 30_000)
  const task = phone.ledger.tasks.find((x) => x.project === 'pp-c8-work')
  report('C8-1_window_on_phone', { appearedMs: t, branch: task?.branch, window: task?.window }, t !== null)
}
const taskId = () => phone.ledger.tasks.find((x) => x.project === 'pp-c8-work')?.id ?? ''

// 2 permission card: allow on the phone and the command really runs; deny on the phone and it does not
if (want(2)) {
  const mark = `c8allow${Date.now() % 100000}`
  await sleep(1500)
  await type(`Use the Bash tool to run exactly this command and nothing else: touch ${WORK}/${mark}.txt`)
  const card = await newCard(seenCards)
  const ans = card ? phone.answer(card.id, 'allow') : ''
  const ran = await until(() => existsSync(`${WORK}/${mark}.txt`), 60_000)
  report(
    'C8-2a_phone_allows',
    { card: card?.kind, command: card?.command, fileMadeMs: ran, result: result(ans) },
    ran !== null && result(ans) === 'applied',
  )

  const mark2 = `c8deny${Date.now() % 100000}`
  const from = screen.length
  await shows(/>\s*$/m, 60_000, from)
  await sleep(2000)
  await type(`Use the Bash tool to run exactly this command and nothing else: touch ${WORK}/${mark2}.txt`)
  const card2 = await newCard(seenCards)
  const ans2 = card2 ? phone.answer(card2.id, 'deny') : ''
  await until(() => result(ans2) === 'applied', 20_000)
  await sleep(8000)
  report(
    'C8-2b_phone_denies',
    {
      card: card2?.kind,
      result: result(ans2),
      fileMade: existsSync(`${WORK}/${mark2}.txt`),
    },
    result(ans2) === 'applied' && !existsSync(`${WORK}/${mark2}.txt`),
  )
}

/** Waits until the window is idle again (the task not busy on the phone), then a moment more. */
const idle = async () => {
  await until(() => phone.ledger.tasks.find((x) => x.id === taskId())?.busy === false, 120_000)
  await sleep(1500)
}

// 3 answered on the computer first: the phone's card is withdrawn (reason answered_on_pc); answering again on the phone gets handled_on_pc, nothing runs twice
if (want(3)) {
  await idle()
  const mark = `c8pc${Date.now() % 100000}`
  const from = screen.length
  await type(`Use the Bash tool to run exactly this command and nothing else: touch ${WORK}/${mark}.txt`)
  const card = await newCard(seenCards)
  const dialog = await shows(/Do\s*you\s*want\s*to\s*proceed/i, 30_000, from)
  await sleep(500)
  key('1') // 「Yes」
  const ran = await until(() => existsSync(`${WORK}/${mark}.txt`), 30_000)
  const removed = await until(() => card !== undefined && phone.removedCards.has(card.id), 15_000)
  const ans = card ? phone.answer(card.id, 'allow') : ''
  await until(() => phone.statusOf(ans)?.kind === 'done', 15_000)
  report(
    'C8-3_pc_answers_first',
    {
      card: !!card,
      terminalDialog: dialog !== null,
      fileMadeMs: ran,
      phoneCardRemovedMs: removed,
      removeReason: card ? phone.removedCards.get(card.id) : null,
      laterPhoneAnswer: result(ans),
    },
    !!card && removed !== null && result(ans) === 'handled_on_pc',
  )
}

// 4 question card: pick an option on the phone, the window carries on with that answer
if (want(4)) {
  await idle()
  const from = screen.length
  await type(
    'Use the AskUserQuestion tool to ask me exactly one question, "Which language first?", with exactly two options: "Chinese" and "English". After I answer, reply with only the option I chose, in capital letters.',
  )
  const card = await newCard(seenCards, 60_000)
  let picked = ''
  let ans = ''
  if (card?.kind === 'question') {
    const o = card.options?.find((x) => /english/i.test(x.label))
    picked = o?.label ?? ''
    if (o) ans = phone.answer(card.id, o.id)
  } else key(ESC)
  const followed = await shows(/ENGLISH/, 60_000, from)
  report(
    'C8-4_question_card',
    {
      card: card?.kind ?? 'none',
      question: card?.question,
      options: card?.options?.map((o) => o.label),
      picked,
      result: ans ? result(ans) : null,
      windowFollowed: followed !== null,
    },
    followed !== null && ans !== null && result(ans) === 'applied',
  )
}

// 5 phone sends a message: it shows in the window and gets acted on
if (want(5)) {
  await idle()
  const from = screen.length
  const id = phone.say(taskId(), 'Reply with exactly this word and nothing else: c8sayok')
  await until(() => phone.statusOf(id)?.kind === 'done', 30_000)
  const seen = await shows(/c8sayok[\s\S]*c8sayok/, 60_000, from)
  report(
    'C8-5_phone_says',
    { result: result(id), windowShowsAndAnswers: seen !== null },
    result(id) === 'delivered' && seen !== null,
  )
}

// 6 phone stops: the running command is stopped
if (want(6)) {
  await idle()
  await type(
    'Use the Bash tool to run exactly this command and nothing else, in the foreground (it takes about a minute, wait for it): ping -c 60 127.0.0.1',
  )
  // Claude Code may run a plain sleep without asking: answer a card only if one comes.
  const running = await until(() => {
    const c = phone.ledger.cards.find((x) => !seenCards.has(x.id))
    if (c) {
      seenCards.add(c.id)
      phone.answer(c.id, 'allow')
    }
    try {
      execFileSync('pgrep', ['-f', 'ping -c 60 127.0.0.1'])
      return true
    } catch {
      return false
    }
  }, 30_000)
  await sleep(1500)
  const id = phone.stop(taskId())
  await until(() => phone.statusOf(id)?.kind === 'done', 20_000)
  const gone = await until(() => {
    try {
      execFileSync('pgrep', ['-f', 'ping -c 60 127.0.0.1'])
      return false
    } catch {
      return true
    }
  }, 15_000)
  await sleep(1000)
  report(
    'C8-6_phone_stops',
    {
      commandWasRunning: running !== null,
      result: result(id),
      commandGoneMs: gone,
      taskBusyAfter: phone.ledger.tasks.find((x) => x.id === taskId())?.busy,
    },
    running !== null && gone !== null,
  )
}

// 10 control: the same command, a person presses Esc in the terminal (does the command end? compare with the phone's stop)
if (want(10)) {
  await idle()
  await type(
    'Use the Bash tool to run exactly this command and nothing else, in the foreground (it takes about a minute, wait for it): ping -c 61 127.0.0.1',
  )
  const alive = () => {
    try {
      execFileSync('pgrep', ['-f', 'ping -c 61 127.0.0.1'])
      return true
    } catch {
      return false
    }
  }
  const running = await until(() => {
    const c = phone.ledger.cards.find((x) => !seenCards.has(x.id))
    if (c) {
      seenCards.add(c.id)
      phone.answer(c.id, 'allow')
    }
    return alive()
  }, 30_000)
  await sleep(1500)
  key(ESC)
  const gone = await until(() => !alive(), 15_000)
  report(
    'C8-10_esc_in_terminal',
    { commandWasRunning: running !== null, commandGoneMs: gone },
    running !== null && gone !== null,
  )
}

// Phone stop also stops background commands and subtasks; what a phone message gets back after stopping on the computer
const alive = (pattern: string) => {
  try {
    execFileSync('pgrep', ['-f', pattern])
    return true
  } catch {
    return false
  }
}
/** Answers any new card with allow until `done()` is true. */
const allowUntil = (done: () => boolean, ms: number) =>
  until(() => {
    const c = phone.ledger.cards.find((x) => !seenCards.has(x.id))
    if (c) {
      seenCards.add(c.id)
      phone.answer(c.id, 'allow')
    }
    return done()
  }, ms)
async function stopWhile(pattern: string, name: string, extra: Record<string, unknown> = {}) {
  const running = await allowUntil(() => alive(pattern), 90_000)
  await sleep(2000)
  const id = phone.stop(taskId())
  await until(() => phone.statusOf(id)?.kind === 'done', 30_000)
  const s = phone.statusOf(id)
  const gone = await until(() => !alive(pattern), 15_000)
  report(
    name,
    {
      commandWasRunning: running !== null,
      result: result(id),
      message: s?.kind === 'done' ? (s.result as { message?: string }).message : undefined,
      commandGoneMs: gone,
      ...extra,
    },
    running !== null && gone !== null,
  )
}

// 11 phone stops: background command
if (want(11)) {
  await idle()
  await type(
    'Use the Bash tool with run_in_background set to true to run exactly this command: ping -c 62 127.0.0.1 . Then reply with the single word started and stop.',
  )
  await stopWhile('ping -c 62 127.0.0.1', 'C12-11_phone_stops_background')
}

// 12 phone stops: subtask
if (want(12)) {
  await idle()
  await type(
    'Use the Agent tool to start one general-purpose subagent with this task: "Use the Bash tool to run exactly this command in the foreground and wait for it: ping -c 63 127.0.0.1". Wait for the subagent.',
  )
  await stopWhile('ping -c 63 127.0.0.1', 'C12-12_phone_stops_subagent')
}

// 13 after stopping on the computer (Esc in terminal), the phone sends a message
if (want(13)) {
  await idle()
  await type(
    'Use the Bash tool to run exactly this command and nothing else, in the foreground (it takes about a minute, wait for it): ping -c 64 127.0.0.1',
  )
  await allowUntil(() => alive('ping -c 64 127.0.0.1'), 60_000)
  await sleep(1500)
  key(ESC)
  await sleep(3000)
  const id = phone.say(taskId(), 'Reply with exactly this word and nothing else: c12after')
  await until(() => phone.statusOf(id)?.kind === 'done', 30_000)
  const s = phone.statusOf(id)
  report(
    'C12-13_say_after_pc_stop',
    {
      result: result(id),
      message: s?.kind === 'done' ? (s.result as { message?: string }).message : undefined,
    },
    !!result(id),
  )
  // Cleanup: the command Esc left behind
  try {
    execFileSync('pkill', ['-f', 'ping -c 64 127.0.0.1'])
  } catch {}
}

// Plan card, always-allow, allow file edits
const newCardOf = async (kind: string, ms = 120_000) => {
  let card: (typeof phone.ledger.cards)[number] | undefined
  await until(() => {
    card = phone.ledger.cards.find((c) => !seenCards.has(c.id) && c.kind === kind)
    return !!card
  }, ms)
  if (card) seenCards.add(card.id)
  return card
}

// 14 plan card (window opened with C8_MODE=plan): reject with a reason -> window revises and resubmits -> approve -> edit files per plan, allow file edits
if (want(14)) {
  await idle()
  await type(
    'Plan how to create a file named c13plan.txt in the current folder containing the word hi. Keep the plan to two short steps, then present it for approval.',
  )
  const first = await newCardOf('plan')
  const a = first ? phone.answer(first.id, 'reject', 'Name the file c13plan2.txt instead') : ''
  await until(() => phone.statusOf(a)?.kind === 'done', 30_000)
  const second = await newCardOf('plan')
  const b = second ? phone.answer(second.id, 'approve') : ''
  await until(() => phone.statusOf(b)?.kind === 'done', 30_000)
  // After approval the plan's file writes come up: the permission card for editing files, tap "Allow file edits"
  const edit = await newCardOf('permission', 90_000)
  const e =
    edit && (edit as any).choices?.includes('allow_edits')
      ? phone.answer(edit.id, 'allow_edits')
      : edit
        ? phone.answer(edit.id, 'allow')
        : ''
  const made = await until(() => existsSync(`${WORK}/c13plan2.txt`), 60_000)
  report(
    'C13-14_plan_card',
    {
      firstPlan: first ? String((first as any).text ?? '').slice(0, 120) : null,
      rejected: result(a),
      secondMentionsNewName: second ? /c13plan2/.test(String((second as any).text ?? '')) : null,
      approved: result(b),
      editChoices: edit ? (edit as any).choices : null,
      editAnswer: result(e),
      fileMadeMs: made,
      oldNameMade: existsSync(`${WORK}/c13plan.txt`),
    },
    made !== null && !existsSync(`${WORK}/c13plan.txt`),
  )
}

// 15 always-allow: the same command no longer raises a card the second time; where the rule is written.
// For a file-writing command like touch, Claude Code suggests "this window may access this folder", not a rule, so the card has no always-allow; only running a script with node gets a rule suggested.
const ALWAYS_CMD = `node -e "require('fs').writeFileSync('c13always.txt', '')"`
if (want(15)) {
  await idle()
  await type(`Use the Bash tool to run exactly this command and nothing else: ${ALWAYS_CMD}`)
  const c = await newCardOf('permission', 60_000)
  const a = c && (c as any).choices?.includes('allow_always') ? phone.answer(c.id, 'allow_always') : ''
  await until(() => phone.statusOf(a)?.kind === 'done', 30_000)
  await idle()
  const before = phone.ledger.cards.length
  const from = screen.length
  rmSync(`${WORK}/c13always.txt`, { force: true })
  await type(`Use the Bash tool to run exactly this command again and nothing else: ${ALWAYS_CMD}`)
  const again = await newCardOf('permission', 20_000)
  const ranAgain = await until(() => existsSync(`${WORK}/c13always.txt`), 30_000)
  void from
  let local = ''
  try {
    local = execFileSync('cat', [`${WORK}/.claude/settings.local.json`]).toString()
  } catch {}
  report(
    'C13-15_allow_always',
    {
      choices: c ? (c as any).choices : null,
      answer: result(a),
      secondTimeCard: again ? again.id : null,
      ranAgain: ranAgain !== null,
      cardsBefore: before,
      projectLocalSettings: local.slice(0, 300),
    },
    result(a) === 'applied' && !again && ranAgain !== null,
  )
}

// 16 slash commands: the phone sends /compact and the window compacts; the phone sends /model, which does not run in a terminal window and comes back as failed
if (want(16)) {
  await idle()
  await type('Remember this code word: c14kiwi. Reply with OK.')
  await shows(/OK/, 60_000, screen.length - 200)
  await idle()
  const from = screen.length
  const c = phone.say(taskId(), '/compact keep the code word')
  await until(() => phone.statusOf(c)?.kind === 'done', 120_000)
  const compacted = await shows(/⎿\s*Compacted/, 120_000, from)
  await idle()
  const from2 = screen.length
  const m = phone.say(taskId(), '/model haiku')
  await until(() => phone.statusOf(m)?.kind === 'done', 30_000)
  await sleep(3000)
  const ms = phone.statusOf(m)
  report(
    'C14-16_slash',
    {
      compact: result(c),
      windowShowsCompact: compacted !== null,
      model: result(m),
      modelMessage: ms?.kind === 'done' ? (ms.result as { message?: string }).message : undefined,
      modelDialogOpened: /Switch|switch model|Select model/i.test(screen.slice(from2)),
    },
    result(c) === 'delivered' && compacted !== null,
  )
}

// 17 new task: the phone starts a background task, isolated branch off once and on once; allow its card on the phone, check where the files land
if (want(17)) {
  await idle()
  const pid = () => (phone.ledger.projects ?? []).find((p) => p.path === WORK || p.path === realWork)?.id
  const realWork = execFileSync('realpath', [WORK]).toString().trim()
  await until(() => !!pid(), 10_000)
  const runOne = async (file: string, worktree: boolean) => {
    const id = phone.newTask({
      project_id: pid() ?? '',
      text: `Use the Bash tool to run exactly this command and nothing else: touch ${file}`,
      tier: 'ask',
      worktree,
      plan_first: false,
    })
    await until(() => phone.statusOf(id)?.kind === 'done', 40_000)
    const st = phone.statusOf(id)
    const r = st?.kind === 'done' ? (st.result as { outcome?: string; task_id?: string; message?: string }) : {}
    const task = phone.ledger.tasks.find((t) => t.id === r.task_id)
    const card = await allowUntil(() => {
      try {
        return execFileSync('find', [realWork, '-name', file]).toString().trim().length > 0
      } catch {
        return false
      }
    }, 120_000)
    const where = execFileSync('find', [realWork, '-name', file]).toString().trim().replace(realWork, '.')
    return {
      outcome: r.outcome,
      message: r.message,
      taskName: task?.name,
      branch: task?.branch,
      fileMadeMs: card,
      where,
    }
  }
  const off = await runOne('c15off.txt', false)
  const on = await runOne('c15on.txt', true)
  report(
    'C15-17_new_task',
    { projectListed: !!pid(), off, on },
    !!pid() && off.fileMadeMs !== null && on.fileMadeMs !== null,
  )
  if (process.env.C15_DEBUG) {
    const all = JSON.parse(execFileSync('claude', ['agents', '--json', '--all']).toString()) as Record<
      string,
      unknown
    >[]
    console.log('C15DEBUG', JSON.stringify(all.filter((x) => String(x.cwd).startsWith(realWork))))
    console.log(
      'C15DEBUG cards',
      JSON.stringify(phone.ledger.cards),
      'tasks',
      JSON.stringify(phone.ledger.tasks.map((t) => [t.id, t.name, t.busy, t.window])),
    )
  }
  // Cleanup: delete the two background tasks (and their worktrees)
  try {
    const all = JSON.parse(execFileSync('claude', ['agents', '--json', '--all']).toString()) as {
      id?: string
      sessionId: string
      cwd: string
      kind: string
    }[]
    // The test's own files first: `claude rm` keeps a worktree with uncommitted changes.
    execFileSync('find', [realWork, '-name', 'c15o*.txt', '-delete'])
    // `claude rm` takes the short id; a running one is stopped first.
    for (const a of all.filter((x) => x.cwd.startsWith(realWork) && x.kind !== 'interactive')) {
      const short = a.id ?? a.sessionId.slice(0, 8)
      for (const cmd of ['stop', 'rm']) {
        try {
          execFileSync('claude', [cmd, short], { stdio: 'ignore' })
        } catch {}
      }
    }
  } catch {}
}

// 18 open a copy / call back: after stopping with Esc in the terminal, a phone message gets window_stopped, then the phone's "Continue in a new copy";
// then /exit the window in the terminal, and a phone message with resume calls it back
if (want(18)) {
  await idle()
  const agents = () =>
    JSON.parse(execFileSync('claude', ['agents', '--json', '--all']).toString()) as {
      sessionId: string
      kind: string
      status?: string
      cwd: string
    }[]
  const realWork = execFileSync('realpath', [WORK]).toString().trim()
  await type(
    'Use the Bash tool to run exactly this command and nothing else, in the foreground (it takes about a minute, wait for it): ping -c 65 127.0.0.1',
  )
  await allowUntil(() => alive('ping -c 65 127.0.0.1'), 60_000)
  await sleep(1500)
  key(ESC)
  await sleep(3000)
  try {
    execFileSync('pkill', ['-f', 'ping -c 65 127.0.0.1'])
  } catch {}
  const t = taskId()
  const said = phone.say(t, 'Reply with exactly this word: c16stopped')
  await until(() => phone.statusOf(said)?.kind === 'done', 30_000)
  const before = agents()
    .filter((a) => a.cwd.startsWith(realWork) && a.kind === 'background')
    .map((a) => a.sessionId)
  const f = phone.request('task.fork', { task_id: t, text: 'Reply with exactly this word and nothing else: c16fork' })
  await until(() => phone.statusOf(f)?.kind === 'done', 60_000)
  const fr = (phone.statusOf(f) as any)?.result ?? {}
  await sleep(15_000)
  const copies = agents().filter(
    (a) => a.cwd.startsWith(realWork) && a.kind === 'background' && !before.includes(a.sessionId),
  )
  // Call back: /exit in the terminal, and after the window closes the phone sends a message with resume
  await type('/exit')
  await until(() => phone.ledger.tasks.find((x) => x.id === t)?.window === 'closed', 30_000)
  const closedSeen = phone.ledger.tasks.find((x) => x.id === t)?.window
  const back = phone.say(t, 'Reply with exactly this word and nothing else: c16back', { resume: true })
  await until(() => phone.statusOf(back)?.kind === 'done', 60_000)
  await sleep(15_000)
  const bg = agents().filter((a) => a.cwd.startsWith(realWork) && a.kind === 'background')
  report(
    'C16-18_fork_and_resume',
    {
      sayAfterStop: result(said),
      fork: fr.outcome,
      forkTask: fr.task_id ? phone.ledger.tasks.find((x) => x.id === fr.task_id)?.name : null,
      forkIsNewTask: !!fr.task_id && fr.task_id !== t,
      copiesStarted: copies.length,
      windowAfterExit: closedSeen,
      back: result(back),
      backMessage: (phone.statusOf(back) as any)?.result?.message,
      windowAfterBack: phone.ledger.tasks.find((x) => x.id === t)?.window,
      bgSessions: bg.map((a) => [a.sessionId.slice(0, 8), a.status]),
    },
    !!fr.task_id && fr.task_id !== t,
  )
  for (const a of bg) {
    const short = a.sessionId.slice(0, 8)
    for (const cmd of ['stop', 'rm']) {
      try {
        execFileSync('claude', [cmd, short], { stdio: 'ignore' })
      } catch {}
    }
  }
}

// 19 usage: after the window answers a sentence the phone sees today's tokens and quota; the usage page asked for by the phone has per-model, per-project, per-task numbers
if (want(19)) {
  // usage schema 2: Haiku main window, one Sonnet subtask; the phone asks for usage and sees four kinds of token,
  // the converted price per request, subtasks, and how far off Claude Code's own total is ("Other").
  await idle()
  await type(
    'Use the Agent tool exactly once with model "sonnet" and subagent_type "general-purpose", prompt: "Reply with the single word OK." Then reply with exactly this word and nothing else: c17usage',
  )
  await shows(/c17usage[\s\S]*c17usage/, 120_000, Math.max(0, screen.length - 300))
  await idle()
  await sleep(3000)
  const c = phone.ledger.computer
  // The phone's sync core (on main) does not know `usage` yet, so this intercepts the message the core sends
  let got: any = null
  const handle = (phone as any).handle.bind(phone)
  ;(phone as any).handle = (m: any) => {
    if (m?.type === 'usage') got = m
    return handle(m)
  }
  phone.request('usage.request', { schema: 2, range: 'week' })
  await until(() => !!got, 10_000)
  const today = got?.days?.at(-1)
  report(
    'C17-19_usage',
    {
      todayTokens: c?.today_tokens,
      h5: c?.quota?.h5 ?? null,
      d7: c?.quota?.d7 ?? null,
      schema: got?.schema,
      total: got?.total,
      official: got?.official_usd,
      leftover: got?.official_usd == null ? null : +(got.official_usd - got.total.usd).toFixed(8),
      today: today && { usd: today.usd, official: today.official_usd, requests: today.requests },
      byModel: got?.by_model?.map((m: any) => [m.label, m.usd, m.main, m.subagents]),
      byTask: got?.by_task?.map((t: any) => [t.name, t.models, t.subagents, t.usd]),
      prices: got?.prices,
    },
    got?.total != null,
  )
}

// 20 no sleep while a task runs: while a command runs pmset shows a caffeinate sleep assertion, and after the turn ends it is gone
if (want(20)) {
  await idle()
  // Other programs on this machine may start caffeinate too; only the core's own child process counts
  const held = () => {
    try {
      return (
        execFileSync('pgrep', ['-P', String(core.pid), 'caffeinate'])
          .toString()
          .trim().length > 0
      )
    } catch {
      return false
    }
  }
  const before = held()
  await type(
    'Use the Bash tool to run exactly this command and nothing else, in the foreground (it takes 20 seconds, wait for it): ping -c 20 127.0.0.1',
  )
  await allowUntil(() => alive('ping -c 20 127.0.0.1'), 60_000)
  const during = await until(held, 15_000, 500)
  await until(() => !alive('ping -c 20 127.0.0.1'), 40_000)
  await idle()
  const after = await until(() => !held(), 20_000, 500)
  report(
    'C19-20_keep_awake',
    { heldBefore: before, heldWhileRunningMs: during, releasedAfterMs: after },
    during !== null && after !== null,
  )
}

// 21 fallback hook (window opened with C8_NO_PLUGIN=1, no plugin): while the window is open, add
// `couchship-core hook` to the test folder's project-local settings (never touching ~/.claude); when the window wants to run a command a card goes to the phone, and after the phone allows it the command runs
if (want(21)) {
  await idle()
  const local = `${WORK}/.claude/settings.local.json`
  mkdirSync(`${WORK}/.claude`, { recursive: true })
  const hook = { type: 'command', command: `'${CORE}' hook`, timeout: 300 }
  writeFileSync(local, JSON.stringify({ hooks: { PermissionRequest: [{ matcher: '', hooks: [hook] }] } }))
  await sleep(2000)
  const file = `${WORK}/c21hook.txt`
  await type(`Use the Bash tool to run exactly this command and nothing else: touch ${file}`)
  let card: (typeof phone.ledger.cards)[number] | undefined
  const shown = await until(() => {
    card = phone.ledger.cards.find((c) => !seenCards.has(c.id))
    return !!card
  }, 60_000)
  if (card) seenCards.add(card.id)
  const a = card ? phone.answer(card.id, 'allow') : ''
  const made = await until(() => existsSync(file), 30_000)
  report(
    'C21-21_fallback_hook',
    {
      cardOnPhoneMs: shown,
      command: card ? (card as any).command : null,
      answer: a ? result(a) : null,
      fileMadeMs: made,
      tasks: phone.ledger.tasks.map((t) => t.name),
    },
    made !== null,
  )
  rmSync(local, { force: true })
}

// 22 Mac usage page: at the same moment ui.sock and the phone get identical usage, item by item;
// the 24 hours of day add up to today; with the usage page open, a sentence in the window changes it within seconds; toggle the quota alert switch
if (want(22)) {
  const { request } = await import('node:http')
  const ui = (method: string, path: string, body?: unknown) =>
    new Promise<any>((res, rej) => {
      const r = request(
        { socketPath: `${DIR}/run/ui.sock`, path, method, headers: { 'content-type': 'application/json' } },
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
  let got: any = null
  const handle = (phone as any).handle.bind(phone)
  ;(phone as any).handle = (m: any) => {
    if (m?.type === 'usage') got = m
    return handle(m)
  }
  const strip = (u: any) => {
    const { type: _t, device_id: _d, created_at: _c, ...rest } = u ?? {}
    return JSON.stringify(rest)
  }
  await idle()
  const same: Record<string, boolean> = {}
  for (const ask of [{ range: 'week' }, { range: 'month' }]) {
    got = null
    await ui('POST', '/v1/action', { type: 'requestUsage', ...ask })
    const mac = (await ui('GET', '/v1/state')).main.usage
    phone.request('usage.request', { schema: 2, ...ask })
    await until(() => !!got, 10_000)
    same[ask.range] = strip(mac) === strip(got)
    if (!same[ask.range]) console.log('differs', ask.range, strip(mac).slice(0, 400), '\n', strip(got).slice(0, 400))
  }
  const task = got?.by_task?.[0]?.task_id
  got = null
  await ui('POST', '/v1/action', { type: 'requestUsage', range: 'week', task_id: task })
  const macTask = (await ui('GET', '/v1/state')).main.usage
  phone.request('usage.request', { schema: 2, range: 'week', task_id: task })
  await until(() => !!got, 10_000)
  same.task = strip(macTask) === strip(got)
  await ui('POST', '/v1/action', { type: 'requestUsage', range: 'day' })
  let st = await ui('GET', '/v1/state')
  const day = st.main.usage
  const hourSum = day.hours.reduce((a: number, h: any) => a + h.usd, 0)
  const before = day.total.requests
  // With the usage page open: send a sentence in the window and long-poll until it changes
  const t0 = Date.now()
  await type('Reply with exactly this word and nothing else: c20usage')
  let changedMs: number | null = null
  for (let i = 0; i < 30 && changedMs === null; i++) {
    st = await ui('GET', `/v1/state?since=${st.version}&wait=5`)
    if (st.main?.usage?.total?.requests > before) changedMs = Date.now() - t0
  }
  await shows(/c20usage[\s\S]*c20usage/, 60_000, Math.max(0, screen.length - 300))
  await idle()
  const off = await ui('POST', '/v1/action', { type: 'setQuotaAlert', on: false })
  const offState = (await ui('GET', '/v1/state')).settings.quota_alert
  await ui('POST', '/v1/action', { type: 'setQuotaAlert', on: true })
  const onState = (await ui('GET', '/v1/state')).settings.quota_alert
  report(
    'C20-usage-mac',
    {
      sameAsPhone: same,
      hours: day.hours.length,
      hourSumEqualsToday: Math.abs(hourSum - day.days[0].usd) < 1e-9,
      todayUsd: day.days[0].usd,
      todayOfficial: day.days[0].official_usd,
      hourNow: day.hour_now,
      requestsBefore: before,
      requestsAfter: st.main?.usage?.total?.requests,
      msUntilPageChanged: changedMs,
      quotaAlert: { off: off.ok && offState === false, on: onState === true },
    },
    Object.values(same).every(Boolean) && Math.abs(hourSum - day.days[0].usd) < 1e-9,
  )
}

// 28 Mac usage page inside the app: CouchShip.app's usage page is open outside (COUCHSHIP_DATA_DIR=/tmp/pp-c8,
// -CouchShipPage usage) and asks for the last 7 days itself; the window first sends a sentence so there is usage, writes the marker b7-ready (for an outside screenshot), then compares what the app got with what the phone asked
// for at the same moment (last 7 days), item by item; then sends another sentence and checks the app's copy follows within seconds
if (want(28)) {
  const { request } = await import('node:http')
  const ui = (method: string, path: string) =>
    new Promise<any>((res, rej) => {
      const r = request({ socketPath: `${DIR}/run/ui.sock`, path, method }, (resp) => {
        let t = ''
        resp.on('data', (d) => (t += d))
        resp.on('end', () => res(t ? JSON.parse(t) : null))
      })
      r.on('error', rej)
      r.end()
    })
  let got: any = null
  const handle = (phone as any).handle.bind(phone)
  ;(phone as any).handle = (m: any) => {
    if (m?.type === 'usage') got = m
    return handle(m)
  }
  const strip = (u: any) => {
    const { type: _t, device_id: _d, created_at: _c, ...rest } = u ?? {}
    return JSON.stringify(rest)
  }
  await idle()
  await type('Reply with exactly this word and nothing else: b7usage')
  await shows(/b7usage[\s\S]*b7usage/, 60_000, Math.max(0, screen.length - 300))
  await idle()
  await sleep(3000)
  writeFileSync(`${DIR}/b7-ready`, '1')
  await sleep(6000)
  let st = await ui('GET', '/v1/state')
  phone.request('usage.request', { schema: 2, range: 'week' })
  await until(() => !!got, 10_000)
  const appWeek = st.main?.page === 'usage' && st.main?.range === 'week'
  const same = strip(st.main?.usage) === strip(got)
  if (!same) console.log('differs', strip(st.main?.usage).slice(0, 300), '\n', strip(got).slice(0, 300))
  const before = st.main?.usage?.total?.requests ?? 0
  const t0 = Date.now()
  await type('Reply with exactly this word and nothing else: b7again')
  let changedMs: number | null = null
  for (let i = 0; i < 30 && changedMs === null; i++) {
    st = await ui('GET', `/v1/state?since=${st.version}&wait=5`)
    if ((st.main?.usage?.total?.requests ?? 0) > before) changedMs = Date.now() - t0
  }
  await idle()
  writeFileSync(`${DIR}/b7-after`, '1')
  await sleep(4000)
  report(
    'B7-28_usage_in_app',
    {
      appAskedWeek: appWeek,
      sameAsPhone: same,
      usd: got?.total?.usd,
      official: got?.official_usd,
      requests: got?.total?.requests,
      periods: st.main?.periods,
      msUntilAppPageChanged: changedMs,
    },
    same === true,
  )
}

// 23 Mac menu bar count: the window raises a permission card, the phone does not answer, wait 8 seconds (meanwhile open CouchShip.app outside,
// COUCHSHIP_DATA_DIR=/tmp/pp-c8, the menu bar should show 1), then allow from the phone; the card is gone and the menu bar shows no number
if (want(23)) {
  await idle()
  const mark = `m0badge${Date.now() % 100000}`
  await type(`Use the Bash tool to run exactly this command and nothing else: touch ${WORK}/${mark}.txt`)
  const card = await newCard(seenCards)
  writeFileSync(`${DIR}/m0-card-up`, card?.id ?? '')
  await sleep(8000)
  const ans = card ? phone.answer(card.id, 'allow') : ''
  const ran = await until(() => existsSync(`${WORK}/${mark}.txt`), 60_000)
  writeFileSync(`${DIR}/m0-card-gone`, card?.id ?? '')
  await sleep(4000)
  report('M0-23_menubar_badge', { card: card?.kind, result: result(ans), fileMadeMs: ran }, ran !== null)
}

// 24 answer in the Mac mini window: the window raises a permission card, the phone does not answer; CouchShip.app is open outside (COUCHSHIP_DATA_DIR=/tmp/pp-c8,
// mini window open), apps/desktop/mac/scripts/press presses "Allow" in the mini window via accessibility (mouse untouched). Check the command really ran and the phone's card is withdrawn with
// answered_on_pc
if (want(24)) {
  await idle()
  const mark = `b1mini${Date.now() % 100000}`
  await type(`Use the Bash tool to run exactly this command and nothing else: touch ${WORK}/${mark}.txt`)
  const card = await newCard(seenCards)
  writeFileSync(`${DIR}/b1-card-up`, card?.id ?? '')
  const ran = await until(() => existsSync(`${WORK}/${mark}.txt`), 90_000)
  const removed = await until(() => card !== undefined && phone.removedCards.has(card.id), 15_000)
  report(
    'B1-24_answer_on_mini',
    {
      card: card?.kind,
      fileMadeMs: ran,
      phoneCardRemovedMs: removed,
      removeReason: card ? phone.removedCards.get(card.id) : null,
    },
    ran !== null && !!card && phone.removedCards.get(card.id) === 'answered_on_pc',
  )
}

// 25 answer in the Mac main window: CouchShip.app has the main window open (COUCHSHIP_DATA_DIR=/tmp/pp-c8), the phone does not answer.
// Permission card: press "Allow" in the main window from outside; question card: press "English". Each card writes /tmp/pp-c8/b2-<n> when it appears, for the outside to press (scripts/press)
if (want(25)) {
  await idle()
  const mark = `b2main${Date.now() % 100000}`
  await type(`Use the Bash tool to run exactly this command and nothing else: touch ${WORK}/${mark}.txt`)
  const card = await newCard(seenCards)
  writeFileSync(`${DIR}/b2-1`, card?.id ?? '')
  const ran = await until(() => existsSync(`${WORK}/${mark}.txt`), 90_000)
  const removed = await until(() => card !== undefined && phone.removedCards.has(card.id), 15_000)
  await idle()
  const from = screen.length
  await type(
    'Use the AskUserQuestion tool to ask me exactly one question, "Which language first?", with exactly two options: "Chinese" and "English". After I answer, reply with only the option I chose, in capital letters.',
  )
  const q = await newCard(seenCards, 60_000)
  writeFileSync(`${DIR}/b2-2`, q?.id ?? '')
  const followed = await shows(/ENGLISH/, 90_000, from)
  report(
    'B2-25_answer_on_main',
    {
      card: card?.kind,
      fileMadeMs: ran,
      phoneCardRemovedMs: removed,
      removeReason: card ? phone.removedCards.get(card.id) : null,
      question: q?.kind,
      questionRemoveReason: q ? phone.removedCards.get(q.id) : null,
      windowFollowed: followed !== null,
    },
    ran !== null && followed !== null,
  )
}

// 26 Mac main window plan approval (window opened with C8_MODE=plan): outside, press "Send back with a reason" on the decision bar, write a reason, "Send"; the window revises and resubmits,
// outside press "Approve"; press "Allow" when files are edited per the plan. Marker files b2-plan1, b2-plan2,b2-edit
if (want(26)) {
  await idle()
  await type(
    'Plan how to create a file named b2plan.txt in the current folder containing the word hi. Keep the plan to two short steps, then present it for approval.',
  )
  const first = await newCardOf('plan')
  writeFileSync(`${DIR}/b2-plan1`, first?.id ?? '')
  const second = await newCardOf('plan', 120_000)
  writeFileSync(`${DIR}/b2-plan2`, second?.id ?? '')
  const edit = await newCardOf('permission', 120_000)
  writeFileSync(`${DIR}/b2-edit`, edit?.id ?? '')
  const made = await until(() => existsSync(`${WORK}/b2plan2.txt`), 90_000)
  report(
    'B2-26_plan_on_main',
    {
      firstRemoveReason: first ? phone.removedCards.get(first.id) : null,
      secondMentionsNewName: second ? /b2plan2/.test(String((second as any).text ?? '')) : null,
      secondRemoveReason: second ? phone.removedCards.get(second.id) : null,
      edit: edit?.kind,
      fileMadeMs: made,
      oldNameMade: existsSync(`${WORK}/b2plan.txt`),
    },
    made !== null && !existsSync(`${WORK}/b2plan.txt`),
  )
}

// 27 Mac task details: outside, the main window's Tasks page (this task) is open; type "Reply with exactly: B4SAID" in the message box and press "Send"
// (marker b4-say); then have the window run sleep 120, allow on the phone, and once running press "Stop" outside (marker b4-stop) and check the sleep process is gone;
// finally edit a file in the test folder and compare the task page's changes on ui.sock with git status
if (want(27)) {
  await idle()
  const from = screen.length
  writeFileSync(`${DIR}/b4-say`, taskId())
  const said = await shows(/B4SAID/, 90_000, from)
  await idle()
  await type('Use the Bash tool to run exactly this command and nothing else: sleep 120')
  const card = await newCard(seenCards, 60_000)
  if (card) phone.answer(card.id, 'allow')
  const running = await until(() => {
    try {
      return execFileSync('pgrep', ['-f', '^sleep 120']).toString().trim() !== ''
    } catch {
      return false
    }
  }, 60_000)
  writeFileSync(`${DIR}/b4-stop`, taskId())
  const stopped = await until(() => {
    try {
      return execFileSync('pgrep', ['-f', '^sleep 120']).toString().trim() === ''
    } catch {
      return true
    }
  }, 60_000)
  writeFileSync(`${WORK}/b4-change.txt`, 'one\ntwo\n')
  report(
    'B4-27_task_detail',
    { said: said !== null, sleepRan: running !== null, stoppedMs: stopped },
    said !== null && running !== null && stopped !== null,
  )
}

// 30 Mac auto-allow: switch the task to regular auto; a project script asks first (allow on the phone); on the Mac's auto-allow page
// add an allow rule for this kind (autoRuleAdd on ui.sock, the action the page triggers), then run again: no card, passes by itself; remove the rule and run again:
// asks again. These show in the activity log. CouchShip's auto-allow page is open outside, screenshot at markers b8-rule and b8-gone
if (want(30)) {
  const { request } = await import('node:http')
  const ui = (method: string, path: string, body?: unknown) =>
    new Promise<any>((res, rej) => {
      const r = request(
        { socketPath: `${DIR}/run/ui.sock`, path, method, headers: { 'content-type': 'application/json' } },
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
  await idle()
  mkdirSync(`${WORK}/scripts`, { recursive: true })
  writeFileSync(
    `${WORK}/scripts/b8hello.mjs`,
    "import { writeFileSync } from 'node:fs'\nwriteFileSync(process.argv[2], 'hi')\n",
  )
  phone.request('task.tier', { task_id: taskId(), tier: 'auto', away_hours: 2 })
  await sleep(1500)
  const run = async (mark: string) => {
    await idle()
    await type(
      `Use the Bash tool to run exactly this command and nothing else: node scripts/b8hello.mjs ${WORK}/${mark}.txt`,
    )
  }
  // 1. No rule yet: it asks.
  await run('b8one')
  const first = await newCard(seenCards, 90_000)
  if (first) phone.answer(first.id, 'allow')
  const ranFirst = await until(() => existsSync(`${WORK}/b8one.txt`), 60_000)
  // 2. Add the rule on the Mac.
  await ui('POST', '/v1/action', { type: 'requestAuto' })
  await sleep(500)
  let st = await ui('GET', '/v1/state')
  const proj = (st.main?.projects ?? []).find((p: any) => p.name === 'pp-c8-work')
  const recent = (st.main?.recent ?? []).find(
    (r: any) => r.project_id === proj?.id && String(r.command).includes('b8hello'),
  )
  const add = await ui('POST', '/v1/action', {
    type: 'autoRuleAdd',
    project_id: proj?.id,
    kind: 'allow',
    pattern: recent?.pattern,
  })
  await sleep(1000)
  writeFileSync(`${DIR}/b8-rule`, '1')
  // 3. The same kind of command goes by itself.
  await run('b8two')
  const ranSecond = await until(() => existsSync(`${WORK}/b8two.txt`), 90_000)
  const cardSecond = await newCard(seenCards, 3_000)
  // 4. Take the rule away: it asks again.
  st = await ui('GET', '/v1/state')
  const rule = (st.main?.auto?.rules ?? []).find((r: any) => r.project_id === proj?.id)
  const removed = await ui('POST', '/v1/action', { type: 'autoRuleRemove', rule_id: rule?.id })
  await sleep(1000)
  writeFileSync(`${DIR}/b8-gone`, '1')
  await run('b8three')
  const third = await newCard(seenCards, 90_000)
  if (third) phone.answer(third.id, 'allow')
  const ranThird = await until(() => existsSync(`${WORK}/b8three.txt`), 60_000)
  await ui('POST', '/v1/action', { type: 'requestLog' })
  await sleep(500)
  st = await ui('GET', '/v1/state')
  const kinds = (st.main?.items ?? []).map((i: any) => i.kind)
  const autoItems = await ui('POST', '/v1/action', { type: 'requestAuto' }).then(() => ui('GET', '/v1/state'))
  report(
    'B8-30_auto_rule_on_mac',
    {
      firstAsked: first?.kind ?? null,
      firstRanMs: ranFirst,
      project: proj?.id ?? null,
      pattern: recent?.pattern ?? null,
      addResult: add,
      secondRanMs: ranSecond,
      secondAsked: cardSecond?.kind ?? null,
      removeResult: removed,
      thirdAsked: third?.kind ?? null,
      thirdRanMs: ranThird,
      logKinds: kinds.slice(0, 8),
      autoAllowedByRule: (autoItems.main?.auto?.items ?? []).filter((i: any) => i.rule_id === rule?.id).length,
    },
    ranSecond !== null && !cardSecond && !!third,
  )
}

// 40 new task on the Mac: CouchShip's New task page is open outside (this test folder is the project); first open one with isolated branch off
// (marker b5-off), then one with isolated branch on (marker b5-on); the phone sees both tasks, allow their cards on the phone, check where the files land
if (want(40)) {
  await idle()
  const realWork = execFileSync('realpath', [WORK]).toString().trim()
  const listed = await until(
    () => (phone.ledger.projects ?? []).some((p) => p.path === WORK || p.path === realWork),
    10_000,
  )
  const find = (file: string) => {
    try {
      return execFileSync('find', [realWork, '-name', file]).toString().trim()
    } catch {
      return ''
    }
  }
  const runOne = async (marker: string, file: string) => {
    const before = new Set(phone.ledger.tasks.map((t) => t.id))
    writeFileSync(`${DIR}/${marker}`, file)
    const made = await allowUntil(() => find(file).length > 0, 150_000)
    const task = phone.ledger.tasks.find((t) => !before.has(t.id))
    return { fileMadeMs: made, where: find(file).replace(realWork, '.'), phoneSawTask: !!task, branch: task?.branch }
  }
  const off = await runOne('b5-off', 'b5off.txt')
  const on = await runOne('b5-on', 'b5on.txt')
  report(
    'B5-40_new_task_on_mac',
    { projectListed: listed !== null, off, on },
    listed !== null && off.fileMadeMs !== null && on.fileMadeMs !== null,
  )
  try {
    const all = JSON.parse(execFileSync('claude', ['agents', '--json', '--all']).toString()) as {
      id?: string
      sessionId: string
      cwd: string
      kind: string
    }[]
    execFileSync('find', [realWork, '-name', 'b5o*.txt', '-delete'])
    for (const a of all.filter((x) => x.cwd.startsWith(realWork) && x.kind !== 'interactive')) {
      const short = a.id ?? a.sessionId.slice(0, 8)
      for (const cmd of ['stop', 'rm']) {
        try {
          execFileSync('claude', [cmd, short], { stdio: 'ignore' })
        } catch {}
      }
    }
  } catch {}
}

// 41 pick a model: choose Sonnet, low depth for this task (same path as the Mac task details model pill), the window answers one word,
// usage records this request under Sonnet, and the ledger task reads Sonnet 5.5 · low
if (want(41)) {
  await idle()
  let result: any = null
  const handle = (phone as any).handle.bind(phone)
  ;(phone as any).handle = (m: any) => {
    if (m?.type === 'task.model.result') result = m
    if (m?.type === 'usage') usageGot = m
    return handle(m)
  }
  let usageGot: any = null
  phone.request('task.model', { schema: 1, task_id: taskId(), model: 'sonnet', effort: 'low' })
  await until(() => !!result, 10_000)
  await sleep(1500)
  await type('Reply with exactly this word and nothing else: b5model')
  await shows(/b5model[\s\S]*b5model/, 120_000, Math.max(0, screen.length - 300))
  await idle()
  await sleep(3000)
  phone.request('usage.request', { schema: 2, range: 'week' })
  await until(() => !!usageGot, 10_000)
  const t = phone.ledger.tasks.find((x) => x.id === taskId()) as any
  report(
    'B5-41_model',
    {
      result: result && {
        outcome: result.outcome,
        model: result.model,
        label: result.model_label,
        effort: result.effort,
      },
      task: t && { model: t.model, label: t.model_label, effort: t.effort, by: t.model_by },
      byModel: usageGot?.by_model?.map((m: any) => [m.label, m.requests ?? m.main]),
    },
    result?.outcome === 'applied',
  )
}

// 42 multi-select and free-text answers handed to the window: the window asks a multi-select question, pick two from the Mac's path (ui.sock answerCard);
// then a free-text "Other" question (one question, must be typed), write a sentence from the Mac. Check the window recognizes it (the chosen text is in the reply)
if (want(42)) {
  const { request } = await import('node:http')
  const ui = (method: string, path: string, body?: unknown) =>
    new Promise<any>((res, rej) => {
      const r = request(
        { socketPath: `${DIR}/run/ui.sock`, path, method, headers: { 'content-type': 'application/json' } },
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
  await idle()
  let from = screen.length
  await type(
    'Use the AskUserQuestion tool to ask me exactly one question, "Which colors?", with multiSelect true and exactly three options: "Red", "Green" and "Blue". After I answer, reply with only the colors I chose, in capital letters, separated by spaces.',
  )
  const q = await newCard(seenCards, 60_000)
  const ids = (q?.options ?? [])
    .filter((o: any) => /red|blue/i.test(o.label))
    .map((o: any) => o.id)
    .join(',')
  const multiAnswer = q ? await ui('POST', '/v1/action', { type: 'answerCard', card_id: q.id, choice: ids }) : null
  const multiFollowed = await shows(/RED[\s\S]{0,20}BLUE|BLUE[\s\S]{0,20}RED/, 90_000, from)
  await idle()
  from = screen.length
  await type(
    'Use the AskUserQuestion tool to ask me exactly one question, "What should the project be called?", with exactly two options: "Alpha" and "Beta". After I answer, reply with only my answer in capital letters.',
  )
  const q2 = await newCard(seenCards, 60_000)
  const textAnswer = q2
    ? await ui('POST', '/v1/action', { type: 'answerCard', card_id: q2.id, choice: 'text:Zebra' })
    : null
  const textFollowed = await shows(/ZEBRA/, 90_000, from)
  report(
    'B12-42_multi_and_own_words',
    {
      multiCard: q && { multi: (q as any).multi, options: q.options?.map((o: any) => o.label) },
      multiAnswer,
      multiFollowed: multiFollowed !== null,
      textCard: q2 && { free_text: (q2 as any).free_text },
      textAnswer,
      textFollowed: textFollowed !== null,
    },
    multiFollowed !== null && textFollowed !== null,
  )
}

// 43 several questions at once (the card used to show only the first, the rest were lost): every question is in the card;
// answer all on the phone (one single-choice, one multi-select, one free text), the window replies per the answers; then once more answering on the Mac (answerCard)
if (want(43)) {
  const { request } = await import('node:http')
  const ui = (body: unknown) =>
    new Promise<any>((res, rej) => {
      const r = request(
        {
          socketPath: `${DIR}/run/ui.sock`,
          path: '/v1/action',
          method: 'POST',
          headers: { 'content-type': 'application/json' },
        },
        (resp) => {
          let t = ''
          resp.on('data', (d) => (t += d))
          resp.on('end', () => res(t ? JSON.parse(t) : null))
        },
      )
      r.on('error', rej)
      r.write(JSON.stringify(body))
      r.end()
    })
  const ask =
    'Use the AskUserQuestion tool ONCE with exactly three questions in the same call: (1) "Which animal?" with options "Cat" and "Dog"; (2) "Which colors?" with multiSelect true and options "Red", "Green" and "Blue"; (3) "Which city?" with options "Paris" and "Rome". After I answer, reply with one line: the three answers in capital letters, separated by " / ".'
  const idOf = (q: any, re: RegExp) => q?.options?.find((o: any) => re.test(o.label))?.id
  await idle()
  let from = screen.length
  await type(ask)
  const c1: any = await newCard(seenCards, 60_000)
  const parts1 = c1?.questions ?? []
  const choice1 = `parts:${JSON.stringify([idOf(parts1[0], /dog/i), [idOf(parts1[1], /red/i), idOf(parts1[1], /blue/i)].join(','), 'text:Tokyo'])}`
  const ans1 = c1 ? phone.answer(c1.id, choice1) : ''
  const followed1 = await shows(/DOG\s*\/\s*RED,?\s*BLUE\s*\/\s*TOKYO/, 90_000, from)
  await idle()
  from = screen.length
  await type(ask)
  const c2: any = await newCard(seenCards, 60_000)
  const parts2 = c2?.questions ?? []
  const choice2 = `parts:${JSON.stringify([idOf(parts2[0], /cat/i), idOf(parts2[1], /green/i), idOf(parts2[2], /rome/i)])}`
  const ans2 = c2 ? await ui({ type: 'answerCard', card_id: c2.id, choice: choice2 }) : null
  const followed2 = await shows(/CAT\s*\/\s*GREEN\s*\/\s*ROME/, 90_000, from)
  report(
    'C8-43_several_questions',
    {
      questions: parts1.map((q: any) => q.question),
      multi: parts1.map((q: any) => !!q.multi),
      phoneChoice: choice1,
      phoneResult: ans1 ? result(ans1) : null,
      phoneFollowed: followed1 !== null,
      macChoice: choice2,
      macAnswer: ans2,
      macFollowed: followed2 !== null,
    },
    parts1.length === 3 && followed1 !== null && followed2 !== null,
  )
}

// 7 details: conversation, commands that ran
if (want(7)) {
  await idle()
  phone.requestDetail(taskId())
  await until(() => !!phone.details.get(taskId()), 10_000)
  const d = phone.details.get(taskId())
  report(
    'C8-7_detail',
    {
      messages: d?.messages?.length ?? 0,
      fromPhone: d?.messages?.filter((m) => m.via === 'phone').length ?? 0,
      fromPc: d?.messages?.filter((m) => m.via === 'pc').length ?? 0,
      fromClaude: d?.messages?.filter((m) => m.who === 'claude').length ?? 0,
      commands: d?.commands?.map((c) => c.command.slice(0, 40)),
      running: d?.running?.length ?? null,
    },
    (d?.messages?.length ?? 0) > 0,
  )
}

// 8 relay drops and reconnects: cards raised while disconnected reach the phone after reconnecting, and answering on the phone executes as usual
if (want(8)) {
  await idle()
  await stopBroker()
  const mark = `c8relay${Date.now() % 100000}`
  await type(`Use the Bash tool to run exactly this command and nothing else: touch ${WORK}/${mark}.txt`)
  await sleep(8000)
  const sawWhileDown = phone.ledger.cards.some((c) => !seenCards.has(c.id))
  const t = Date.now()
  await startBroker()
  const card = await newCard(seenCards, 60_000)
  const caughtUpMs = card ? Date.now() - t : null
  const ans = card ? phone.answer(card.id, 'allow') : ''
  const ran = await until(() => existsSync(`${WORK}/${mark}.txt`), 30_000)
  report(
    'C8-8_relay_down_then_up',
    {
      phoneSawCardWhileDown: sawWhileDown,
      cardOnPhoneAfterUpMs: caughtUpMs,
      result: result(ans),
      fileMade: ran !== null,
    },
    caughtUpMs !== null && ran !== null,
  )
}

// 9 core shut down: the window still asks on the computer, no default approval
if (want(9)) {
  await idle()
  await stopCore()
  const mark = `c8off${Date.now() % 100000}`
  const from = screen.length
  await type(`Use the Bash tool to run exactly this command and nothing else: touch ${WORK}/${mark}.txt`)
  const dialog = await shows(/Do\s*you\s*want\s*to\s*proceed/i, 60_000, from)
  await sleep(5000)
  const madeWithoutAsking = existsSync(`${WORK}/${mark}.txt`)
  key(ESC)
  await sleep(2000)
  report('C8-9_core_off', { terminalAsks: dialog !== null, madeWithoutAsking }, dialog !== null && !madeWithoutAsking)
  await startCore()
}

// 50-56 questions in the window can all be answered on the phone: core disconnects, quits and returns; old plugin (C8_PLUGIN) runs 50 and 56
const killCore = () =>
  new Promise<void>((ok) => {
    core.once('exit', () => ok())
    core.kill('SIGKILL') // crashed, not a planned restart
  })
/** "Quit CouchShip": hanging cards reply pass and hand the window back at once. */
const quitCore = () =>
  new Promise<void>((ok) => {
    core.once('exit', () => ok())
    const r = httpRequest({
      socketPath: `${DIR}/run/ui.sock`,
      path: '/v1/action',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
    })
    r.on('error', () => {})
    r.end(JSON.stringify({ type: 'quit' }))
  })
const inWindow = () => phone.ledger.tasks.find((x) => x.id === taskId())?.in_window ?? undefined
const askColour = (a = 'Red', b = 'Green') =>
  type(
    `Use the AskUserQuestion tool to ask me exactly one question, "Which colour?", with exactly two options: "${a}" and "${b}". After I answer, reply with only the option I chose, in capital letters, then a full stop.`,
  )
const openCard = (id: string) => phone.ledger.cards.some((c) => c.id === id)
const AWAY = Number(process.env.C8_AWAY_MS ?? 40_000)

if (want(50)) {
  await idle()
  const from = screen.length
  await askColour()
  const card = await newCard(seenCards, 60_000)
  await killCore()
  await sleep(AWAY)
  await startCore()
  // The core gives the plugin 20 seconds to recognize this card; if it is still there after that, it really is recognized again
  await sleep(25_000)
  const kept = !!card && openCard(card.id)
  const o = card?.options?.find((x) => /green/i.test(x.label))
  const ans = card && o && kept ? phone.answer(card.id, o.id) : ''
  const followed = kept ? await shows(/GREEN\./, 60_000, from) : null
  report(
    'C8-50_core_crashed_and_back',
    {
      awayMs: AWAY,
      cardKept: kept,
      removed: card ? phone.removedCards.get(card.id) : null,
      result: result(ans),
      windowFollowed: followed !== null,
    },
    kept && followed !== null && result(ans) === 'applied',
  )
}

if (want(51)) {
  await idle()
  const from = screen.length
  await killCore()
  await askColour()
  const dialog = await shows(/Which\s*colour\?/, 60_000, from + 300)
  await sleep(20_000)
  await startCore()
  const card = await newCard(seenCards, 30_000)
  const o = card?.options?.find((x) => /green/i.test(x.label))
  const ans = card && o ? phone.answer(card.id, o.id) : ''
  const followed = await shows(/GREEN\./, 60_000, from)
  report(
    'C8-51_asked_while_core_away',
    { terminalDialog: dialog !== null, card: card?.kind, result: result(ans), windowFollowed: followed !== null },
    !!card && followed !== null && result(ans) === 'applied',
  )
}

if (want(52)) {
  await idle()
  const from = screen.length
  await askColour()
  const card = await newCard(seenCards, 60_000)
  await killCore()
  await sleep(15_000)
  key(ENTER) // pick the first on the computer: Red
  const followed = await shows(/RED\./, 60_000, from)
  await startCore()
  const gone = await until(() => !!card && !openCard(card.id), 60_000)
  const o = card?.options?.find((x) => /green/i.test(x.label))
  const ans = card && o ? phone.answer(card.id, o.id) : ''
  await until(() => !!ans && phone.statusOf(ans)?.kind === 'done', 15_000)
  await sleep(5_000)
  const twice = /GREEN\./.test(screen.slice(from))
  report(
    'C8-52_answered_on_pc_while_core_away',
    { windowFollowed: followed !== null, cardGoneMs: gone, laterPhoneAnswer: result(ans), twice },
    followed !== null && gone !== null && result(ans) !== 'applied' && !twice,
  )
}

/** The question handed back to the window shows up on the phone (the core checks claude agents every 30 seconds). */
const returned = () => until(() => inWindow()?.can_answer === true, 120_000)
const answerReturned = (choice: string, card_id: string) =>
  phone.request('task.window', { task_id: taskId(), action: 'answer', card_id, choice })
// biome-ignore lint/suspicious/noExplicitAny: the phone's types do not have these two fields yet
const iwCard = () => (inWindow() as any)?.card

for (const step of [53, 56]) {
  if (!want(step)) continue
  // 53 new plugin, user quits and reopens; 56 old plugin, core crashed for a while
  await idle()
  const from = screen.length
  await askColour()
  await newCard(seenCards, 60_000)
  if (step === 53) await quitCore()
  else await killCore()
  if (step === 56) await sleep(AWAY)
  else await sleep(3_000)
  await startCore()
  const backMs = await returned()
  const c = iwCard()
  const o = c?.options?.find((x: { label: string }) => /green/i.test(x.label))
  const ans = o ? answerReturned(o.id, c.id) : ''
  const followed = o ? await shows(/GREEN\./, 60_000, from) : null
  await until(() => !!ans && phone.statusOf(ans)?.kind === 'done', 15_000)
  report(
    step === 53 ? 'C8-53_quit_then_answered_from_phone' : 'C8-56_old_plugin_answered_from_phone',
    {
      shownAfterMs: backMs,
      question: c?.question,
      result: result(ans),
      windowFollowed: followed !== null,
      inWindow: inWindow(),
    },
    followed !== null && result(ans) === 'applied',
  )
}

if (want(54)) {
  await idle()
  const mark = `${WORK}/c8ret${Date.now() % 100000}.txt`
  await type(
    `Use the Bash tool to run exactly this command and nothing else: echo ran >> ${mark}; ping -c 8 127.0.0.1 > /dev/null`,
  )
  await newCard(seenCards, 60_000)
  await quitCore()
  await sleep(3_000)
  await startCore()
  const backMs = await returned()
  const c = iwCard()
  const ans = c ? answerReturned('allow', c.id) : ''
  const ran = await until(() => existsSync(mark), 60_000)
  await idle()
  const times = ran === null ? 0 : readFileSync(mark, 'utf8').split('\n').filter(Boolean).length
  report(
    'C8-54_permission_back_in_window_allowed',
    {
      shownAfterMs: backMs,
      command: c?.command,
      result: result(ans),
      ranMs: ran,
      times,
      newCards: phone.ledger.cards.length,
    },
    result(ans) === 'applied' && times === 1,
  )
}

if (want(55)) {
  await idle()
  const from = screen.length
  await askColour('Black', 'White') // another color: the terminal redraws the previous steps' text
  await newCard(seenCards, 60_000)
  await quitCore()
  await sleep(3_000)
  await startCore()
  const backMs = await returned()
  const c = iwCard()
  const o = c?.options?.find((x: { label: string }) => /white/i.test(x.label))
  key(ENTER) // answered on the computer first: Black
  await shows(/BLACK\./, 60_000, from)
  const ans = o ? answerReturned(o.id, c.id) : ''
  await until(() => !!ans && phone.statusOf(ans)?.kind === 'done', 15_000)
  await sleep(5_000)
  const twice = /WHITE\./.test(screen.slice(from))
  report(
    'C8-55_back_in_window_answered_on_pc_first',
    { shownAfterMs: backMs, laterPhoneAnswer: result(ans), twice, inWindow: inWindow() },
    result(ans) === 'not_waiting' && !twice,
  )
}

// ------------------------------------------------------------------ clean up
clearInterval(ticker)
key('\x03')
await sleep(300)
key('\x03')
await sleep(1000)
win.kill('SIGTERM')
link.close()
await stopCore()
await stopBroker()
console.log('ALL', JSON.stringify(results), failed.length ? `FAIL ${failed.join(',')}` : 'PASS')
process.exit(failed.length ? 1 : 0)
