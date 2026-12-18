// BE-68 (Live Activity push) companion dev switch APNS_OUTBOX: pushes are not sent to APNs; what the server would send to
// APNs is written to a file, one JSON line per push, so the phone side can check headers, body and target token outside the simulator.
// Non-production mode only (BE-41); when on it must raise a persistent warning (BE-48).
// Test points:
//   1. A regular push (five kinds) writes one line: time, kind alert, target token, environment, path, full headers, payload verbatim; counts as delivered (sent).
//   2. Live Activity start, update, end each write one line: kind liveactivity, topic plus .push-type.liveactivity, apns-priority.
//   3. Matches a real send: for the same input, the headers (minus authorization) and body that ApnsPusher sends to a local fake HTTP/2 server are identical to the file line.
//   4. Configured in production it refuses to start and the error names only the variable; setting it together with a direct APNs connection is also refused (either/or); without APNS_TOPIC it is refused.
//   5. File mode 0600, append-only; the logs contain no token or payload; the BE-48 persistent warning lists this item.
//   6. Wired into the service: the computer push request and Live Activity report both write to the file and the API still answers sent.
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { configFromEnv } from '../src/config.ts'
import { OutboxPusher } from '../src/push/outbox.ts'
import { ApnsPusher, type LaPush, type LaTarget, type PushMessage, type PushTarget } from '../src/push/push.ts'
import { insecureOptions } from '../src/security/startup-guard.ts'
import {
  Clock,
  claimPc,
  deviceRequest,
  emailLogin,
  makeApp,
  phoneFor,
  registerPc,
  resetDb,
  testEnv,
} from './helpers.ts'

const DIR = mkdtempSync(path.join(os.tmpdir(), 'pp-apns-outbox-'))
const TOPIC = 'app.example.couchship'
const NOW = Date.UTC(2026, 10, 12, 8, 0, 0)
const readLines = (file: string) =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
let fileSeq = 0
const newFile = () => path.join(DIR, `outbox-${++fileSeq}.jsonl`)

const alertTarget: PushTarget = {
  device_id: 'dev_1',
  platform: 'ios',
  token: 'ab'.repeat(32),
  env: 'sandbox',
  lang: 'en',
}
const alertMsg: PushMessage = { kind: 'need_you', args: { n: '2' }, data: { pc: 'pc_1' } }
const laPush = (event: LaPush['event'], more: Partial<LaPush> = {}): LaPush => ({
  event,
  contentState: { v: 1, w: 1, r: 0, plain: true },
  timestamp: 1762934400,
  staleDate: 1762938000,
  priority: 10,
  alert: { title: 'CouchShip', body: '1 thing needs you' },
  ...more,
})

after(() => {
  rmSync(DIR, { recursive: true, force: true })
})

test('BE-68 APNS_OUTBOX: a regular push writes one line with time, kind, token, environment, full headers and the payload verbatim, counted as delivered', async () => {
  const file = newFile()
  const p = new OutboxPusher({ file, topic: TOPIC, now: () => NOW })
  assert.equal(await p.send(alertTarget, alertMsg), 'sent')
  assert.equal(
    await p.send(
      { ...alertTarget, env: 'production', token: 'cd'.repeat(32) },
      { kind: 'login_notice', args: {}, data: {} },
    ),
    'sent',
  )
  const lines = readLines(file)
  assert.equal(lines.length, 2, 'one line per push, append-only')
  const [a, b] = lines
  assert.equal(a.at, NOW)
  assert.equal(a.time, new Date(NOW).toISOString())
  assert.equal(a.kind, 'alert')
  assert.equal(a.token, alertTarget.token)
  assert.equal(a.device_id, 'dev_1')
  assert.equal(a.env, 'sandbox')
  assert.equal(a.path, `/3/device/${alertTarget.token}`)
  assert.deepEqual(a.headers, {
    'apns-topic': TOPIC,
    'apns-push-type': 'alert',
    'apns-expiration': String(Math.floor((NOW + 10 * 60 * 1000) / 1000)),
  })
  assert.equal(JSON.stringify(a.payload), ApnsPusher.payload(alertTarget, alertMsg), 'payload verbatim')
  assert.deepEqual(a.payload, {
    aps: { alert: { title: 'CouchShip', body: '2 things need you' }, sound: 'default', 'content-available': 1 },
    pp: { kind: 'need_you', pc: 'pc_1' },
  })
  assert.equal(b.env, 'production')
  assert.equal(b.payload.pp.kind, 'login_notice')
  for (const l of lines) assert.equal(l.headers.authorization, undefined, 'no JWT is written (the outbox has no key)')
  // Android goes through FCM, not APNs: like ApnsPusher it is not sent (disabled) and not written
  assert.equal(await p.send({ ...alertTarget, platform: 'android' }, alertMsg), 'disabled')
  assert.equal(readLines(file).length, 2)
})

test('BE-68 APNS_OUTBOX: Live Activity start, update and end each write one line, topic plus .push-type.liveactivity, with apns-priority', async () => {
  const file = newFile()
  const p = new OutboxPusher({ file, topic: TOPIC, now: () => NOW })
  const t = (kind: LaTarget['kind']): LaTarget => ({
    device_id: 'dev_2',
    token: `${kind}-${'ef'.repeat(30)}`,
    env: 'sandbox',
    kind,
  })
  const pushes: [LaTarget, LaPush][] = [
    [t('start'), laPush('start')],
    [t('update'), laPush('update', { priority: 5, alert: undefined })],
    [t('update'), laPush('end', { dismissalDate: 1762935000, alert: undefined })],
  ]
  for (const [target, push] of pushes) assert.equal(await p.sendLiveActivity(target, push), 'sent')
  const lines = readLines(file)
  assert.equal(lines.length, 3)
  lines.forEach((l, i) => {
    const [target, push] = pushes[i]
    assert.equal(l.kind, 'liveactivity')
    assert.equal(l.event, push.event)
    assert.equal(l.token, target.token)
    assert.equal(l.token_kind, target.kind)
    assert.equal(l.env, 'sandbox')
    assert.equal(l.path, `/3/device/${target.token}`)
    assert.deepEqual(l.headers, {
      'apns-topic': `${TOPIC}.push-type.liveactivity`,
      'apns-push-type': 'liveactivity',
      'apns-priority': String(push.priority),
      'apns-expiration': String(Math.floor((NOW + 10 * 60 * 1000) / 1000)),
    })
    assert.equal(JSON.stringify(l.payload), ApnsPusher.liveActivityPayload(push))
  })
  assert.equal(lines[0].payload.aps['attributes-type'], 'PPActivityAttributes')
  assert.equal(lines[2].payload.aps['dismissal-date'], 1762935000)
})

test('BE-68 APNS_OUTBOX matches a real send: for the same input, the headers and body ApnsPusher sends to a local fake HTTP/2 server are identical to the file line', async () => {
  const http2 = await import('node:http2')
  const seen: { headers: Record<string, unknown>; body: string }[] = []
  const server = http2.createServer()
  server.on('stream', (stream, headers) => {
    let body = ''
    stream.setEncoding('utf8')
    stream.on('data', (c: string) => (body += c))
    stream.on('end', () => {
      seen.push({ headers: { ...headers }, body })
      stream.respond({ ':status': 200 })
      stream.end()
    })
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()))
  const port = (server.address() as { port: number }).port
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const real = new ApnsPusher({
    keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    keyId: 'K',
    teamId: 'T',
    topic: TOPIC,
    now: () => NOW,
    host: `http://127.0.0.1:${port}`,
    timeoutMs: 1000,
  })
  const file = newFile()
  const out = new OutboxPusher({ file, topic: TOPIC, now: () => NOW })
  const laT: LaTarget = { device_id: 'dev_3', token: '0f'.repeat(32), env: 'sandbox', kind: 'start' }
  try {
    for (const kind of ['need_you', 'result', 'reminder', 'login_notice', 'quota_low'] as const) {
      const msg: PushMessage = { kind, args: { n: '3' }, data: {} }
      assert.equal(await real.send(alertTarget, msg), 'sent')
      assert.equal(await out.send(alertTarget, msg), 'sent')
    }
    for (const push of [
      laPush('start'),
      laPush('update', { priority: 5, alert: undefined }),
      laPush('end', { dismissalDate: 1762935000 }),
    ]) {
      assert.equal(await real.sendLiveActivity(laT, push), 'sent')
      assert.equal(await out.sendLiveActivity(laT, push), 'sent')
    }
  } finally {
    await new Promise<void>((ok) => server.close(() => ok()))
  }
  const lines = readLines(file)
  assert.equal(lines.length, seen.length)
  assert.equal(seen.length, 8)
  seen.forEach((s, i) => {
    const l = lines[i]
    // A real send only adds the HTTP/2 pseudo-headers, authorization (JWT), and headers the local HTTP/2 stack adds itself
    const got: Record<string, string> = {}
    for (const [k, v] of Object.entries(s.headers)) if (k.startsWith('apns-')) got[k] = String(v)
    assert.deepEqual(l.headers, got, `request headers of line ${i + 1}`)
    assert.equal(s.headers[':method'], 'POST')
    assert.equal(s.headers[':path'], l.path)
    assert.match(String(s.headers.authorization), /^bearer /)
    assert.equal(JSON.stringify(l.payload), s.body, `request body of line ${i + 1}`)
  })
})

// Required production settings (values generated on the fly), same as be-48
function prodEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const e = testEnv()
  return {
    DATABASE_URL: e.DATABASE_URL,
    BROKER_URL: e.BROKER_URL,
    BROKER_ADMIN_USER: e.BROKER_ADMIN_USER,
    BROKER_ADMIN_PASSWORD: `admin-${randomBytes(6).toString('hex')}`,
    BROKER_SERVICE_PASSWORD: `service-${randomBytes(6).toString('hex')}`,
    DATA_KEY: e.DATA_KEY,
    RELAY_PUBLIC_URL: 'wss://relay.couchship.test/mqtt',
    SMTP_HOST: 'smtp.couchship.test',
    SMTP_USER: 'smtp-user',
    SMTP_PASSWORD: `smtp-${randomBytes(6).toString('hex')}`,
    SMTP_FROM: 'no-reply@couchship.test',
    ...extra,
  }
}
function refuses(fn: () => unknown): string {
  try {
    fn()
  } catch (e) {
    return (e as Error).message
  }
  assert.fail('should refuse to start but raised no error')
}

test('BE-68 APNS_OUTBOX: configured in production (APP_ENV unset or not development/test) it refuses to start and the error names only the variable', async () => {
  const file = newFile()
  for (const appEnv of [undefined, 'production', 'Development', 'staging']) {
    const msg = refuses(() => configFromEnv(prodEnv({ APP_ENV: appEnv, APNS_OUTBOX: file, APNS_TOPIC: TOPIC })))
    assert.match(msg, /APNS_OUTBOX/)
    assert.match(msg, /refusing to start/)
    assert.ok(!msg.includes(file), 'the error must not contain the path')
  }
  // Assembling directly without configFromEnv is also blocked (before connecting to the database)
  const clock = new Clock()
  await assert.rejects(
    makeApp(clock, {
      appEnv: 'production',
      emailOutbox: undefined,
      idpTestJwks: undefined,
      apnsOutbox: { file, topic: TOPIC },
    }),
    /APNS_OUTBOX/,
  )
  assert.ok(!existsSync(file), 'no file is created when startup is refused')
  // Production without it: normal
  assert.equal(configFromEnv(prodEnv()).apnsOutbox, undefined)
})

test('BE-68 APNS_OUTBOX: allowed in non-production mode; refuses to start together with a direct APNs connection (APNS_KEY_FILE, APNS_KEY_ID, APNS_TEAM_ID); must be set together with APNS_TOPIC', () => {
  const file = newFile()
  const dev = (extra: NodeJS.ProcessEnv) => ({
    ...testEnv(),
    APP_ENV: 'development',
    RELAY_PUBLIC_URL: 'ws://127.0.0.1:1',
    ...extra,
  })
  const c = configFromEnv(dev({ APNS_OUTBOX: file, APNS_TOPIC: TOPIC }))
  assert.deepEqual(c.apnsOutbox, { file, topic: TOPIC })
  assert.equal(c.apns, undefined)
  const keyFile = path.join(DIR, 'fake.p8')
  writeFileSync(keyFile, 'not-a-key')
  for (const extra of [
    { APNS_KEY_FILE: keyFile },
    { APNS_KEY_ID: 'K' },
    { APNS_TEAM_ID: 'T' },
    { APNS_KEY_FILE: keyFile, APNS_KEY_ID: 'K', APNS_TEAM_ID: 'T' },
  ]) {
    const msg = refuses(() => configFromEnv(dev({ APNS_OUTBOX: file, APNS_TOPIC: TOPIC, ...extra })))
    assert.match(msg, /APNS_OUTBOX/)
    assert.match(msg, /only one at a time/)
    assert.ok(!msg.includes(file) && !msg.includes(keyFile))
  }
  const noTopic = refuses(() => configFromEnv(dev({ APNS_OUTBOX: file })))
  assert.match(noTopic, /APNS_TOPIC/)
  assert.ok(!noTopic.includes(file))
  // An empty value counts as not set
  assert.equal(configFromEnv(dev({ APNS_OUTBOX: '' })).apnsOutbox, undefined)
})

test('BE-68 APNS_OUTBOX: when on it appears in the BE-48 persistent warnings; when off it does not', () => {
  for (const appEnv of ['development', 'test'] as const) {
    const on = insecureOptions({ appEnv, apnsOutbox: { file: '/x', topic: TOPIC } })
    assert.equal(on.length, 2)
    assert.ok(
      on.some((m) => /APNS_OUTBOX/.test(m) && !m.includes('/x')),
      on.join(' | '),
    )
    assert.ok(!insecureOptions({ appEnv }).some((m) => /APNS_OUTBOX/.test(m)))
  }
})

test('BE-68 APNS_OUTBOX: file mode 0600; an existing file is also tightened to 0600 and new content is appended', async () => {
  const file = newFile()
  writeFileSync(file, `${JSON.stringify({ old: true })}\n`)
  chmodSync(file, 0o644)
  const p = new OutboxPusher({ file, topic: TOPIC, now: () => NOW })
  assert.equal(statSync(file).mode & 0o777, 0o600)
  await p.send(alertTarget, alertMsg)
  const lines = readLines(file)
  assert.equal(lines.length, 2)
  assert.deepEqual(lines[0], { old: true })
  const fresh = newFile()
  const q = new OutboxPusher({ file: fresh, topic: TOPIC, now: () => NOW })
  await q.sendLiveActivity({ device_id: 'd', token: 'aa', env: 'sandbox', kind: 'start' }, laPush('start'))
  assert.equal(statSync(fresh).mode & 0o777, 0o600)
  // The file cannot be created at startup (directory missing): fails immediately
  assert.throws(
    () => new OutboxPusher({ file: path.join(DIR, 'no-such-dir', 'x.jsonl'), topic: TOPIC, now: () => NOW }),
  )
  // Writing fails while running (directory removed): counts as failed, does not throw
  const sub = mkdtempSync(path.join(DIR, 'sub-'))
  const gone = new OutboxPusher({ file: path.join(sub, 'x.jsonl'), topic: TOPIC, now: () => NOW })
  rmSync(sub, { recursive: true, force: true })
  assert.equal(await gone.send(alertTarget, alertMsg), 'failed')
})

// ---------- Wired into the service: run through the real API ----------
const clock = new Clock(Date.UTC(2026, 10, 12, 9, 0, 0))
const appFile = path.join(DIR, 'app-outbox.jsonl')
const logs: string[] = []
let app: Awaited<ReturnType<typeof makeApp>> & { liveActivityTick(): Promise<void> }
before(async () => {
  await resetDb()
  app = (await makeApp(clock, {
    apnsOutbox: { file: appFile, topic: TOPIC },
    logSink: (l: string) => logs.push(l),
  })) as typeof app
})
after(async () => {
  await app?.close()
})

test('BE-68 APNS_OUTBOX: wired into the service, the computer push request and Live Activity report are both written to the file and the API answers sent; the logs contain no token or payload', async () => {
  assert.equal(statSync(appFile).mode & 0o777, 0o600, 'the file is created at startup')
  // Regular push: the computer asks for a "result" push
  const a = await emailLogin(app, 'be68-outbox@example.com')
  const phone = await phoneFor(app, a.access)
  const alertTok = 'a1'.repeat(32)
  const put = await deviceRequest(app, phone, 'PUT', '/v1/push-token', {
    platform: 'ios',
    token: alertTok,
    env: 'sandbox',
    lang: 'en',
  })
  assert.equal(put.status, 204)
  const pc = await registerPc(app, a.access)
  const r = await deviceRequest(app, pc, 'POST', '/v1/push/event', { kind: 'result' })
  assert.equal(r.status, 202, r.raw)
  assert.equal(r.body.sent, 1, 'writing to the file counts as delivered')
  let lines = readLines(appFile)
  assert.equal(lines.length, 1)
  assert.equal(lines[0].kind, 'alert')
  assert.equal(lines[0].token, alertTok)
  assert.deepEqual(lines[0].payload, {
    aps: { alert: { title: 'CouchShip', body: 'A task has results' }, sound: 'default', 'content-available': 1 },
    pp: { kind: 'result' },
  })
  assert.equal(lines[0].headers['apns-topic'], TOPIC)

  // Live Activity: the phone hands over its token, the computer reports one item awaiting a decision -> start
  const laTok = 'b2'.repeat(32)
  const pc2 = await claimPc(app, a.access, phone, 'Computer One')
  const tk = await deviceRequest(app, phone, 'PUT', '/v1/live-activity/token', {
    kind: 'start',
    token: laTok,
    env: 'sandbox',
    lang: 'en',
    plain: true,
  })
  assert.equal(tk.status, 204, tk.raw)
  const rep = await deviceRequest(app, pc2, 'POST', '/v1/push/live-activity', {
    seq: 1,
    waiting: 1,
    running: 0,
    top: {
      card: 'c_1',
      task_id: 't_1',
      task: 'relay disconnect test',
      since: 1762938000,
      k: 'cmd',
      t: 'test disconnect',
      cmd: 'node chaos.mjs',
      act: 'allow',
    },
  })
  assert.equal(rep.status, 202, rep.raw)
  assert.equal(rep.body.sent, 1)
  lines = readLines(appFile)
  assert.equal(lines.length, 2)
  const la = lines[1]
  assert.equal(la.kind, 'liveactivity')
  assert.equal(la.event, 'start')
  assert.equal(la.token, laTok)
  assert.equal(la.headers['apns-topic'], `${TOPIC}.push-type.liveactivity`)
  assert.equal(la.headers['apns-push-type'], 'liveactivity')
  assert.equal(la.payload.aps.event, 'start')
  assert.equal(la.payload.aps['content-state'].top.task, 'relay disconnect test')

  const all = logs.join('')
  for (const leak of [alertTok, laTok, 'A task has results', 'relay disconnect test', 'node chaos.mjs', appFile])
    assert.ok(!all.includes(leak), `the logs contain: ${leak}`)
  assert.ok(
    logs.some((l) => /APNS_OUTBOX/.test(l) && JSON.parse(l).level >= 40),
    'the startup warning mentions APNS_OUTBOX',
  )
})
