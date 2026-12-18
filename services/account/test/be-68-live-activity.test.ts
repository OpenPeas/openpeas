// BE-68: Live Activity pushes carry only the allowed fields; commands that look like secrets are never pushed;
// with plaintext switched off on the server only counts are sent; the relay stores no content; Live Activity token
// registration and deletion work like BE-32.
// APNs is replaced by a fake (no network); the tests only check when a push is sent, to whom, and what it carries.
// Whether a real device receives it is not tested.
// Test points:
//   1. Tokens: only active phones of the account; one start and one update token each, newest wins; deleted on DELETE,
//      device removal, account deletion, and when APNs says the token is invalid.
//   2. PC summary reports: PCs only; missing required fields, unknown fields, bad combinations, oversize -> 400, no push.
//   3. Pushed content-state has only the LaState fields (v w r plain top latest off); top has only the listed fields plus pc_id, pc.
//   4. Secret-looking input: the server re-checks; the command is never pushed and the button is just 'open'.
//   5. Plaintext off (server config or phone plain:false): counts only, off is just *.
//   6. No content stored: no task name, note, command or option in any DB table or log.
//   7. Merging: counts add up, top is the earliest; each phone only merges the PCs paired with it; offline, expiry, bye, out-of-order seq.
//   8. Rate: 2-second coalescing, identical content not pushed, only a new item makes a sound; end removes the update token; daily cap.
//   9. APNs request headers and body follow Apple's docs (apns-push-type: liveactivity, topic suffix .push-type.liveactivity).
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { after, before, test } from 'node:test'
import { configFromEnv } from '../src/config.ts'
import { LA_DAILY_MAX, secretInField } from '../src/push/live-activity.ts'
import {
  ApnsPusher,
  type LaPush,
  type LaTarget,
  type PushMessage,
  type PushResult,
  type PushTarget,
} from '../src/push/push.ts'
import { forMatching, looksSecret, looksSecretText, MATCH_MAX, SECRET_RULES, textWidth } from '../src/push/secret.ts'
import {
  MOBILE_SECRET_SAMPLES,
  NOT_SECRET_SAMPLES,
  PARTS_MAX,
  REVIEW_SAMPLES,
  randomInputs,
  SEPARATORS,
  SERVER_SECRET_SAMPLES,
} from './be-68-secret-inputs.ts'
import {
  actionMessage,
  Clock,
  call,
  claimPc,
  dbQuery,
  deviceRequest,
  emailLogin,
  makeApp,
  type Pc,
  type Phone,
  phoneFor,
  registerPhone,
  resetDb,
  signWith,
  sleep,
  testEnv,
} from './helpers.ts'

type App = Awaited<ReturnType<typeof makeApp>> & { liveActivityTick(): Promise<void> }

class FakePusher {
  sent: { target: PushTarget; msg: PushMessage }[] = []
  la: { target: LaTarget; push: LaPush }[] = []
  next: PushResult = 'sent'
  /** Test hook: called before sending (simulates another request arriving at the same time) */
  onSend?: (target: LaTarget, push?: LaPush) => Promise<void>
  async send(target: PushTarget, msg: PushMessage): Promise<PushResult> {
    this.sent.push({ target, msg })
    return 'sent'
  }
  async sendLiveActivity(target: LaTarget, push: LaPush): Promise<PushResult> {
    if (this.onSend) await this.onSend(target, push)
    this.la.push({ target, push })
    return this.next
  }
}
const fake = new FakePusher()
// Start in the middle of a UTC day so fast-forwarding minutes or hours never crosses midnight (the daily cap counts UTC days)
const clock = new Clock(Date.UTC(2026, 10, 11, 12, 0, 0))
const logs: string[] = []
let app: App

before(async () => {
  await resetDb()
  app = (await makeApp(clock, { logSink: (l: string) => logs.push(l) }, { pusher: fake as never })) as App
})
after(async () => {
  await app?.close()
})

const MIN = 60 * 1000
const hex = () => randomBytes(32).toString('hex')
let n = 0
let seqN = 1_000_000
const seq = () => ++seqN

// One account: one phone (push token registered), connected to `pcs` PCs by QR code
async function account(pcs = 1, labels = ['PC One', 'PC Two']) {
  n++
  const a = await emailLogin(app, `be68-${n}@example.com`)
  const phone = await phoneFor(app, a.access)
  const list: Pc[] = []
  for (let i = 0; i < pcs; i++) list.push(await claimPc(app, a.access, phone, labels[i]))
  return { a, phone, pcs: list, email: `be68-${n}@example.com` }
}
const putToken = (target: App, phone: Phone, body: Record<string, unknown>) =>
  deviceRequest(target, phone, 'PUT', '/v1/live-activity/token', {
    token: hex(),
    env: 'sandbox',
    lang: 'en',
    plain: true,
    ...body,
  })
const startTok = (phone: Phone, target: App = app) => putToken(target, phone, { kind: 'start' })
const updateTok = (phone: Phone, target: App = app) => putToken(target, phone, { kind: 'update', activity: 'A-1' })
const report = (pc: Pc, body: Record<string, unknown>, target: App = app) =>
  deviceRequest(target, pc, 'POST', '/v1/push/live-activity', { seq: seq(), ...body })
const cmdTop = (more: Record<string, unknown> = {}) => ({
  card: 'c_1',
  task_id: 't_1',
  task: 'Relay disconnect test',
  since: 1762650000,
  k: 'cmd',
  t: 'Check whether messages get lost on disconnect',
  cmd: 'node chaos.mjs --drop 0.3',
  act: 'allow',
  ...more,
})
const laRow = async (phone: Phone) =>
  (await dbQuery('SELECT * FROM live_activity_tokens WHERE device_id = $1', [phone.id]))[0]
function lastFor(phone: Phone): { target: LaTarget; push: LaPush } {
  const x = fake.la.filter((p) => p.target.device_id === phone.id).at(-1)
  assert.ok(x, 'this phone received nothing')
  return x
}
function topOf(phone: Phone): NonNullable<LaPush['contentState']['top']> {
  const t = lastFor(phone).push.contentState.top
  assert.ok(t, 'no top')
  return t
}
const countFor = (phone: Phone) => fake.la.filter((x) => x.target.device_id === phone.id).length

test('BE-68 register Live Activity token: only active phones of the account; one start and one update token, newest wins; bad fields give 400', async () => {
  const { phone, pcs } = await account()
  const noSig = await call(app, 'PUT', '/v1/live-activity/token', {
    body: { kind: 'start', token: hex(), env: 'sandbox', plain: true },
  })
  assert.equal(noSig.status, 401)
  const byPc = await putToken(app, pcs[0] as unknown as Phone, { kind: 'start' })
  assert.equal(byPc.status, 403, 'a PC cannot register')
  for (const [why, body] of [
    ['unknown kind', { kind: 'stop' }],
    ['env is fcm (Android does not register here)', { kind: 'start', env: 'fcm' }],
    ['token is not hex', { kind: 'start', token: 'XYZ-not-hex-token' }],
    ['token too short', { kind: 'start', token: 'abcd' }],
    ['update without activity', { kind: 'update' }],
    ['start with activity', { kind: 'start', activity: 'A-1' }],
    ['bad activity format', { kind: 'update', activity: 'a b' }],
    ['plain is not a boolean', { kind: 'start', plain: 'true' }],
  ] as const) {
    const r = await putToken(app, phone, body)
    assert.equal(r.status, 400, `${why}：${r.raw}`)
  }
  const noPlain = await deviceRequest(app, phone, 'PUT', '/v1/live-activity/token', {
    kind: 'start',
    token: hex(),
    env: 'sandbox',
  })
  assert.equal(noPlain.status, 400, 'plain is required')
  assert.equal(await laRow(phone), undefined, 'nothing stored after the 400s')

  const s1 = hex()
  assert.equal((await putToken(app, phone, { kind: 'start', token: s1 })).status, 204)
  const u1 = hex()
  assert.equal(
    (await putToken(app, phone, { kind: 'update', token: u1, activity: 'A-1', env: 'production', lang: 'xx' })).status,
    204,
  )
  let row = await laRow(phone)
  assert.equal(row.start_token, s1)
  assert.equal(row.update_token, u1)
  assert.equal(row.activity, 'A-1')
  assert.equal(row.env, 'production')
  assert.equal(row.lang, 'en', 'unknown language falls back to en')
  const u2 = hex()
  assert.equal(
    (await putToken(app, phone, { kind: 'update', token: u2, activity: 'A-2', lang: 'ja', plain: false })).status,
    204,
  )
  row = await laRow(phone)
  assert.equal(row.start_token, s1, 'start token unaffected')
  assert.equal(row.update_token, u2, 'only the newest update token is kept')
  assert.equal(row.activity, 'A-2')
  assert.equal(row.plain, false)
  assert.equal(row.lang, 'ja')
  assert.equal(
    (await dbQuery('SELECT 1 FROM live_activity_tokens WHERE device_id = $1', [phone.id])).length,
    1,
    'one row per phone',
  )
})

test('BE-68 delete Live Activity token (same as BE-32): DELETE removes both kinds; device removal and account deletion remove them too', async () => {
  const x = await account()
  await startTok(x.phone)
  await updateTok(x.phone)
  const del = await deviceRequest(app, x.phone, 'DELETE', '/v1/live-activity/token')
  assert.equal(del.status, 204)
  assert.equal(await laRow(x.phone), undefined)
  assert.equal((await deviceRequest(app, x.phone, 'DELETE', '/v1/live-activity/token')).status, 204, '204 even if never registered')
  const byPc = await deviceRequest(app, x.pcs[0], 'DELETE', '/v1/live-activity/token')
  assert.equal(byPc.status, 403, 'a PC cannot call this')

  const second = await registerPhone(app, (await emailLogin(app, x.email)).access, 'Phone to remove')
  await startTok(second)
  await updateTok(second)
  const rm = await call(app, 'DELETE', `/v1/devices/${second.id}`, { token: x.a.access })
  assert.equal(rm.status, 204)
  assert.equal(await laRow(second), undefined, 'device removed from account: tokens deleted too')

  await startTok(x.phone)
  const gone = await call(app, 'POST', '/v1/account/delete', { token: x.a.access, body: { confirm: 'DELETE' } })
  assert.equal(gone.status, 204, gone.raw)
  assert.equal(await laRow(x.phone), undefined, 'account deleted: tokens deleted too')
})

test('BE-68 APNs says a token is invalid: an invalid update token deletes the update token, an invalid start token deletes the start token', async () => {
  const x = await account()
  await startTok(x.phone)
  await updateTok(x.phone)
  fake.next = 'gone'
  try {
    const r = await report(x.pcs[0], { waiting: 1, running: 0, top: cmdTop() })
    assert.equal(r.status, 202)
    assert.equal(lastFor(x.phone).target.kind, 'update')
    let row = await laRow(x.phone)
    assert.equal(row.update_token, null)
    assert.ok(row.start_token, 'start token is kept')
    clock.advance(3000)
    await report(x.pcs[0], { waiting: 2, running: 0, top: cmdTop() })
    assert.equal(lastFor(x.phone).target.kind, 'start', 'without an update token the start token is used')
    row = await laRow(x.phone)
    assert.equal(row?.start_token ?? null, null)
  } finally {
    fake.next = 'sent'
  }
})

test('BE-68 PC summary report: PCs only; missing required fields, unknown fields and bad combinations all give 400, no push', async () => {
  const x = await account()
  await updateTok(x.phone)
  const noSig = await call(app, 'POST', '/v1/push/live-activity', { body: { seq: 1, waiting: 0, running: 0 } })
  assert.equal(noSig.status, 401)
  const byPhone = await deviceRequest(app, x.phone, 'POST', '/v1/push/live-activity', {
    seq: seq(),
    waiting: 1,
    running: 0,
  })
  assert.equal(byPhone.status, 403, 'a phone cannot report')
  const before = fake.la.length
  const bad: [string, Record<string, unknown>][] = [
    ['no waiting', { running: 0 }],
    ['no running', { waiting: 1 }],
    ['top missing card', { waiting: 1, running: 0, top: cmdTop({ card: undefined }) }],
    ['top missing task', { waiting: 1, running: 0, top: cmdTop({ task: undefined }) }],
    ['top missing since', { waiting: 1, running: 0, top: cmdTop({ since: undefined }) }],
    ['top missing k', { waiting: 1, running: 0, top: cmdTop({ k: undefined }) }],
    ['top missing act', { waiting: 1, running: 0, top: cmdTop({ act: undefined }) }],
    ['top missing task_id', { waiting: 1, running: 0, top: cmdTop({ task_id: undefined }) }],
    ['extra field in top (e.g. the full command)', { waiting: 1, running: 0, top: cmdTop({ full_cmd: 'x' }) }],
    ['top carries its own pc_id', { waiting: 1, running: 0, top: cmdTop({ pc_id: 'd_x' }) }],
    ['top is an array', { waiting: 1, running: 0, top: [] }],
    ['unknown k', { waiting: 1, running: 0, top: cmdTop({ k: 'shell' }) }],
    ['unknown act', { waiting: 1, running: 0, top: cmdTop({ act: 'approve' }) }],
    ['edit card with allow', { waiting: 1, running: 0, top: cmdTop({ k: 'edit', cmd: undefined, act: 'allow' }) }],
    ['merge card with allow', { waiting: 1, running: 0, top: cmdTop({ k: 'merge', cmd: undefined, act: 'allow' }) }],
    ['command card with options', { waiting: 1, running: 0, top: cmdTop({ act: 'options', opts: [{ id: 'a', label: 'OK' }] }) }],
    [
      'question with options act but no opts',
      { waiting: 1, running: 0, top: cmdTop({ k: 'question', cmd: undefined, act: 'options' }) },
    ],
    [
      '4 options',
      {
        waiting: 1,
        running: 0,
        top: cmdTop({
          k: 'question',
          cmd: undefined,
          act: 'options',
          opts: ['a', 'b', 'c', 'd'].map((id) => ({ id, label: id })),
        }),
      },
    ],
    [
      'option too wide (9 letters)',
      {
        waiting: 1,
        running: 0,
        top: cmdTop({ k: 'question', cmd: undefined, act: 'options', opts: [{ id: 'a', label: 'ninechars' }] }),
      },
    ],
    [
      'extra field in an option',
      {
        waiting: 1,
        running: 0,
        top: cmdTop({ k: 'question', cmd: undefined, act: 'options', opts: [{ id: 'a', label: 'OK', x: 1 }] }),
      },
    ],
    ['open with opts', { waiting: 1, running: 0, top: cmdTop({ act: 'open', opts: [{ id: 'a', label: 'OK' }] }) }],
    ['cmd on a non-command card', { waiting: 1, running: 0, top: cmdTop({ k: 'tool' }) }],
    ['n on a non-merge card', { waiting: 1, running: 0, top: cmdTop({ n: 3 }) }],
    ['bad card format', { waiting: 1, running: 0, top: cmdTop({ card: 'c 1' }) }],
    ['since is a fraction', { waiting: 1, running: 0, top: cmdTop({ since: 1.5 }) }],
    ['since is a string', { waiting: 1, running: 0, top: cmdTop({ since: '1762650000' }) }],
    ['waiting is 0 but top present', { waiting: 0, running: 1, top: cmdTop() }],
    ['waiting is negative', { waiting: -1, running: 0 }],
    ['bye with counts', { bye: true, waiting: 0 }],
    ['extra field title', { waiting: 1, running: 0, title: '1 thing is waiting' }],
  ]
  for (const [why, body] of bad) {
    const r = await report(x.pcs[0], body)
    assert.equal(r.status, 400, `${why}：${r.status} ${r.raw}`)
    assert.equal(r.body.error.code, 'invalid_request', why)
  }
  assert.equal(fake.la.length, before, 'nothing pushed after the 400s')
  const ok = await report(x.pcs[0], { waiting: 1, running: 0, top: cmdTop() })
  assert.equal(ok.status, 202, ok.raw)
  assert.deepEqual(Object.keys(ok.body).sort(), ['sent', 'throttled'])
  assert.equal(ok.body.sent, 1)
})

test('BE-68 pushes carry only LaState fields: counts add up, top is the earliest item with pc_id; PC name only with two or more paired PCs; start carries attributes-type', async () => {
  const x = await account(2)
  await startTok(x.phone)
  const [pc1, pc2] = x.pcs
  const r1 = await report(pc1, { waiting: 1, running: 1, top: cmdTop({ since: 1762650100 }) })
  assert.equal(r1.body.sent, 1)
  const first = lastFor(x.phone)
  assert.equal(first.target.kind, 'start')
  assert.equal(first.push.event, 'start')
  const body1 = JSON.parse(ApnsPusher.liveActivityPayload(first.push))
  assert.equal(body1.aps['attributes-type'], 'PPActivityAttributes')
  assert.deepEqual(body1.aps.attributes, {})
  assert.deepEqual(body1.aps['content-state'], {
    v: 1,
    w: 1,
    r: 1,
    plain: true,
    top: {
      pc_id: pc1.id,
      card: 'c_1',
      task_id: 't_1',
      task: 'Relay disconnect test',
      pc: 'PC One',
      since: 1762650100,
      k: 'cmd',
      t: 'Check whether messages get lost on disconnect',
      cmd: 'node chaos.mjs --drop 0.3',
      act: 'allow',
    },
  })

  await updateTok(x.phone)
  clock.advance(3000)
  const opts = [
    { id: 'o1', label: 'Plan A' },
    { id: 'o2', label: 'Skip' },
  ]
  await report(pc2, {
    waiting: 2,
    running: 0,
    top: {
      card: 'q_7',
      task_id: 't_2',
      task: 'Homepage redesign',
      since: 1762650200,
      k: 'question',
      t: 'Which plan',
      act: 'options',
      opts,
    },
  })
  const second = lastFor(x.phone)
  assert.equal(second.target.kind, 'update')
  assert.equal(second.push.event, 'update')
  const cs = second.push.contentState
  assert.equal(cs.w, 3, 'waiting counts add up')
  assert.equal(cs.r, 1, 'running counts add up')
  assert.equal(cs.top?.pc_id, pc2.id, 'the most recent question comes from the second PC')
  assert.equal(cs.top?.pc, 'PC Two')
  assert.deepEqual(cs.top?.opts, opts)
  const allowed = ['v', 'w', 'r', 'plain', 'top', 'latest', 'off']
  const topAllowed = ['pc_id', 'card', 'task_id', 'task', 'pc', 'since', 'k', 't', 'n', 'f', 'cmd', 'act', 'opts']
  for (const p of fake.la) {
    const body = JSON.parse(ApnsPusher.liveActivityPayload(p.push))
    for (const k of Object.keys(body)) assert.equal(k, 'aps', 'request body only has aps')
    for (const k of Object.keys(body.aps['content-state'])) assert.ok(allowed.includes(k), `extra content-state key ${k}`)
    for (const k of Object.keys(body.aps['content-state'].top ?? {})) assert.ok(topAllowed.includes(k), `extra top key ${k}`)
  }

  // Only one paired PC: no PC name
  const y = await account(1)
  await updateTok(y.phone)
  await report(y.pcs[0], { waiting: 1, running: 0, top: cmdTop() })
  assert.equal(lastFor(y.phone).push.contentState.top?.pc, undefined, 'no PC name with a single PC')
  // Only running tasks: latest, no top
  clock.advance(3000)
  await report(y.pcs[0], { waiting: 0, running: 2, latest: 'Homepage redesign' })
  const only = lastFor(y.phone).push.contentState
  assert.deepEqual(only, { v: 1, w: 0, r: 2, plain: true, latest: 'Homepage redesign' })
})

test('BE-68 secret-looking input: server fallback, the command is never pushed and the button is just open; secret-looking note, task name, options and latest are dropped too', async () => {
  const x = await account()
  await updateTok(x.phone)
  // All fake values, written in pieces so a pre-commit secret scan does not mistake them for real ones
  const secrets = [
    `curl -H "Authorization: Bearer ${'abcdefgh'}${'12345678'}"`,
    `export OPENAI_API_KEY=${'sk-'}${'abcdefghijklmnop'}`,
    'mysql -uroot -pS3cret db',
    'git clone https://bob:hunter2@github.com/x/y.git',
    'DB_PASSWORD=x npm start',
  ]
  for (const [i, cmd] of secrets.entries()) {
    clock.advance(3000)
    const r = await report(x.pcs[0], {
      waiting: 1,
      running: 0,
      top: cmdTop({ cmd: cmd.slice(0, 60), t: 'Deploy to the test server', since: 1762650000 + i }),
    })
    assert.equal(r.body.sent, 1, cmd)
    assert.equal(r.status, 202, r.raw)
    const top = topOf(x.phone)
    assert.equal(top.cmd, undefined, cmd)
    assert.equal(top.act, 'open', cmd)
    assert.equal(top.t, 'Deploy to the test server', 'note is kept as written')
    const raw = ApnsPusher.liveActivityPayload(lastFor(x.phone).push)
    for (const piece of ['Bearer', 'sk-', 'S3cret', 'hunter2', 'DB_PASSWORD'])
      assert.ok(!raw.includes(piece), `${piece} leaked into the push`)
  }
  const fakeKey = `${'ghp_'}${'abcdefghijklmnopqrstuvwxyz0123'}`
  clock.advance(3000)
  await report(x.pcs[0], { waiting: 1, running: 0, top: cmdTop({ cmd: 'ls', t: `echo ${fakeKey}` }) })
  let top = topOf(x.phone)
  assert.equal(top.t, undefined, 'secret-looking note: dropped')
  assert.equal(top.act, 'open')
  clock.advance(3000)
  await report(x.pcs[0], { waiting: 1, running: 0, top: cmdTop({ cmd: 'ls', task: `token=${'abcdefgh'}` }) })
  top = topOf(x.phone)
  assert.equal(top.task, '', 'secret-looking task name: replaced by empty')
  assert.equal(top.act, 'open')
  clock.advance(3000)
  await report(x.pcs[0], {
    waiting: 1,
    running: 0,
    top: { ...cmdTop({ k: 'question', cmd: undefined, act: 'options' }), opts: [{ id: 'a', label: 'pwd=x' }] },
  })
  top = topOf(x.phone)
  assert.equal(top.opts, undefined, 'secret-looking option: all options dropped')
  assert.equal(top.act, 'open')
  clock.advance(3000)
  await report(x.pcs[0], { waiting: 0, running: 1, latest: `x ${fakeKey}` })
  assert.equal(lastFor(x.phone).push.contentState.latest, undefined, 'secret-looking latest: dropped')
  // A normal command is pushed
  clock.advance(3000)
  await report(x.pcs[0], { waiting: 1, running: 0, top: cmdTop({ cmd: 'pnpm test --filter mobile' }) })
  top = topOf(x.phone)
  assert.equal(top.cmd, 'pnpm test --filter mobile')
  assert.equal(top.act, 'allow')
})

test('BE-68 secret detection: the server recognises everything the phone does (samples from apps/mobile/src/liveactivity/state.test.ts) plus a few more common forms; option width counts CJK as 2', () => {
  for (const cmd of MOBILE_SECRET_SAMPLES) assert.ok(looksSecret(cmd), cmd)
  // 6 forms the phone rules do not catch (fake values, written in pieces so a secret scan does not mistake them for real ones)
  for (const cmd of SERVER_SECRET_SAMPLES) assert.ok(looksSecret(cmd), cmd)
  // Plain text (notes, task names) only uses the value-based rules, not the generic command-style rules
  for (const text of ['Fix token refresh', 'Run auth tests', 'Change how key is shown', 'Test the -p flag'])
    assert.ok(!looksSecretText(text), `plain text wrongly flagged: ${text}`)
  for (const text of [`echo ${'ghp_'}${'abcdefghijklmnopqrstuvwxyz0123'}`, `token=${'abcdefgh'}`, 'pwd=x'])
    assert.ok(looksSecretText(text), text)
  for (const cmd of NOT_SECRET_SAMPLES) assert.ok(!looksSecret(cmd), `wrongly flagged: ${cmd}`)
  assert.equal(textWidth('用方案A'), 7) // zh-ok: CJK counts as width 2
  assert.equal(textWidth('四个汉字'), 8) // zh-ok: CJK counts as width 2
  assert.equal(textWidth('abc'), 3)
})

test('BE-68 plaintext off: with the server config off only counts are pushed and users cannot override it (server-config says false); phone plain:false also pushes counts only', async () => {
  const cfg = await call(app, 'GET', '/v1/server-config')
  assert.equal(cfg.body.live_activity_plain, true, 'plaintext is on by default')
  assert.ok(cfg.body.api_version >= 3)

  const off = (await makeApp(clock, { liveActivityPlain: false } as never, { pusher: fake as never })) as App
  try {
    const c2 = await call(off, 'GET', '/v1/server-config')
    assert.equal(c2.body.live_activity_plain, false)
    n++
    const a = await emailLogin(off, `be68-off-${n}@example.com`)
    const phone = await registerPhone(off, a.access)
    const pc1 = await claimPc(off, a.access, phone, 'Server room Mac')
    const pc2 = await claimPc(off, a.access, phone, 'Home Mac')
    await updateTok(phone, off)
    await report(pc2, { waiting: 1, running: 0, top: cmdTop() }, off)
    clock.advance(13 * MIN)
    await report(pc1, { waiting: 2, running: 1, top: cmdTop({ since: 1 }), latest: 'Homepage redesign' }, off)
    const cs = lastFor(phone).push.contentState
    assert.deepEqual(cs, { v: 1, w: 3, r: 1, plain: false, off: ['*'] }, 'only counts, running count and the offline marker')
    const raw = ApnsPusher.liveActivityPayload(lastFor(phone).push)
    for (const piece of ['Relay disconnect test', 'Check whether messages', 'chaos', 'Mac', 'Homepage redesign', pc1.id])
      assert.ok(!raw.includes(piece), piece)
  } finally {
    await off.close()
  }

  // Server left on; this phone turns plaintext off itself
  const x = await account(2)
  await putToken(app, x.phone, { kind: 'update', activity: 'A-9', plain: false })
  await report(x.pcs[0], { waiting: 1, running: 0, top: cmdTop() })
  assert.deepEqual(lastFor(x.phone).push.contentState, { v: 1, w: 1, r: 0, plain: false })
})

test('BE-68 relay stores no content: after summaries are reported, no task name, note, command or option appears in any DB table or log', async () => {
  const x = await account(1, ['HiddenPcA'])
  await updateTok(x.phone)
  const words = ['HiddenTaskB', 'HiddenNoteC', 'echo HiddenCmdD', 'HiddenOp', 'HiddenLatestE']
  await report(x.pcs[0], {
    waiting: 1,
    running: 0,
    top: cmdTop({ task: words[0], t: words[1], cmd: words[2] }),
  })
  clock.advance(3000)
  await report(x.pcs[0], {
    waiting: 1,
    running: 0,
    top: { ...cmdTop({ k: 'question', cmd: undefined, act: 'options' }), opts: [{ id: 'a', label: words[3] }] },
  })
  clock.advance(3000)
  await report(x.pcs[0], { waiting: 0, running: 1, latest: words[4] })
  assert.ok(
    fake.la.some((p) => JSON.stringify(p.push).includes(words[0])),
    'it was really pushed',
  )
  const tables = await dbQuery<{ table_name: string }>(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
  )
  assert.ok(tables.length >= 10)
  for (const { table_name } of tables) {
    const rows = await dbQuery<{ j: string }>(`SELECT row_to_json(t)::text AS j FROM "${table_name}" t`)
    const all = rows.map((r) => r.j).join('\n')
    for (const w of words) assert.ok(!all.includes(w), `${table_name} stored "${w}"`)
  }
  const log = logs.join('\n')
  for (const w of [...words, 'HiddenPcA']) assert.ok(!log.includes(w), `log contains "${w}"`)
})

test('BE-68 offline and expiry: 12 minutes of silence goes into off, waiting counts still count, running does not; bye is offline at once; dropped after 8 hours; smaller seq dropped; the server checks every second', async () => {
  const x = await account(2)
  await updateTok(x.phone)
  const [pc1, pc2] = x.pcs
  await report(pc1, { seq: 100, waiting: 1, running: 0, top: cmdTop() })
  await report(pc2, { waiting: 0, running: 1 })
  clock.advance(3000)
  const stale = await report(pc1, { seq: 99, waiting: 5, running: 0, top: cmdTop() })
  assert.equal(stale.status, 202)
  assert.equal(stale.body.sent, 0, 'seq smaller than last: dropped')
  assert.equal(lastFor(x.phone).push.contentState.w, 1)

  // pc2 stops reporting, pc1 keeps its heartbeat; after 12 minutes the server notices by itself
  for (let i = 0; i < 3; i++) {
    clock.advance(5 * MIN)
    await report(pc1, { waiting: 1, running: 0, top: cmdTop() })
  }
  await app.liveActivityTick()
  let cs = lastFor(x.phone).push.contentState
  assert.deepEqual(cs.off, ['PC Two'], 'two paired PCs: the PC name is written')
  assert.equal(cs.r, 0, 'an offline PC does not count as running')
  assert.equal(cs.w, 1, 'waiting still counts')

  // pc1 exits cleanly: offline at once
  clock.advance(3000)
  await report(pc1, { bye: true })
  cs = lastFor(x.phone).push.contentState
  assert.deepEqual([...(cs.off ?? [])].sort(), ['PC One', 'PC Two'])
  // After bye the PC restarts; a small seq is accepted again
  clock.advance(3000)
  const back = await report(pc1, { seq: 1, waiting: 1, running: 0, top: cmdTop() })
  assert.equal(back.body.sent, 1)
  assert.deepEqual(lastFor(x.phone).push.contentState.off, ['PC Two'])

  // 8 hours without a report: pc2 is dropped entirely, its counts no longer count
  for (let t = 0; t < 8 * 60; t += 5) {
    clock.advance(5 * MIN)
    await report(pc1, { waiting: 1, running: 0, top: cmdTop() })
  }
  await app.liveActivityTick()
  cs = lastFor(x.phone).push.contentState
  assert.equal(cs.r, 0)
  assert.equal(cs.off, undefined)

  // Account with a single PC: when it drops nobody reports, the server notices by itself and writes ['*']
  const y = await account(1)
  await updateTok(y.phone)
  await report(y.pcs[0], { waiting: 1, running: 0, top: cmdTop() })
  clock.advance(13 * MIN)
  await app.liveActivityTick()
  assert.deepEqual(lastFor(y.phone).push.contentState.off, ['*'])
})

test('BE-68 each phone only merges its paired PCs: a phone not yet approved by a PC gets neither its content nor its counts', async () => {
  const x = await account(1)
  await updateTok(x.phone)
  // A second phone joins the account: the PC's 'new phone needs my approval' is on by default and not yet approved, so no pairing
  const second = await registerPhone(app, (await emailLogin(app, `be68-${n}@example.com`)).access, 'New phone')
  await updateTok(second)
  await startTok(second)
  await report(x.pcs[0], { waiting: 2, running: 1, top: cmdTop() })
  assert.equal(lastFor(x.phone).push.contentState.w, 2)
  assert.equal(countFor(second), 0, 'an unpaired phone receives nothing')

  // Phone A is paired with two PCs, phone B only with the first (the approval flow is tested in the access tests; here the pairing row is written directly)
  const y = await account(2)
  const a = y.phone
  const b = await registerPhone(app, (await emailLogin(app, `be68-${n}@example.com`)).access, 'Phone B')
  await dbQuery(
    "INSERT INTO pairings (account_id, pc_device_id, phone_device_id, status, created_at_ms) VALUES ($1, $2, $3, 'active', $4)",
    [y.a.accountId, y.pcs[0].id, b.id, clock.now()],
  )
  await updateTok(a)
  await updateTok(b)
  const [pc1, pc2] = y.pcs
  await report(pc2, { waiting: 5, running: 3, top: cmdTop({ card: 'c_2', task: 'Second PC task', since: 200 }) })
  clock.advance(3000)
  await report(pc1, { waiting: 1, running: 1, top: cmdTop({ since: 100 }) })
  // pc2 stops reporting and is offline after 13 minutes; pc1 carries on
  clock.advance(13 * MIN)
  await report(pc1, { waiting: 1, running: 1, top: cmdTop({ since: 100 }) })
  const ca = lastFor(a).push.contentState
  assert.equal(ca.w, 6)
  assert.equal(ca.r, 1, 'the offline second PC does not count as running')
  assert.equal(ca.top?.pc_id, pc2.id, 'A sees the most recent question from the second PC')
  assert.deepEqual(ca.off, ['PC Two'])
  const cb = lastFor(b).push.contentState
  assert.equal(cb.w, 1, 'B counts exclude the second PC')
  assert.equal(cb.r, 1)
  assert.equal(cb.top?.pc_id, pc1.id)
  assert.equal(cb.top?.pc, undefined, 'B is paired with one PC only: no PC name')
  assert.equal(cb.off, undefined, 'B off does not include the second PC')
  for (const p of fake.la.filter((x) => x.target.device_id === b.id)) {
    const raw = JSON.stringify(p.push)
    for (const piece of ['Second PC task', 'c_2', pc2.id, 'PC Two'])
      assert.ok(!raw.includes(piece), `B received ${piece} from the second PC`)
  }
})

test('BE-68 rate limit: one phone gets only the last push within 2 seconds (sent later when due); identical content is not pushed; only a new item while away from the PC makes a sound', async () => {
  const x = await account(1)
  await updateTok(x.phone)
  const pc = x.pcs[0]
  const r1 = await report(pc, { waiting: 1, running: 0, top: cmdTop() })
  assert.equal(r1.body.sent, 1)
  let last = lastFor(x.phone).push
  assert.equal(last.priority, 10, 'new item, away from the PC: priority 10')
  assert.deepEqual(last.alert, { title: 'CouchShip', body: '1 thing needs you' })
  const body = JSON.parse(ApnsPusher.liveActivityPayload(last))
  assert.deepEqual(body.aps.alert, { title: 'CouchShip', body: '1 thing needs you' })

  clock.advance(500)
  const r2 = await report(pc, { waiting: 2, running: 0, top: cmdTop() })
  assert.deepEqual(r2.body, { sent: 0, throttled: true })
  clock.advance(500)
  await report(pc, { waiting: 3, running: 0, top: cmdTop() })
  assert.equal(countFor(x.phone), 1, 'nothing more within 2 seconds')
  clock.advance(900)
  await app.liveActivityTick()
  assert.equal(countFor(x.phone), 1, '1.9 seconds after the last push: the periodic check does not send either')
  clock.advance(200)
  await app.liveActivityTick()
  assert.equal(countFor(x.phone), 2, 'sent once when due')
  last = lastFor(x.phone).push
  assert.equal(last.contentState.w, 3, 'only the last state is pushed')
  assert.equal(last.priority, 10, 'a new item among the merged ones: still alerts')

  clock.advance(3000)
  const same = await report(pc, { waiting: 3, running: 0, top: cmdTop() })
  assert.deepEqual(same.body, { sent: 0, throttled: false }, 'identical content (heartbeat) is not pushed')
  assert.equal(countFor(x.phone), 2)

  clock.advance(3000)
  await report(pc, { waiting: 4, running: 0, quiet: true, top: cmdTop() })
  last = lastFor(x.phone).push
  assert.equal(last.priority, 5, 'user at the PC: no alert')
  assert.equal(last.alert, undefined)
  clock.advance(3000)
  await report(pc, { waiting: 2, running: 0, top: cmdTop() })
  last = lastFor(x.phone).push
  assert.equal(last.priority, 5, 'count went down: no alert')
  assert.equal(last.alert, undefined)

  // Nothing left: send end and delete the update token
  clock.advance(3000)
  await report(pc, { waiting: 0, running: 0 })
  last = lastFor(x.phone).push
  assert.equal(last.event, 'end')
  assert.deepEqual(last.contentState, { v: 1, w: 0, r: 0, plain: true })
  const endBody = JSON.parse(ApnsPusher.liveActivityPayload(last))
  assert.equal(endBody.aps['dismissal-date'], endBody.aps.timestamp, 'dismissed at once')
  assert.equal((await laRow(x.phone)).update_token, null)
  // No usable token: nothing is sent
  clock.advance(3000)
  await report(pc, { waiting: 1, running: 0, top: cmdTop() })
  assert.equal(lastFor(x.phone).push.event, 'end', 'no start token and no update token: nothing sent')
})

test('BE-68 start: without an update token the start token sends start, and start is not repeated within 60 seconds', async () => {
  const x = await account(1)
  await startTok(x.phone)
  const pc = x.pcs[0]
  await report(pc, { waiting: 1, running: 0, top: cmdTop() })
  assert.equal(lastFor(x.phone).push.event, 'start')
  clock.advance(3000)
  const again = await report(pc, { waiting: 2, running: 0, top: cmdTop() })
  assert.equal(again.body.sent, 0)
  assert.equal(countFor(x.phone), 1, 'no new start within 60 seconds')
  clock.advance(56 * 1000)
  await report(pc, { waiting: 3, running: 0, top: cmdTop() })
  assert.equal(countFor(x.phone), 1, '59 seconds after the last start: no start yet')
  clock.advance(2000)
  await report(pc, { waiting: 4, running: 0, top: cmdTop() })
  assert.equal(countFor(x.phone), 2)
  assert.equal(lastFor(x.phone).push.event, 'start')
  // Nothing waiting, nothing running and no update token: nothing is sent
  clock.advance(3000)
  await report(pc, { waiting: 0, running: 0 })
  assert.equal(countFor(x.phone), 2)
})

test('BE-68 daily cap (set to 3 in the test): once over, push only when counts change, at most once a minute per phone', async () => {
  const capped = (await makeApp(clock, { liveActivityDailyMax: 3 } as never, { pusher: fake as never })) as App
  try {
    n++
    const a = await emailLogin(capped, `be68-cap-${n}@example.com`)
    const phone = await registerPhone(capped, a.access)
    const pc = await claimPc(capped, a.access, phone)
    await updateTok(phone, capped)
    for (let i = 1; i <= 3; i++) {
      clock.advance(3000)
      await report(pc, { waiting: 1, running: 0, top: cmdTop({ since: i }) }, capped)
    }
    assert.equal(countFor(phone), 3)
    clock.advance(3000)
    const r = await report(pc, { waiting: 1, running: 0, top: cmdTop({ since: 9 }) }, capped)
    assert.deepEqual(r.body, { sent: 0, throttled: true }, 'counts unchanged: not pushed')
    clock.advance(3000)
    const soon = await report(pc, { waiting: 2, running: 0, top: cmdTop() }, capped)
    assert.deepEqual(soon.body, { sent: 0, throttled: true }, 'counts changed but less than a minute since the last push: not pushed')
    clock.advance(53 * 1000)
    const edge = await report(pc, { waiting: 3, running: 0, top: cmdTop() }, capped)
    assert.deepEqual(edge.body, { sent: 0, throttled: true }, '59 seconds since the last push: not pushed')
    clock.advance(2000)
    const later = await report(pc, { waiting: 4, running: 0, top: cmdTop() }, capped)
    assert.equal(later.body.sent, 1, 'counts changed and a full minute passed: pushed')
    assert.equal(countFor(phone), 4)
    clock.advance(MIN)
    await report(pc, { waiting: 4, running: 0, top: cmdTop({ since: 77 }) }, capped)
    assert.equal(countFor(phone), 4, 'only content changed, counts did not: not pushed')
    // The next day (UTC) counting starts over
    clock.advance(24 * 60 * MIN)
    await report(pc, { waiting: 4, running: 0, top: cmdTop({ since: 78 }) }, capped)
    assert.equal(countFor(phone), 5)
  } finally {
    await capped.close()
  }
  assert.equal(LA_DAILY_MAX, 2000, 'default is 2000 pushes per account per day')
})

test('BE-68 device removal and account deletion: the phone first gets end (no plaintext left on the lock screen), then the tokens are deleted; removing a PC immediately sends the phone a new state without that PC', async () => {
  // Remove a phone
  const x = await account(1)
  const second = await registerPhone(app, (await emailLogin(app, x.email)).access, 'Phone to remove')
  const pcB = await claimPc(app, x.a.access, second, 'PC B')
  await updateTok(second)
  await report(pcB, { waiting: 1, running: 0, top: cmdTop() })
  assert.equal(lastFor(second).push.event, 'update')
  clock.advance(500) // end must go out at once even within 2 seconds
  const rm = await call(app, 'DELETE', `/v1/devices/${second.id}`, { token: x.a.access })
  assert.equal(rm.status, 204)
  const end = lastFor(second)
  assert.equal(end.push.event, 'end')
  assert.equal(end.push.contentState.top, undefined)
  assert.equal(JSON.stringify(end.push).includes('Relay disconnect test'), false)
  assert.equal(await laRow(second), undefined, 'tokens deleted after end is sent')

  // Delete the account
  clock.advance(3000)
  await updateTok(x.phone)
  await report(x.pcs[0], { waiting: 2, running: 0, top: cmdTop() })
  clock.advance(500)
  const before = countFor(x.phone)
  const gone = await call(app, 'POST', '/v1/account/delete', { token: x.a.access, body: { confirm: 'DELETE' } })
  assert.equal(gone.status, 204, gone.raw)
  assert.equal(countFor(x.phone), before + 1)
  assert.equal(lastFor(x.phone).push.event, 'end')
  assert.equal(await laRow(x.phone), undefined)

  // Remove one of two PCs: the phone immediately gets a state with only the first PC
  const y = await account(2)
  await updateTok(y.phone)
  const [pc1, pc2] = y.pcs
  await report(pc1, { waiting: 1, running: 0, top: cmdTop({ since: 100 }) })
  clock.advance(3000)
  await report(pc2, { waiting: 2, running: 1, top: cmdTop({ card: 'c_9', task: 'Second PC task', since: 200 }) })
  assert.equal(lastFor(y.phone).push.contentState.top?.pc_id, pc2.id)
  clock.advance(3000)
  assert.equal((await call(app, 'DELETE', `/v1/devices/${pc2.id}`, { token: y.a.access })).status, 204)
  const after = lastFor(y.phone).push
  assert.equal(after.contentState.w, 1)
  assert.equal(after.contentState.r, 0)
  assert.equal(after.contentState.top?.pc_id, pc1.id)
  assert.ok(!JSON.stringify(after).includes('Second PC task'))

  // A phone paired with only this PC: gets end right after the PC is removed
  const z = await account(1)
  await updateTok(z.phone)
  await report(z.pcs[0], { waiting: 1, running: 0, top: cmdTop() })
  clock.advance(3000)
  assert.equal((await call(app, 'DELETE', `/v1/devices/${z.pcs[0].id}`, { token: z.a.access })).status, 204)
  assert.equal(lastFor(z.phone).push.event, 'end')
  assert.deepEqual(lastFor(z.phone).push.contentState, { v: 1, w: 0, r: 0, plain: true })
})

test('BE-68 phone switches to counts only (plain:false): pushed at once with the new setting, without waiting for the next PC report', async () => {
  const x = await account(1)
  const tok = hex()
  await putToken(app, x.phone, { kind: 'update', activity: 'A-1', token: tok })
  await report(x.pcs[0], { waiting: 1, running: 0, top: cmdTop() })
  assert.ok(lastFor(x.phone).push.contentState.top)
  clock.advance(3000)
  const before = countFor(x.phone)
  assert.equal(
    (await putToken(app, x.phone, { kind: 'update', activity: 'A-1', token: tok, plain: false })).status,
    204,
  )
  assert.equal(countFor(x.phone), before + 1, 'pushed right after registering')
  assert.deepEqual(lastFor(x.phone).push.contentState, { v: 1, w: 1, r: 0, plain: false })
  // Registering the same setting again: not pushed
  clock.advance(3000)
  await putToken(app, x.phone, { kind: 'update', activity: 'A-1', token: tok, plain: false })
  assert.equal(countFor(x.phone), before + 1)
})

test('BE-68 the two thresholds for offline and dropped: exactly 12 minutes is not yet offline, 1 second more is; exactly 8 hours is still kept (as offline), 1 second more is dropped', async () => {
  const y = await account(1)
  await updateTok(y.phone)
  await report(y.pcs[0], { waiting: 1, running: 0, top: cmdTop() })
  const first = countFor(y.phone)
  clock.advance(12 * MIN)
  await app.liveActivityTick()
  assert.equal(countFor(y.phone), first, 'exactly 12 minutes: not offline yet, no push')
  assert.equal(lastFor(y.phone).push.contentState.off, undefined)
  clock.advance(1000)
  await app.liveActivityTick()
  assert.deepEqual(lastFor(y.phone).push.contentState.off, ['*'], '12 minutes and 1 second: offline')

  const z = await account(2)
  await updateTok(z.phone)
  const [pc1, pc2] = z.pcs
  await report(pc2, { waiting: 0, running: 3 })
  clock.advance(8 * 60 * MIN - 3000)
  await report(pc1, { waiting: 0, running: 1 })
  clock.advance(3000)
  await app.liveActivityTick()
  let cs = lastFor(z.phone).push.contentState
  assert.equal(cs.r, 1, 'the offline PC does not count as running')
  assert.deepEqual(cs.off, ['PC Two'], 'exactly 8 hours: the offline PC is still kept')
  clock.advance(1000)
  await app.liveActivityTick()
  cs = lastFor(z.phone).push.contentState
  assert.equal(cs.r, 1)
  assert.equal(cs.off, undefined, '8 hours and 1 second: dropped entirely')
})

test('BE-68 values computed as-is by state.ts are accepted: empty note counts as absent, empty task name accepted, overlong truncated, newlines become spaces, counts still pushed', async () => {
  const x = await account(1)
  await updateTok(x.phone)
  const pc = x.pcs[0]
  const cases: [Record<string, unknown>, (t: NonNullable<LaPush['contentState']['top']>) => void][] = [
    [{ k: 'edit', t: '', cmd: undefined, act: 'open' }, (t) => assert.equal(t.t, undefined, 'an edit has no file name')],
    [{ k: 'tool', t: '', cmd: undefined, act: 'allow' }, (t) => assert.equal(t.t, undefined, 'empty tool name')],
    [{ task: '' }, (t) => assert.equal(t.task, '', 'task not found')],
    [{ task: 'q'.repeat(100) }, (t) => assert.equal(t.task, `${'q'.repeat(79)}…`)],
    [{ t: 'b'.repeat(300) }, (t) => assert.equal(t.t, `${'b'.repeat(199)}…`)],
    [{ cmd: 'm'.repeat(120) }, (t) => assert.equal(t.cmd, `${'m'.repeat(99)}…`)],
    [
      { k: 'question', cmd: undefined, act: 'open', t: 'Which\nplan?\tPick one' },
      (t) => assert.equal(t.t, 'Which plan? Pick one'),
    ],
    [{ t: '   ' }, (t) => assert.equal(t.t, undefined, 'whitespace only counts as absent')],
    [{ task: 'a\u202eb\u0000c' }, (t) => assert.equal(t.task, 'abc', 'control and bidi control characters removed')],
    [{ task: 'q'.repeat(80) }, (t) => assert.equal(t.task, 'q'.repeat(80), 'exactly 80 characters is not truncated')],
    [{ t: 'b'.repeat(200) }, (t) => assert.equal(t.t, 'b'.repeat(200), 'exactly 200 characters is not truncated')],
    [{ cmd: 'm'.repeat(100) }, (t) => assert.equal(t.cmd, 'm'.repeat(100), 'exactly 100 characters is not truncated')],
    [{ task: 'x'.repeat(2500) }, (t) => assert.equal(t.task, `${'x'.repeat(79)}…`, 'over 2000 is also truncated, not a 400')],
    [{ t: 'y'.repeat(2500) }, (t) => assert.equal(t.t, `${'y'.repeat(199)}…`)],
    [{ cmd: 'z'.repeat(2500) }, (t) => assert.equal(t.cmd, `${'z'.repeat(99)}…`)],
  ]
  for (const [i, [more, check]] of cases.entries()) {
    clock.advance(3000)
    const r = await report(pc, { waiting: i + 1, running: 0, top: cmdTop({ since: 1000 + i, ...more }) })
    assert.equal(r.status, 202, `${JSON.stringify(more)}：${r.raw}`)
    assert.equal(lastFor(x.phone).push.contentState.w, i + 1, 'counts still pushed')
    check(topOf(x.phone))
  }
  clock.advance(3000)
  await report(pc, { waiting: 0, running: 1, latest: '' })
  assert.equal(lastFor(x.phone).push.contentState.latest, undefined, 'empty latest counts as absent')
  clock.advance(3000)
  await report(pc, { waiting: 0, running: 2, latest: 'c'.repeat(100) })
  assert.equal(lastFor(x.phone).push.contentState.latest, `${'c'.repeat(79)}…`)
  clock.advance(3000)
  await report(pc, { waiting: 0, running: 3, latest: 'd'.repeat(80) })
  assert.equal(lastFor(x.phone).push.contentState.latest, 'd'.repeat(80), 'exactly 80 characters is not truncated')
  // Newline in the task name (state.ts assigns it to latest as-is): accepted, cleaned, still pushed
  clock.advance(3000)
  const nl = await report(pc, { waiting: 0, running: 4, latest: 'Home\npage\u0000' })
  assert.equal(nl.status, 202, nl.raw)
  assert.equal(lastFor(x.phone).push.contentState.latest, 'Home page')
  clock.advance(3000)
  await report(pc, { waiting: 0, running: 5, latest: 'e'.repeat(2500) })
  assert.equal(lastFor(x.phone).push.contentState.latest, `${'e'.repeat(79)}…`, 'over 2000 is also truncated')
  // seq equal to the last one: accepted
  clock.advance(3000)
  const same = await report(pc, { seq: 5_000_000, waiting: 0, running: 6 })
  assert.equal(same.body.sent, 1)
  clock.advance(3000)
  const again = await report(pc, { seq: 5_000_000, waiting: 0, running: 7 })
  assert.equal(again.body.sent, 1, 'equal seq accepted')
  seqN = 5_000_001
})

test('BE-68 the service checks on its own timer (real timer): sends when due by itself; when the only PC drops it pushes PC offline by itself', async () => {
  const c2 = new Clock(Date.UTC(2026, 10, 11, 12, 0, 0))
  const auto = (await makeApp(c2, { liveActivityTickMs: 20 } as never, { pusher: fake as never })) as App
  try {
    n++
    const a = await emailLogin(auto, `be68-auto-${n}@example.com`)
    const phone = await registerPhone(auto, a.access)
    const pc = await claimPc(auto, a.access, phone)
    await updateTok(phone, auto)
    await report(pc, { waiting: 1, running: 0, top: cmdTop() }, auto)
    c2.advance(500)
    const r = await report(pc, { waiting: 2, running: 0, top: cmdTop() }, auto)
    assert.deepEqual(r.body, { sent: 0, throttled: true })
    c2.advance(2000)
    for (let i = 0; i < 100 && countFor(phone) < 2; i++) await sleep(20)
    assert.equal(countFor(phone), 2, 'nobody called it, the timer sent it')
    assert.equal(lastFor(phone).push.contentState.w, 2)
    c2.advance(13 * MIN)
    for (let i = 0; i < 100 && lastFor(phone).push.contentState.off === undefined; i++) await sleep(20)
    assert.deepEqual(lastFor(phone).push.contentState.off, ['*'], 'nobody reported, the timer found the PC offline')
  } finally {
    await auto.close()
  }
})

test('BE-68 end sent when all counts are 0: content-state has only v, w, r, plain, no latest or off', async () => {
  const x = await account(2)
  await updateTok(x.phone)
  const [pc1, pc2] = x.pcs
  await report(pc2, { waiting: 0, running: 1 })
  clock.advance(3000)
  await report(pc1, { waiting: 0, running: 1, latest: 'Homepage redesign' })
  // pc2 goes offline after finishing, counted offline after 13 minutes
  clock.advance(3000)
  await report(pc2, { waiting: 0, running: 0 })
  clock.advance(13 * MIN)
  await report(pc1, { waiting: 0, running: 0, latest: 'Homepage redesign' })
  const last = lastFor(x.phone).push
  assert.equal(last.event, 'end')
  assert.deepEqual(last.contentState, { v: 1, w: 0, r: 0, plain: true })
})

test('BE-68 plaintext switched off after the daily cap is used up: that push still goes out (not subject to the daily cap or the unchanged-counts rule), the old plaintext is replaced', async () => {
  const capped = (await makeApp(clock, { liveActivityDailyMax: 1 } as never, { pusher: fake as never })) as App
  try {
    n++
    const a = await emailLogin(capped, `be68-capoff-${n}@example.com`)
    const phone = await registerPhone(capped, a.access)
    const pc = await claimPc(capped, a.access, phone)
    const tok = hex()
    await putToken(capped, phone, { kind: 'update', activity: 'A-1', token: tok })
    await report(pc, { waiting: 1, running: 0, top: cmdTop() }, capped)
    assert.equal(countFor(phone), 1, 'quota used up')
    clock.advance(500) // must be pushed at once even within 2 seconds
    await putToken(capped, phone, { kind: 'update', activity: 'A-1', token: tok, plain: false })
    assert.equal(countFor(phone), 2, 'the plaintext-off push still goes out')
    assert.deepEqual(lastFor(phone).push.contentState, { v: 1, w: 1, r: 0, plain: false })
  } finally {
    await capped.close()
  }
})

test('BE-68 two phones share the account daily cap', async () => {
  const capped = (await makeApp(clock, { liveActivityDailyMax: 3 } as never, { pusher: fake as never })) as App
  try {
    n++
    const a = await emailLogin(capped, `be68-cap2-${n}@example.com`)
    const p1 = await registerPhone(capped, a.access, 'Phone 1')
    const pc = await claimPc(capped, a.access, p1)
    const p2 = await registerPhone(capped, (await emailLogin(capped, `be68-cap2-${n}@example.com`)).access, 'Phone 2')
    await dbQuery(
      "INSERT INTO pairings (account_id, pc_device_id, phone_device_id, status, created_at_ms) VALUES ($1, $2, $3, 'active', $4)",
      [a.accountId, pc.id, p2.id, clock.now()],
    )
    await updateTok(p1, capped)
    await updateTok(p2, capped)
    await report(pc, { waiting: 1, running: 0, top: cmdTop() }, capped)
    assert.equal(countFor(p1) + countFor(p2), 2)
    clock.advance(3000)
    const r = await report(pc, { waiting: 1, running: 0, top: cmdTop({ since: 5 }) }, capped)
    assert.equal(countFor(p1) + countFor(p2), 3, 'the 3rd push uses up the quota')
    assert.equal(r.body.throttled, true, 'the other phone is blocked by the cap')
  } finally {
    await capped.close()
  }
})

test('BE-68 whether to alert: one PC gains an item while another loses one, the merged count does not grow, no alert', async () => {
  const x = await account(2)
  await updateTok(x.phone)
  const [pc1, pc2] = x.pcs
  await report(pc1, { waiting: 2, running: 0, top: cmdTop() })
  clock.advance(3000)
  await report(pc2, { waiting: 2, running: 0, top: cmdTop({ since: 5 }) })
  assert.equal(lastFor(x.phone).push.contentState.w, 4)
  const before = countFor(x.phone)
  clock.advance(500)
  await report(pc1, { waiting: 3, running: 0, top: cmdTop({ since: 1762650100 }) })
  clock.advance(500)
  await report(pc2, { waiting: 1, running: 0, top: cmdTop({ since: 5 }) })
  clock.advance(1500)
  await app.liveActivityTick()
  assert.equal(countFor(x.phone), before + 1, 'content changed (the latest question is a different item): pushed again')
  const last = lastFor(x.phone).push
  assert.equal(last.contentState.w, 4)
  assert.equal(last.contentState.top?.pc_id, pc1.id)
  assert.equal(last.priority, 5)
  assert.equal(last.alert, undefined)
})

test('BE-68 removing a phone while a push is in flight: the removed phone no longer receives plaintext', async () => {
  const x = await account(1)
  const second = await registerPhone(app, (await emailLogin(app, x.email)).access, 'Phone to remove')
  await dbQuery(
    "INSERT INTO pairings (account_id, pc_device_id, phone_device_id, status, created_at_ms) VALUES ($1, $2, $3, 'active', $4)",
    [x.a.accountId, x.pcs[0].id, second.id, clock.now()],
  )
  await updateTok(x.phone)
  await updateTok(second)
  // While sending to the first phone, remove the other from the account (simulates two requests arriving together)
  let fired = false
  let removed = ''
  fake.onSend = async (target) => {
    if (fired) return
    fired = true
    const other = target.device_id === x.phone.id ? second : x.phone
    removed = other.id
    await dbQuery("UPDATE devices SET status = 'revoked' WHERE id = $1", [other.id])
  }
  try {
    await report(x.pcs[0], { waiting: 1, running: 0, top: cmdTop() })
  } finally {
    fake.onSend = undefined
  }
  assert.ok(removed)
  assert.equal(fake.la.filter((p) => p.target.device_id === removed).length, 0, 'the removed phone was blocked before sending')
})

test('BE-68 removing a PC after a service restart: a phone paired with only that PC and with an update token registered still gets end', async () => {
  const x = await account(1)
  await updateTok(x.phone)
  await report(x.pcs[0], { waiting: 1, running: 0, top: cmdTop() })
  // Start a new process (empty memory) and remove the PC on it
  const fresh = (await makeApp(clock, {}, { pusher: fake as never })) as App
  try {
    const before = countFor(x.phone)
    clock.advance(500)
    assert.equal((await call(fresh, 'DELETE', `/v1/devices/${x.pcs[0].id}`, { token: x.a.access })).status, 204)
    assert.equal(countFor(x.phone), before + 1)
    assert.equal(lastFor(x.phone).push.event, 'end')
    assert.deepEqual(lastFor(x.phone).push.contentState, { v: 1, w: 0, r: 0, plain: true })
    assert.equal((await laRow(x.phone)).update_token, null, 'end was sent, update token invalidated')
  } finally {
    await fresh.close()
  }
})

// Pathological inputs (ReDoS): typical patterns that make backtracking regexes slow (quadratic, cubic)
const EVIL_UNITS: Record<string, string> = {
  longFlag: '--tokenx',
  docker: 'docker login ',
  letter: 'a',
  jwtHead: 'eyJ',
  keyword: 'token',
  mysql: 'mysql ',
  eqColon: '=a:b',
  shortFlag: ' -p',
  dash: '-',
  colonAt: ':@',
  slashRun: 'A1/',
  wordSpace: 'tokenx ',
  sudo: 'sudo -',
  scheme: 'a://',
}
const evil = (unit: string, len: number) => unit.repeat(Math.ceil(len / unit.length)).slice(0, len)

test('BE-68 no secret-detection rule backtracks catastrophically: 4 KB pathological input, every rule and every pattern under 50 ms', () => {
  assert.ok(SECRET_RULES.length >= 40)
  const slow: string[] = []
  for (const r of SECRET_RULES)
    for (const [k, unit] of Object.entries(EVIL_UNITS)) {
      const v = evil(unit, 4096)
      const t0 = performance.now()
      r.test(v)
      const ms = performance.now() - t0
      if (ms > 50) slow.push(`${r.name} × ${k}：${ms.toFixed(0)} ms`)
    }
  assert.deepEqual(slow, [])
  // Secret detection only looks at the first MATCH_MAX characters after cleaning, which is longer than the longest truncation pushed (200)
  assert.ok(MATCH_MAX >= 200 && MATCH_MAX <= 1024, `MATCH_MAX is ${MATCH_MAX}`)
  assert.equal(forMatching('x'.repeat(16000)).length, MATCH_MAX)
})

test('BE-68 16 KB of hostile text in latest, task, t, cmd: every request returns within 100 ms and the service does not stall', async () => {
  const x = await account(1)
  await updateTok(x.phone)
  const pc = x.pcs[0]
  const timed = async (body: Record<string, unknown>) => {
    const ch = await call(app, 'POST', `/v1/devices/${pc.id}/challenge`)
    const sig = signWith(pc.keys.signPriv, actionMessage(pc.id, ch.body.nonce, 'POST', '/v1/push/live-activity'))
    const t0 = performance.now()
    const r = await call(app, 'POST', '/v1/push/live-activity', {
      body: { seq: seq(), ...body },
      headers: { 'x-device-id': pc.id, 'x-nonce': ch.body.nonce, 'x-signature': sig },
    })
    return { r, ms: performance.now() - t0 }
  }
  const slow: string[] = []
  for (const [k, unit] of Object.entries(EVIL_UNITS)) {
    const v = evil(unit, 15000)
    for (const [field, body] of [
      ['latest', { waiting: 0, running: 1, latest: v }],
      ['task', { waiting: 1, running: 0, top: cmdTop({ task: v }) }],
      ['t', { waiting: 1, running: 0, top: cmdTop({ t: v }) }],
      ['cmd', { waiting: 1, running: 0, top: cmdTop({ cmd: v }) }],
    ] as const) {
      clock.advance(3000)
      const { r, ms } = await timed(body)
      assert.equal(r.status, 202, `${field} × ${k}：${r.raw.slice(0, 120)}`)
      if (ms > 100) slow.push(`${field} × ${k}：${ms.toFixed(0)} ms`)
    }
  }
  assert.deepEqual(slow, [])
})

test('BE-68 plaintext switch re-checked before sending: computed with plaintext, but the phone turned it off before sending, so this push is not sent', async () => {
  const x = await account(1)
  const second = await registerPhone(app, (await emailLogin(app, x.email)).access, 'Other phone')
  await dbQuery(
    "INSERT INTO pairings (account_id, pc_device_id, phone_device_id, status, created_at_ms) VALUES ($1, $2, $3, 'active', $4)",
    [x.a.accountId, x.pcs[0].id, second.id, clock.now()],
  )
  await updateTok(x.phone)
  await updateTok(second)
  let fired = false
  let flipped = ''
  fake.onSend = async (target) => {
    if (fired) return
    fired = true
    const other = target.device_id === x.phone.id ? second : x.phone
    flipped = other.id
    await dbQuery('UPDATE live_activity_tokens SET plain = false WHERE device_id = $1', [other.id])
  }
  try {
    await report(x.pcs[0], { waiting: 1, running: 0, top: cmdTop() })
  } finally {
    fake.onSend = undefined
  }
  assert.ok(flipped)
  const leaked = fake.la.filter((p) => p.target.device_id === flipped && p.push.contentState.plain)
  assert.equal(leaked.length, 0, 'the phone with plaintext off received no plaintext push')
})

test('BE-68 a phone with only a start token is removed: tokens deleted, send records cleared, no pushes afterwards (not being able to send end is a known limitation)', async () => {
  const x = await account(1)
  const second = await registerPhone(app, (await emailLogin(app, x.email)).access, 'Start-token-only phone')
  const pcB = await claimPc(app, x.a.access, second, 'PC B')
  await startTok(second)
  await report(pcB, { waiting: 1, running: 0, top: cmdTop() })
  assert.equal(lastFor(second).push.event, 'start')
  const n0 = countFor(second)
  assert.equal((await call(app, 'DELETE', `/v1/devices/${second.id}`, { token: x.a.access })).status, 204)
  assert.equal(await laRow(second), undefined, 'tokens deleted')
  assert.equal(countFor(second), n0, 'no update token, cannot send end')
  clock.advance(MIN * 2)
  await report(pcB, { waiting: 2, running: 0, top: cmdTop() })
  await app.liveActivityTick()
  assert.equal(countFor(second), n0, 'nothing at all after removal')
})

test('BE-68 differential test: whatever looksSecret in the mobile state.ts flags, the check used by the server route also flags on cmd and plain-text fields (not looser than the mobile app)', async () => {
  // Read-only import of the mobile file, never edited; the path is built from pieces so tsc does not look up mobile types
  const mobilePath = ['..', '..', '..', 'apps', 'mobile', 'src', 'liveactivity', 'state.ts'].join('/')
  // The mobile app uses the same rules as the server (apps/mobile/src/liveactivity/secret.ts), split into commands (looksSecret) and plain-text fields (looksSecretText),
  // so commands are compared with commands and plain text with plain text
  const mobile = (await import(new URL(mobilePath, import.meta.url).href)) as {
    looksSecret: (s: string) => boolean
    looksSecretText?: (s: string) => boolean
  }
  const fixed = [...MOBILE_SECRET_SAMPLES, ...SERVER_SECRET_SAMPLES, ...NOT_SECRET_SAMPLES, ...REVIEW_SAMPLES]
  const rand = randomInputs(6000)
  // The random generator works: every separator and every number of parts appeared
  assert.deepEqual(
    [...rand.sepSeen].sort(),
    SEPARATORS.map((_, i) => i),
  )
  assert.deepEqual(
    [...rand.partsSeen].sort((x, y) => x - y),
    Array.from({ length: PARTS_MAX }, (_, i) => i + 1),
  )
  const inputs = [...fixed, ...rand.inputs]
  let mobileYes = 0
  const looser: string[] = []
  for (const x of inputs) {
    if (!mobile.looksSecret(x)) continue
    mobileYes++
    // secretInField is the check scrubTop and latest use in the route
    if (!secretInField('cmd', x)) looser.push(`cmd：${JSON.stringify(x)}`)
    const mobileText = mobile.looksSecretText ? mobile.looksSecretText(x) : true
    if (mobileText && !secretInField('text', x)) looser.push(`text：${JSON.stringify(x)}`)
  }
  assert.ok(inputs.length >= 6000)
  assert.ok(mobileYes >= 2000, `mobile flagged only ${mobileYes} inputs, not enough samples`)
  assert.deepEqual(looser.slice(0, 20), [], `${looser.length} inputs where the server is looser than the mobile app`)
})

test('BE-68 route level: cmd, t, task, option and latest each hold an "a + NUL + sk-..." (flagged by mobile, only unflagged after cleaning), none of it is pushed', async () => {
  const x = await account(1)
  await updateTok(x.phone)
  const pc = x.pcs[0]
  const bad = `a\u0000sk-${'abcdefgh'}`
  const clean = `ask-${'abcdefgh'}`
  const raws: string[] = []
  const check = () => {
    const raw = ApnsPusher.liveActivityPayload(lastFor(x.phone).push)
    raws.push(raw)
    assert.ok(!raw.includes(clean) && !raw.includes('sk-abcdefgh'), raw)
  }
  clock.advance(3000)
  await report(pc, { waiting: 1, running: 0, top: cmdTop({ cmd: bad, since: 4001 }) })
  assert.equal(topOf(x.phone).cmd, undefined)
  assert.equal(topOf(x.phone).act, 'open')
  check()
  clock.advance(3000)
  await report(pc, { waiting: 2, running: 0, top: cmdTop({ t: bad, since: 4002 }) })
  assert.equal(topOf(x.phone).t, undefined)
  assert.equal(topOf(x.phone).cmd, undefined, 'secret-looking note: the command is not carried either (same as mobile state.ts)')
  check()
  clock.advance(3000)
  await report(pc, { waiting: 3, running: 0, top: cmdTop({ task: bad, since: 4003 }) })
  assert.equal(topOf(x.phone).task, '')
  check()
  clock.advance(3000)
  await report(pc, {
    waiting: 4,
    running: 0,
    top: {
      ...cmdTop({ k: 'question', cmd: undefined, act: 'options', since: 4004 }),
      opts: [{ id: 'a', label: 'a\u0000pwd=x' }],
    },
  })
  assert.equal(topOf(x.phone).opts, undefined)
  check()
  clock.advance(3000)
  const r = await report(pc, { waiting: 0, running: 1, latest: bad })
  assert.equal(r.status, 202)
  assert.equal(lastFor(x.phone).push.contentState.latest, undefined)
  check()
})

// Hold the first request after it has claimed the 2-second gap and daily count but before the DB query, send the whole second request, then release the first (fixed order)
function gateHook() {
  let armed = false
  let reached: () => void = () => {}
  let open: () => void = () => {}
  const reachedP = () =>
    new Promise<void>((r) => {
      reached = r
    })
  const hook = async (_stage: 'reserved', _id: string) => {
    if (!armed) return
    armed = false
    reached()
    await new Promise<void>((r) => {
      open = r
    })
  }
  return {
    hook,
    arm: () => {
      armed = true
      return reachedP()
    },
    release: () => open(),
  }
}

test('BE-68 concurrency (fixed order): the first request claims its slot and waits on the DB while the second arrives; the 2-second gap and the daily cap both hold', async () => {
  const g = gateHook()
  const raced = (await makeApp(clock, { liveActivityDailyMax: 3, liveActivityHook: g.hook } as never, {
    pusher: fake as never,
  })) as App
  try {
    n++
    const a = await emailLogin(raced, `be68-race-${n}@example.com`)
    const p1 = await registerPhone(raced, a.access, 'Phone 1')
    const pc1 = await claimPc(raced, a.access, p1, 'PC One')
    const p2 = await registerPhone(raced, (await emailLogin(raced, `be68-race-${n}@example.com`)).access, 'Phone 2')
    const pc2 = await claimPc(raced, a.access, p2, 'PC Two')
    await updateTok(p1, raced)
    await updateTok(p2, raced)

    // 2-second gap: same phone
    let reached = g.arm()
    const first = report(pc1, { waiting: 1, running: 0, top: cmdTop() }, raced)
    await reached
    const second = await report(pc1, { waiting: 2, running: 0, top: cmdTop() }, raced)
    g.release()
    await first
    assert.deepEqual(second.body, { sent: 0, throttled: true }, 'the second saw the slot the first claimed')
    assert.equal(countFor(p1), 1)

    // Daily cap: p2 uses the 2nd, 1 left; two phones at once each report changed content with unchanged counts
    await report(pc2, { waiting: 1, running: 0, top: cmdTop() }, raced)
    assert.equal(countFor(p1) + countFor(p2), 2)
    clock.advance(3000)
    reached = g.arm()
    const r1 = report(pc1, { waiting: 2, running: 0, top: cmdTop({ since: 7 }) }, raced)
    await reached
    const r2 = await report(pc2, { waiting: 1, running: 0, top: cmdTop({ since: 7 }) }, raced)
    g.release()
    await r1
    assert.deepEqual(r2.body, { sent: 0, throttled: true }, 'the 1 remaining slot was already claimed by the first')
    assert.equal(countFor(p1) + countFor(p2), 3, 'daily cap 3, not exceeded even when arriving together')
  } finally {
    await raced.close()
  }
})

test('BE-68 account deletion blocks pushes before sending end: a PC report that arrives while end is being sent is not pushed', async () => {
  const x = await account(1)
  await updateTok(x.phone)
  await report(x.pcs[0], { waiting: 1, running: 0, top: cmdTop() })
  clock.advance(3000)
  const before = countFor(x.phone)
  let fired = false
  let during: { status: number } | undefined
  fake.onSend = async (target) => {
    if (fired || target.device_id !== x.phone.id) return
    fired = true
    // End is being sent to this phone: the PC reports again meanwhile (content changed)
    during = await report(x.pcs[0], { waiting: 2, running: 0, top: cmdTop({ task: 'Task mid-delete' }) })
  }
  try {
    const gone = await call(app, 'POST', '/v1/account/delete', { token: x.a.access, body: { confirm: 'DELETE' } })
    assert.equal(gone.status, 204, gone.raw)
  } finally {
    fake.onSend = undefined
  }
  assert.ok(fired)
  assert.equal(during?.status, 202)
  const after = fake.la.filter((p) => p.target.device_id === x.phone.id).slice(before)
  assert.deepEqual(
    after.map((p) => p.push.event),
    ['end'],
    'only one end, the mid-delete report was not pushed',
  )
  assert.ok(!JSON.stringify(after).includes('Task mid-delete'))
})

test('BE-68 option label is lenient on input: newlines, control chars, U+2028 and U+2029 are cleaned and still pushed (202, counts pushed); U+200D is kept', async () => {
  const x = await account(1)
  await updateTok(x.phone)
  const q = (labels: string[], w: number) =>
    report(x.pcs[0], {
      waiting: w,
      running: 0,
      top: {
        ...cmdTop({ k: 'question', cmd: undefined, act: 'options', since: 3000 + w }),
        opts: labels.map((label, i) => ({ id: `o${i}`, label })),
      },
    })
  clock.advance(3000)
  let r = await q(['a\nb', 'c\u0000d', 'e\u2028f'], 1)
  assert.equal(r.status, 202, r.raw)
  let cs = lastFor(x.phone).push.contentState
  assert.equal(cs.w, 1)
  assert.deepEqual(
    cs.top?.opts?.map((o) => o.label),
    ['a b', 'cd', 'e f'],
    'newline and U+2028 count as whitespace and become a space, control characters removed',
  )
  clock.advance(3000)
  r = await q(['g\u2029h'], 1)
  assert.equal(r.status, 202, r.raw)
  assert.equal(lastFor(x.phone).push.contentState.top?.opts?.[0].label, 'g h', 'U+2029 also counts as whitespace')
  clock.advance(3000)
  r = await q(['i\u200dj'], 2)
  assert.equal(r.status, 202, r.raw)
  cs = lastFor(x.phone).push.contentState
  assert.equal(cs.top?.opts?.[0].label, 'i\u200dj', 'U+200D is kept (emoji are joined with it)')
  // Empty after cleaning: cannot be placed, only 'open' is shown, counts still pushed
  clock.advance(3000)
  r = await q(['\u0000\n'], 3)
  assert.equal(r.status, 202, r.raw)
  cs = lastFor(x.phone).push.contentState
  assert.equal(cs.w, 3)
  assert.equal(cs.top?.act, 'open')
  assert.equal(cs.top?.opts, undefined)
})

test('BE-68 a push already being computed before deletion starts (held at the claimed slot): released while end is sent, blocked before sending, nothing after end', async () => {
  const g = gateHook()
  const hooked = (await makeApp(clock, { liveActivityHook: g.hook } as never, { pusher: fake as never })) as App
  try {
    n++
    const a = await emailLogin(hooked, `be68-del1-${n}@example.com`)
    const phone = await registerPhone(hooked, a.access)
    const pc = await claimPc(hooked, a.access, phone)
    await updateTok(phone, hooked)
    await report(pc, { waiting: 1, running: 0, top: cmdTop() }, hooked)
    clock.advance(3000)
    const before = countFor(phone)
    // This one already passed the entry of report() and dispatch(), held at the claimed slot before the DB lookup
    const reached = g.arm()
    const inflight = report(pc, { waiting: 2, running: 0, top: cmdTop({ task: 'Task in flight before delete' }) }, hooked)
    await reached
    let sawEnd = false
    fake.onSend = async (target, push) => {
      if (target.device_id !== phone.id || push?.event !== 'end' || sawEnd) return
      sawEnd = true
      // Deletion is sending end: release that one now and wait for it to finish (the device is not yet removed, so only the 'deleting' check before sending can stop it)
      g.release()
      await inflight
    }
    try {
      const gone = await call(hooked, 'POST', '/v1/account/delete', { token: a.access, body: { confirm: 'DELETE' } })
      assert.equal(gone.status, 204, gone.raw)
    } finally {
      fake.onSend = undefined
    }
    assert.ok(sawEnd)
    const after = fake.la.filter((p) => p.target.device_id === phone.id).slice(before)
    assert.deepEqual(
      after.map((p) => p.push.event),
      ['end'],
      'only end, the push that was being computed before deletion was not sent',
    )
    assert.ok(!JSON.stringify(after).includes('Task in flight before delete'))
  } finally {
    await hooked.close()
  }
})

test('BE-68 timed resend during deletion does not enter the send path: blocked at the dispatch entry (does not even claim a slot)', async () => {
  const reachedFor: string[] = []
  const hooked = (await makeApp(
    clock,
    {
      liveActivityHook: async (_stage: 'reserved', id: string) => {
        reachedFor.push(id)
      },
    } as never,
    { pusher: fake as never },
  )) as App
  try {
    n++
    const a = await emailLogin(hooked, `be68-del2-${n}@example.com`)
    const phone = await registerPhone(hooked, a.access)
    const pc = await claimPc(hooked, a.access, phone)
    await updateTok(phone, hooked)
    await report(pc, { waiting: 1, running: 0, top: cmdTop() }, hooked)
    // Another report within 2 seconds: queued for resend
    clock.advance(500)
    const r = await report(pc, { waiting: 2, running: 0, top: cmdTop() }, hooked)
    assert.deepEqual(r.body, { sent: 0, throttled: true })
    let sawEnd = false
    let reachedDuringDelete = -1
    fake.onSend = async (target, push) => {
      if (target.device_id !== phone.id || push?.event !== 'end' || sawEnd) return
      sawEnd = true
      // Deletion is sending end: the resend time arrives and the periodic check runs once
      clock.advance(3000)
      const n0 = reachedFor.length
      await hooked.liveActivityTick()
      reachedDuringDelete = reachedFor.length - n0
    }
    try {
      const gone = await call(hooked, 'POST', '/v1/account/delete', { token: a.access, body: { confirm: 'DELETE' } })
      assert.equal(gone.status, 204, gone.raw)
    } finally {
      fake.onSend = undefined
    }
    assert.ok(sawEnd)
    assert.equal(reachedDuringDelete, 0, 'resend during deletion is blocked at the dispatch entry, never reaching the slot claim')
  } finally {
    await hooked.close()
  }
})

test('BE-68 the 2-second gap boundary: 1999 ms after the last push is still blocked, exactly 2000 ms is sent', async () => {
  const x = await account(1)
  await updateTok(x.phone)
  const pc = x.pcs[0]
  await report(pc, { waiting: 1, running: 0, top: cmdTop() })
  const c0 = countFor(x.phone)
  clock.advance(1999)
  const early = await report(pc, { waiting: 2, running: 0, top: cmdTop() })
  assert.deepEqual(early.body, { sent: 0, throttled: true }, '1999 ms: still inside the 2 seconds')
  clock.advance(1)
  await app.liveActivityTick()
  assert.equal(countFor(x.phone), c0 + 1, 'exactly 2 seconds: resent')
  clock.advance(2000)
  const exact = await report(pc, { waiting: 3, running: 0, top: cmdTop() })
  assert.deepEqual(exact.body, { sent: 1, throttled: false }, 'exactly 2000 ms after the last push: sent directly')
})

test('BE-68 APNs request: apns-push-type liveactivity, topic with .push-type.liveactivity suffix, priority, token in the path; an invalid token counts as gone', async () => {
  const http2 = await import('node:http2')
  const seen: { headers: Record<string, unknown>; body: string }[] = []
  const server = http2.createServer()
  server.on('stream', (stream, headers) => {
    let body = ''
    stream.setEncoding('utf8')
    stream.on('data', (c: string) => (body += c))
    stream.on('end', () => {
      seen.push({ headers: { ...headers }, body })
      const tok = String(headers[':path']).split('/').pop()
      if (tok === 'deadbeef00') {
        stream.respond({ ':status': 410, 'content-type': 'application/json' })
        stream.end(JSON.stringify({ reason: 'Unregistered' }))
        return
      }
      stream.respond({ ':status': 200 })
      stream.end()
    })
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()))
  const port = (server.address() as { port: number }).port
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const p = new ApnsPusher({
    keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    keyId: 'K',
    teamId: 'T',
    topic: 'app.example.couchship',
    host: `http://127.0.0.1:${port}`,
    timeoutMs: 1000,
  })
  const push: LaPush = {
    event: 'update',
    contentState: { v: 1, w: 1, r: 0, plain: true },
    timestamp: 1762650123,
    staleDate: 1762653723,
    priority: 10,
    alert: { title: 'CouchShip', body: '1 thing needs you' },
  }
  try {
    const ok = await p.sendLiveActivity({ device_id: 'd', token: 'abc123', env: 'sandbox', kind: 'update' }, push)
    assert.equal(ok, 'sent')
    const h = seen[0].headers
    assert.equal(h[':path'], '/3/device/abc123')
    assert.equal(h['apns-push-type'], 'liveactivity')
    assert.equal(h['apns-topic'], 'app.example.couchship.push-type.liveactivity')
    assert.equal(h['apns-priority'], '10')
    assert.match(String(h.authorization), /^bearer [\w-]+\.[\w-]+\.[\w-]+$/)
    const b = JSON.parse(seen[0].body)
    assert.deepEqual(b, {
      aps: {
        timestamp: 1762650123,
        event: 'update',
        'content-state': { v: 1, w: 1, r: 0, plain: true },
        'stale-date': 1762653723,
        alert: { title: 'CouchShip', body: '1 thing needs you' },
      },
    })
    const low = await p.sendLiveActivity(
      { device_id: 'd', token: 'abc124', env: 'sandbox', kind: 'update' },
      { ...push, priority: 5, alert: undefined },
    )
    assert.equal(low, 'sent')
    assert.equal(seen[1].headers['apns-priority'], '5')
    assert.equal(JSON.parse(seen[1].body).aps.alert, undefined)
    const gone = await p.sendLiveActivity({ device_id: 'd', token: 'deadbeef00', env: 'sandbox', kind: 'update' }, push)
    assert.equal(gone, 'gone')
  } finally {
    await new Promise<void>((ok) => server.close(() => ok()))
  }
})

test('BE-68 deploy config LIVE_ACTIVITY_PLAIN: unset means true, only true and false accepted, a typo refuses to start', () => {
  const e = testEnv()
  const base: NodeJS.ProcessEnv = {
    APP_ENV: 'test',
    DATABASE_URL: e.DATABASE_URL,
    BROKER_URL: e.BROKER_URL,
    BROKER_ADMIN_USER: e.BROKER_ADMIN_USER,
    BROKER_ADMIN_PASSWORD: e.BROKER_ADMIN_PASSWORD,
    BROKER_SERVICE_PASSWORD: e.BROKER_SERVICE_PASSWORD,
    DATA_KEY: e.DATA_KEY,
    RELAY_PUBLIC_URL: 'wss://relay.couchship.test/mqtt',
    EMAIL_OUTBOX: e.EMAIL_OUTBOX,
  }
  assert.equal(configFromEnv(base).liveActivityPlain, true)
  assert.equal(configFromEnv(base).liveActivityTickMs, 1000, 'the service checks once a second by itself')
  assert.equal(configFromEnv(base).liveActivityDailyMax, undefined, 'no env var for the daily cap, default 2000 is used')
  assert.equal(configFromEnv({ ...base, LIVE_ACTIVITY_PLAIN: 'true' }).liveActivityPlain, true)
  assert.equal(configFromEnv({ ...base, LIVE_ACTIVITY_PLAIN: 'false' }).liveActivityPlain, false)
  for (const v of ['0', 'no', 'False', 'off', ' false'])
    assert.throws(() => configFromEnv({ ...base, LIVE_ACTIVITY_PLAIN: v }), /LIVE_ACTIVITY_PLAIN/, v)
})
