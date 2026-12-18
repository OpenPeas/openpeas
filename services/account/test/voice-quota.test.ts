// Voice quota.
//   Per account 10 per minute, 300 per day, 120 minutes per day in total (defaults); the duration reported by the phone is charged first, a longer one measured by the provider is charged on top, a failure is refunded;
//   when more than 20 segments are being transcribed on the whole server, 503 voice_unavailable, and the pre-charge of that segment is refunded.
// Charging on top and concurrency need control of the provider response, so this builds its own app and plugs in a test provider (a stand-in for the external service, the account service itself is not replaced).
// The config is the same as makeApp in helpers.ts (that function does not take voiceProvider, and existing files are not changed).
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { buildApp } from '../src/app.ts'
import type { AppConfig } from '../src/config.ts'
import type { TranscribeInput, TranscribeResult, VoiceProvider } from '../src/voice/provider.ts'
import { VOICE_CONCURRENCY, VOICE_LIMITS_DEFAULT } from '../src/voice/routes.ts'
import { Clock, call, dbQuery, emailLogin, resetDb, testEnv } from './helpers.ts'

const clock = new Clock()
const REAL = Buffer.from('ftypM4A  not really aac but bytes', 'utf8').toString('base64')

class ScriptedProvider implements VoiceProvider {
  displayName = 'Scripted STT'
  audioMs: number | undefined
  gate: Promise<void> | null = null
  started = 0
  async transcribe(input: TranscribeInput): Promise<TranscribeResult> {
    this.started++
    if (this.gate) await this.gate
    return { text: 'ok', audioMs: this.audioMs ?? input.durationMs }
  }
}
const provider = new ScriptedProvider()

async function build(perDay: number) {
  const env = testEnv()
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
    blobDir: path.join(os.tmpdir(), `pp-lt1-voice2-${process.pid}`),
    voice: { provider: 'fake', limits: { perMin: 1000, perDay, minutesPerDay: 3 } },
  } as unknown as AppConfig
  return buildApp({ config, now: clock.now, voiceProvider: provider })
}
let app: Awaited<ReturnType<typeof build>>

before(async () => {
  await resetDb()
  app = await build(30)
})
after(async () => {
  await app?.close()
})

const say = (token: string, duration_ms = 8000) =>
  call(app, 'POST', '/v1/voice/transcribe', { token, body: { audio: REAL, format: 'm4a', duration_ms, lang: 'zh' } })
// Voice counter keys no longer carry the account id (the key is a keyed hash): look at the difference before and after in the sum of all voice-ms: keys
const totalMs = async () =>
  Number(
    (
      await dbQuery<{ n: string }>("SELECT coalesce(sum(count), 0) AS n FROM rate_counters WHERE key LIKE 'voice-ms:%'")
    )[0].n,
  )

test('LT1-V2 default quotas: 10 per minute, 300 per day, 120 minutes per day; at most 20 segments being transcribed at once', () => {
  assert.deepEqual(VOICE_LIMITS_DEFAULT, { perMin: 10, perDay: 300, minutesPerDay: 120, globalMinutesPerDay: 6000 })
  assert.equal(VOICE_CONCURRENCY, 20)
})

test('LT1-V3 daily count reaches the limit (set to 30 here): the 30th is still accepted, the 31st gets 429 with Retry-After; usable again after 24 hours', async () => {
  provider.audioMs = 1000
  const u = await emailLogin(app, 'lt1-v3@example.com')
  for (let i = 0; i < 30; i++) assert.equal((await say(u.access, 1000)).status, 200, `attempt ${i + 1}`)
  const over = await say(u.access, 1000)
  assert.equal(over.status, 429)
  assert.equal(over.body.error.code, 'rate_limited')
  assert.ok(Number(over.headers['retry-after']) > 0)
  clock.advance(24 * 3600_000 + 1000)
  const again = await emailLogin(app, 'lt1-v3@example.com') // the session token expires after 1 hour, so log in again
  assert.equal((await say(again.access, 1000)).status, 200)
  provider.audioMs = undefined
})

test('LT1-V4 charge first, charge on top if longer: the phone reports 5 seconds, the provider measures 20 seconds, the day usage records 20 seconds; if the top-up exceeds the daily minutes it is 429', async () => {
  const u = await emailLogin(app, 'lt1-v4@example.com')
  provider.audioMs = 20_000
  const t0 = await totalMs()
  assert.equal((await say(u.access, 5000)).status, 200)
  assert.equal((await totalMs()) - t0, 20_000, 'charged on top as the provider measured')
  provider.audioMs = undefined
  // 3 minutes per day: 20 seconds used, reporting 160 more makes exactly 180 seconds and is accepted; one more second would exceed
  assert.equal((await say(u.access, 160_000)).status, 400, 'a single segment is at most 120.5 seconds, beyond that 400 (VS5)')
  assert.equal((await say(u.access, 120_000)).status, 200)
  assert.equal((await say(u.access, 40_000)).status, 200)
  assert.equal((await totalMs()) - t0, 180_000)
  assert.equal((await say(u.access, 1000)).status, 429, 'usage that was topped up counts')
})

test('LT1-V5 when 20 segments are being transcribed on the whole server the 21st gets 503 voice_unavailable and its pre-charge is refunded', async () => {
  const users = await Promise.all(Array.from({ length: 21 }, (_, i) => emailLogin(app, `lt1-v5-${i}@example.com`)))
  let release!: () => void
  provider.gate = new Promise<void>((ok) => {
    release = ok
  })
  provider.started = 0
  const first20 = users.slice(0, 20).map((u) => say(u.access, 2000))
  for (let i = 0; i < 100 && provider.started < 20; i++) await new Promise((r) => setTimeout(r, 20))
  assert.equal(provider.started, 20, 'all 20 segments are being transcribed')
  const before = await totalMs()
  const last = await say(users[20].access, 2000)
  assert.equal(last.status, 503, last.raw)
  assert.equal(last.body.error.code, 'voice_unavailable')
  assert.equal((await totalMs()) - before, 0, 'the pre-charge of the 503 segment is refunded')
  release()
  provider.gate = null
  for (const r of await Promise.all(first20)) assert.equal(r.status, 200)
})
