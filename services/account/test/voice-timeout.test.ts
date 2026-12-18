// The privacy policy line "recordings sit in server memory only while being transcribed, one minute at most" rests on the 60-second transcription timeout (src/voice/routes.ts VOICE_PROVIDER_TIMEOUT_MS).
// The provider never replies: at 60 seconds the account service gives up and answers 503 voice_unavailable, and the pre-charged duration is refunded. This one really waits 60 seconds (with its own 90-second test timeout).
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { buildApp } from '../src/app.ts'
import type { AppConfig } from '../src/config.ts'
import {
  ProviderError,
  type TranscribeInput,
  type TranscribeResult,
  type VoiceProvider,
} from '../src/voice/provider.ts'
import { VOICE_PROVIDER_TIMEOUT_MS } from '../src/voice/routes.ts'
import { Clock, call, dbQuery, emailLogin, resetDb, testEnv } from './helpers.ts'

const clock = new Clock()
const REAL = Buffer.from('ftypM4A  not really aac but bytes', 'utf8').toString('base64')

// Stand-in for the provider: never replies, until the signal from the account service fires
class HangingProvider implements VoiceProvider {
  displayName = 'Hanging STT'
  abortedAfterMs: number | null = null
  async transcribe(input: TranscribeInput): Promise<TranscribeResult> {
    const t0 = Date.now()
    await new Promise<void>((_, reject) => {
      input.signal.addEventListener('abort', () => {
        this.abortedAfterMs = Date.now() - t0
        reject(new ProviderError('hang: aborted'))
      })
    })
    return { text: 'never' }
  }
}
const provider = new HangingProvider()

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
    blobDir: path.join(os.tmpdir(), `pp-lt1-voice3-${process.pid}`),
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

const totalMs = async () =>
  Number(
    (
      await dbQuery<{ n: string }>("SELECT coalesce(sum(count), 0) AS n FROM rate_counters WHERE key LIKE 'voice-ms:%'")
    )[0].n,
  )

test('LT1-V6 provider never replies: gives up at 60 seconds, answers 503 voice_unavailable, the pre-charged duration is refunded', {
  timeout: 90_000,
}, async () => {
  assert.equal(VOICE_PROVIDER_TIMEOUT_MS, 60_000)
  const u = await emailLogin(app, 'lt1-v6@example.com')
  const before = await totalMs()
  const t0 = Date.now()
  const r = await call(app, 'POST', '/v1/voice/transcribe', {
    token: u.access,
    body: { audio: REAL, format: 'm4a', duration_ms: 3000, lang: 'zh' },
  })
  const took = Date.now() - t0
  assert.equal(r.status, 503, r.raw)
  assert.equal(r.body.error.code, 'voice_unavailable')
  assert.ok(provider.abortedAfterMs !== null, 'the provider side must receive the abort')
  assert.ok(took >= 59_500 && took < 65_000, `should give up at about 60 seconds, actual ${took} ms`)
  assert.equal((await totalMs()) - before, 0, 'the timed-out segment pre-charge is refunded')
})
