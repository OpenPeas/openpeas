// Supplementary tests.
//   The four kinds of voice counter keys are deleted by the timed cleanup after the window passes; the voice log records only length, size, elapsed time and result;
//   every hour, recordings the provider failed to delete are deleted again; after suspend and restore the phone logging in again sends no login notice;
//   ordinary pushes carry content-available; a daily push limit per account.
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { after, before, mock, test } from 'node:test'
import { buildApp } from '../src/app.ts'
import type { AppConfig } from '../src/config.ts'
import { ApnsPusher, type Pusher, type PushMessage, type PushResult, type PushTarget } from '../src/push/push.ts'
import type { TranscribeInput, TranscribeResult, VoiceProvider } from '../src/voice/provider.ts'
import { addAdmin, adminCall, adminLogin, makeAdminApp, resetAdmin } from './admin-helpers.ts'
import {
  Clock,
  call,
  dbQuery,
  deviceRequest,
  emailLogin,
  makeApp,
  makeDeviceKeys,
  phoneFor,
  registerPc,
  resetDb,
  testEnv,
} from './helpers.ts'

const clock = new Clock()
const REAL = Buffer.from('ftypM4A  not really aac but bytes', 'utf8').toString('base64')
const DAY = 24 * 3600_000

before(async () => {
  await resetDb()
  await resetAdmin()
})

// ---------- Voice counter keys ----------
test('LT1-P2-516 voice counter keys voice-min:, voice-day:, voice-ms:, voice-global-ms: deleted by the timed cleanup an hour after the window passes, those not yet due are kept', async () => {
  const app = await makeApp(clock)
  try {
    const now = clock.now()
    const keys: [string, number][] = [
      ['voice-min:lt1old', now - 60_000 - 3600_000 - 1000],
      ['voice-min:lt1new', now - 60_000 - 3600_000 + 60_000],
      ['voice-day:lt1old', now - DAY - 3600_000 - 1000],
      ['voice-day:lt1new', now - DAY - 3600_000 + 60_000],
      ['voice-ms:lt1old', now - DAY - 3600_000 - 1000],
      ['voice-ms:lt1new', now - DAY - 3600_000 + 60_000],
    ]
    await dbQuery("DELETE FROM rate_counters WHERE key = 'voice-global-ms'")
    for (const [k, t] of keys)
      await dbQuery('INSERT INTO rate_counters (key, window_start_ms, count) VALUES ($1, $2, 1)', [k, t])
    await dbQuery("INSERT INTO rate_counters (key, window_start_ms, count) VALUES ('voice-global-ms', $1, 5)", [
      now - DAY - 3600_000 - 1000,
    ])
    await (app as unknown as { sweepExpired: () => Promise<unknown> }).sweepExpired()
    const left = (
      await dbQuery<{ key: string }>("SELECT key FROM rate_counters WHERE key LIKE 'voice-%' ORDER BY key")
    ).map((r) => r.key)
    assert.deepEqual(left, ['voice-day:lt1new', 'voice-min:lt1new', 'voice-ms:lt1new'])
  } finally {
    await app.close()
  }
})

// ---------- Voice log ----------
test('LT1-P2-535 the log of speech-to-text records only duration, size, elapsed time and result: no account id, email or transcribed text', async () => {
  const logs: string[] = []
  const app = await makeApp(clock, {
    voice: { provider: 'fake' },
    logSink: (l: string) => logs.push(l),
  } as Partial<AppConfig>)
  try {
    const u = await emailLogin(app, 'lt1-p2-535@example.com')
    logs.length = 0
    const r = await call(app, 'POST', '/v1/voice/transcribe', {
      token: u.access,
      body: { audio: REAL, format: 'm4a', duration_ms: 4000, lang: 'zh' },
    })
    assert.equal(r.status, 200, r.raw)
    const line = logs.find((l) => l.includes('voice transcription'))
    assert.ok(line, 'there must be a voice log line')
    const voice = JSON.parse(line).voice
    assert.deepEqual(Object.keys(voice).sort(), ['bytes', 'ms', 'result', 'took_ms'])
    const all = logs.join('\n')
    for (const bad of [u.accountId, 'lt1-p2-535@example.com', r.body.text])
      assert.ok(!all.includes(bad), `the log must not contain ${bad}`)
  } finally {
    await app.close()
  }
})

// ---------- Redo deleting recordings ----------
class SweepingProvider implements VoiceProvider {
  displayName = 'Sweeping STT'
  cutoffs: number[] = []
  async transcribe(_: TranscribeInput): Promise<TranscribeResult> {
    return { text: 'x' }
  }
  async sweepLeftovers(cutoffMs: number): Promise<number> {
    this.cutoffs.push(cutoffMs)
    return 0
  }
}

test('LT1-P2-536 every hour, delete again the recordings and transcripts the provider failed to delete: call sweepLeftovers, delete those created more than 10 minutes ago', async () => {
  const env = testEnv()
  const provider = new SweepingProvider()
  const config = {
    appEnv: 'test',
    databaseUrl: env.DATABASE_URL!,
    brokerUrl: env.BROKER_URL!,
    brokerAdminUser: env.BROKER_ADMIN_USER!,
    brokerAdminPassword: env.BROKER_ADMIN_PASSWORD!,
    brokerServiceUser: 'account-service',
    brokerServicePassword: env.BROKER_SERVICE_PASSWORD!,
    emailOutbox: env.EMAIL_OUTBOX!,
    idpTestJwks: env.IDP_TEST_JWKS!,
    dataKey: env.DATA_KEY!,
    corsOrigins: ['https://phone.couchship.test'],
    trustedProxies: ['127.0.0.1'],
    phoneWebOrigin: 'https://phone.couchship.test',
    serverName: 'Test server',
    relayPublicUrl: 'wss://relay.couchship.test/mqtt',
    loginMethods: ['email'],
    blobDir: path.join(os.tmpdir(), `pp-lt1-p2-536-${process.pid}`),
    voice: { provider: 'fake' },
    sweepIntervalMs: 3600_000,
  } as unknown as AppConfig
  // Only setInterval is faked: the hourly timer of the account service runs the real code, the test moves the time
  mock.timers.enable({ apis: ['setInterval'] })
  const app = await buildApp({ config, now: clock.now, voiceProvider: provider })
  try {
    assert.equal(provider.cutoffs.length, 0, 'no redo deletion at startup')
    mock.timers.tick(3600_000 - 1)
    await new Promise((r) => setImmediate(r))
    assert.equal(provider.cutoffs.length, 0, 'no redo deletion before an hour')
    mock.timers.tick(1)
    await new Promise((r) => setImmediate(r))
    assert.equal(provider.cutoffs.length, 1, 'redo deletion once after a full hour')
    assert.equal(provider.cutoffs[0], clock.now() - 10 * 60_000, 'delete only those created more than 10 minutes ago (those being transcribed are untouched)')
    mock.timers.tick(3600_000)
    await new Promise((r) => setImmediate(r))
    assert.equal(provider.cutoffs.length, 2, 'once per hour')
  } finally {
    await app.close()
    mock.timers.reset()
  }
})

// ---------- Suspend then restore ----------
test('LT1-P2-ADM40 admin suspends then restores: the original phone logs in again, registers with the original device id and gets 200 new:false, other devices in the account get no new login notice', async () => {
  const app = await makeAdminApp(clock)
  try {
    await addAdmin('lt1p2')
    const cookie = await adminLogin(app, 'lt1p2')
    const email = 'lt1-p2-adm40@example.com'
    const s1 = await emailLogin(app, email)
    const pc = await registerPc(app, s1.access, 'lt1 adm40 computer')
    const phone = await phoneFor(app, s1.access)
    const notices = async () =>
      Number(
        (
          await dbQuery<{ n: string }>('SELECT count(*) AS n FROM login_notices WHERE account_id = $1', [s1.accountId])
        )[0].n,
      )
    const n0 = await notices()
    assert.equal(
      (await adminCall(app, 'POST', `/admin/api/accounts/${s1.accountId}/disable`, { cookie, body: {} })).status,
      204,
    )
    assert.equal((await adminCall(app, 'POST', `/admin/api/accounts/${s1.accountId}/enable`, { cookie })).status, 204)
    const s2 = await emailLogin(app, email)
    const r = await call(app, 'POST', '/v1/phones', {
      token: s2.access,
      body: {
        device_id: phone.id,
        sign_public_key: phone.keys.signPub,
        agree_public_key: phone.keys.agreePub,
        label: 'Test phone',
        platform: 'ios',
      },
    })
    assert.equal(r.status, 200, r.raw)
    assert.equal(r.body.new, false)
    assert.equal(await notices(), n0, 'after restore the original phone logging in again sends no login notice')
    assert.equal((await deviceRequest(app, pc, 'GET', '/v1/access-requests')).status, 200, 'the computer works as usual')
    void makeDeviceKeys
  } finally {
    await app.close()
  }
})

// ---------- content-available ----------
test('LT1-P2-180 the APNs request body of the five kinds of ordinary push all carry aps.content-available = 1 (iOS wakes the App to fetch content); a Live Activity push does not', () => {
  const target: PushTarget = { device_id: 'd', platform: 'ios', token: 'x', env: 'sandbox', lang: 'zh-CN' }
  for (const kind of ['need_you', 'result', 'reminder', 'login_notice', 'quota_low'] as const) {
    const body = JSON.parse(
      ApnsPusher.payload(target, { kind, args: kind === 'need_you' ? { n: 1 } : {}, data: {} } as PushMessage),
    )
    assert.equal(body.aps['content-available'], 1, kind)
  }
  const la = JSON.parse(ApnsPusher.liveActivityPayload({ event: 'update', timestamp: 1, contentState: {} } as never))
  assert.equal(la.aps['content-available'], undefined, 'a Live Activity push does not carry it')
})

// ---------- Daily push limit ----------
class CountingPusher implements Pusher {
  sent: string[] = []
  async send(_: PushTarget, msg: PushMessage): Promise<PushResult> {
    this.sent.push(msg.kind)
    return 'sent'
  }
}

test('LT1-P2-181 daily push limit per account (set to 3 here): the 4th push event is not sent; it recovers after a day; other accounts are unaffected', async () => {
  const pusher = new CountingPusher()
  const app = await makeApp(clock, { pushPerAccountDay: 3 } as Partial<AppConfig>, { pusher })
  try {
    const setup = async (email: string, tok: string) => {
      const a = await emailLogin(app, email)
      const phone = await phoneFor(app, a.access)
      assert.equal(
        (
          await deviceRequest(app, phone, 'PUT', '/v1/push-token', {
            platform: 'ios',
            token: tok,
            env: 'sandbox',
            lang: 'zh-CN',
          })
        ).status,
        204,
      )
      return registerPc(app, a.access)
    }
    const pc = await setup('lt1-p2-181@example.com', 'ab'.repeat(32))
    const other = await setup('lt1-p2-181b@example.com', 'cd'.repeat(32))
    const ev = (p: typeof pc) => deviceRequest(app, p, 'POST', '/v1/push/event', { kind: 'result' })
    pusher.sent = []
    for (let i = 0; i < 4; i++) {
      assert.equal((await ev(pc)).status, 202)
      clock.advance(31_000) // "has result": one push per account per 30 seconds at most, so space them out
    }
    assert.equal(pusher.sent.length, 3, `this account gets only 3 pushes today, actual ${pusher.sent.length}`)
    assert.equal((await ev(other)).status, 202)
    assert.equal(pusher.sent.length, 4, 'other accounts are pushed as usual')
    clock.advance(DAY)
    assert.equal((await ev(pc)).status, 202)
    assert.equal(pusher.sent.length, 5, 'recovers after a day')
  } finally {
    await app.close()
  }
})

after(async () => {})
