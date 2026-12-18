import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
// Voice input:
// whether voice exists is shown by server-config; only signed-in accounts can transcribe; count and duration are limited per account; a provider error returns 503 and the duration is refunded;
// the server stores no audio and logs hold no transcribed text; production may not use the fake recognizer.
import { after, before, test } from 'node:test'
import { configFromEnv, voiceFromEnv } from '../src/config.ts'
import { assertStartupSafe } from '../src/security/startup-guard.ts'
import { Clock, call, dbQuery, deviceRequest, emailLogin, makeApp, registerPc, resetDb } from './helpers.ts'

const clock = new Clock()
let app: any
let noVoice: any
const logLines: string[] = []
const blobDir = path.join(tmpdir(), `pp-voice-blobs-${process.pid}`)

const audioOf = (s: string) => Buffer.from(s, 'utf8').toString('base64')
// a "real recording": the fake returns fixed text
const REAL = Buffer.from('ftypM4A \u0000\u0000 not really aac but bytes', 'utf8').toString('base64')
const say = (token: string, body: Record<string, unknown>) => call(app, 'POST', '/v1/voice/transcribe', { token, body })
const ok = (audio = REAL, duration_ms = 8000) => ({ audio, format: 'm4a', duration_ms, lang: 'zh' })

before(async () => {
  await resetDb()
  app = await makeApp(clock, {
    voice: { provider: 'fake', limits: { perMin: 10, perDay: 300, minutesPerDay: 3 } },
    blobDir,
    logSink: (l: string) => logLines.push(l),
  })
  noVoice = await makeApp(clock, {})
})
after(async () => {
  await app?.close()
  await noVoice?.close()
})

test('VS1 server-config: with voice configured it gives the provider and 120 seconds, without it null; api_version is at least 5 (only ever increases)', async () => {
  const a = await call(app, 'GET', '/v1/server-config')
  assert.equal(a.status, 200)
  assert.ok(a.body.api_version >= 5)
  assert.deepEqual(a.body.voice, { provider: 'Fake STT', max_sec: 120 })
  const b = await call(noVoice, 'GET', '/v1/server-config')
  assert.equal(b.body.voice, null)
})

test('VS2 a server without voice: even signed in it returns 404 voice_off', async () => {
  const u = await emailLogin(noVoice, 'vs2@example.com')
  const r = await call(noVoice, 'POST', '/v1/voice/transcribe', { token: u.access, body: ok() })
  assert.equal(r.status, 404)
  assert.equal(r.body.error.code, 'voice_off')
})

test('VS3 not signed in gives 401; a computer’s device signature gives 403 (only phones may send)', async () => {
  const r = await call(app, 'POST', '/v1/voice/transcribe', { body: ok() })
  assert.equal(r.status, 401)
  const u = await emailLogin(app, 'vs3@example.com')
  const pc = await registerPc(app, u.access)
  const p = await deviceRequest(app, pc, 'POST', '/v1/voice/transcribe', ok())
  assert.equal(p.status, 403)
})

test('VS4 a finished transcription returns the text; nothing heard returns an empty string; a simulated failure returns 503 voice_unavailable', async () => {
  const u = await emailLogin(app, 'vs4@example.com')
  const a = await say(u.access, ok())
  assert.equal(a.status, 200)
  assert.equal(a.body.text, 'Change the max attempts of relay retry to 3')
  assert.deepEqual(Object.keys(a.body), ['text'])
  const e = await say(u.access, ok(audioOf('FAKE:EMPTY')))
  assert.equal(e.status, 200)
  assert.equal(e.body.text, '')
  const f = await say(u.access, ok(audioOf('FAKE:FAIL')))
  assert.equal(f.status, 503)
  assert.equal(f.body.error.code, 'voice_unavailable')
})

test('VS5 request fields: a duration under 1 second or over 120.5 seconds, a format other than m4a, non-standard base64 and extra fields are all 400', async () => {
  const u = await emailLogin(app, 'vs5@example.com')
  for (const body of [
    ok(REAL, 999),
    ok(REAL, 120_501),
    { ...ok(), format: 'wav' },
    { ...ok(), audio: 'YWJj' + '=' },
    { ...ok(), audio: 'not base64!!' },
    { ...ok(), text: 'sneaking in text' },
    { audio: REAL, format: 'm4a' },
  ]) {
    const r = await say(u.access, body)
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 80))
  }
  // up to 120 seconds and 1 MB is accepted; audio over 1 MB is 400
  const big = Buffer.alloc(740_000, 7).toString('base64')
  assert.equal((await say(u.access, ok(big, 120_000))).status, 200)
  const tooBig = Buffer.alloc(760_000, 7).toString('base64')
  assert.equal((await say(u.access, ok(tooBig, 120_000))).status, 400)
})

test('VS6 10 per minute per account, the 11th gets 429 with Retry-After; it works again after a minute; other accounts are unaffected', async () => {
  const u = await emailLogin(app, 'vs6@example.com')
  const v = await emailLogin(app, 'vs6-other@example.com')
  for (let i = 0; i < 10; i++) assert.equal((await say(u.access, ok(REAL, 1000))).status, 200, `call ${i + 1}`)
  const r = await say(u.access, ok(REAL, 1000))
  assert.equal(r.status, 429)
  assert.equal(r.body.error.code, 'rate_limited')
  assert.ok(Number(r.headers['retry-after']) >= 1 && Number(r.headers['retry-after']) <= 60)
  assert.equal((await say(v.access, ok(REAL, 1000))).status, 200)
  clock.advance(61_000)
  assert.equal((await say(u.access, ok(REAL, 1000))).status, 200)
})

test('VS7 daily total duration (configured as 3 minutes here): exceeding it gives 429; duration of provider errors is refunded, not charged; it resets after 24 hours', async () => {
  const u = await emailLogin(app, 'vs7@example.com')
  assert.equal((await say(u.access, ok(REAL, 60_000))).status, 200)
  assert.equal((await say(u.access, ok(REAL, 60_000))).status, 200)
  // the 60 seconds of the failed call are refunded
  assert.equal((await say(u.access, ok(audioOf('FAKE:FAIL'), 60_000))).status, 503)
  assert.equal((await say(u.access, ok(REAL, 60_000))).status, 200)
  const r = await say(u.access, ok(REAL, 1000))
  assert.equal(r.status, 429)
  assert.ok(Number(r.headers['retry-after']) > 3600)
  clock.advance(24 * 3600_000 + 1000)
  const again = await emailLogin(app, 'vs7@example.com') // the session expires after 1 hour, sign in again
  assert.equal((await say(again.access, ok(REAL, 60_000))).status, 200)
})

test('VS8 the server stores no audio, and logs and database hold no transcribed text', async () => {
  const u = await emailLogin(app, 'vs8@example.com')
  const secret = 'a secret sentence for the phone only zebra-7731'
  const audio = audioOf(`FAKE:TEXT:${secret}`)
  logLines.length = 0
  const r = await say(u.access, ok(audio, 5000))
  assert.equal(r.status, 200)
  assert.equal(r.body.text, secret)
  const logs = logLines.join('\n')
  assert.ok(logs.includes('voice transcription'), 'there should be one voice log line, otherwise this test is meaningless')
  assert.ok(!logs.includes('zebra-7731') && !logs.includes(audio.slice(0, 40)), 'logs must not contain text or audio')
  assert.ok(!logs.includes(u.accountId), 'the voice log must not record the account')
  const tables = await dbQuery<{ tablename: string }>("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")
  for (const { tablename } of tables) {
    const dump = JSON.stringify(await dbQuery(`SELECT * FROM "${tablename}"`))
    assert.ok(!dump.includes('zebra-7731') && !dump.includes(audio.slice(0, 40)), `${tablename} must not contain text or audio`)
  }
  // nothing is written to disk: the chunk directory is empty (voice does not use chunks)
  assert.ok(!existsSync(blobDir) || readdirSync(blobDir).length === 0)
})

test('VS9 production may not use the fake recognizer; a wrong VOICE_PROVIDER or soniox without a key fails at startup', () => {
  assert.throws(() => assertStartupSafe({ appEnv: 'production', voiceProvider: 'fake' }), /VOICE_PROVIDER=fake/)
  assert.throws(() => assertStartupSafe({ appEnv: 'production', voice: { provider: 'fake' } }), /VOICE_PROVIDER=fake/)
  assert.throws(() => voiceFromEnv({ VOICE_PROVIDER: 'soniox' }), /SONIOX_API_KEY/)
  assert.throws(() => voiceFromEnv({ VOICE_PROVIDER: 'whisper' }), /must be one of/)
  assert.throws(
    () => voiceFromEnv({ VOICE_PROVIDER: 'openai', VOICE_API_URL: 'http://example.com/v1', VOICE_MODEL: 'm' }),
    /https/,
  )
  assert.throws(() => voiceFromEnv({ VOICE_PROVIDER: 'fake', VOICE_PER_MIN: '0' }), /VOICE_PER_MIN/)
  assert.equal(voiceFromEnv({}), undefined)
  assert.equal(voiceFromEnv({ VOICE_PROVIDER: 'none' }), undefined)
  const s = voiceFromEnv({
    VOICE_PROVIDER: 'soniox',
    SONIOX_API_KEY: 'k',
    SONIOX_API_URL: 'https://api.eu.soniox.com',
    VOICE_MINUTES_PER_DAY: '30',
  })
  assert.equal(s?.provider, 'soniox')
  assert.equal(s?.apiUrl, 'https://api.eu.soniox.com')
  assert.equal(s?.limits?.minutesPerDay, 30)
  // configFromEnv also hands VOICE_PROVIDER=fake to the startup check
  assert.throws(() => configFromEnv({ VOICE_PROVIDER: 'fake' }), /VOICE_PROVIDER=fake/)
})
