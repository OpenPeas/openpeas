// Reproduction tests written first when fixing two defects.
//   L9  voice has a daily total of minutes for the whole server (VOICE_GLOBAL_MINUTES_PER_DAY); beyond it 503 voice_unavailable, and the pre-charge is refunded
//   L10 when the disk holding chunks has too little free space (BLOB_MIN_FREE_MB) no new chunks are accepted, 422 limit_reached
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { VOICE_LIMITS_DEFAULT } from '../src/voice/routes.ts'
import { Clock, call, dbQuery, deviceRequest, emailLogin, makeApp, phoneFor, resetDb } from './helpers.ts'

const clock = new Clock()
let app: any
let full: any
const REAL = Buffer.from('ftypM4A  not really aac but bytes', 'utf8').toString('base64')

before(async () => {
  await resetDb()
  app = await makeApp(clock, {
    voice: { provider: 'fake', limits: { perMin: 100, perDay: 100, minutesPerDay: 100, globalMinutesPerDay: 1 } },
  } as any)
  full = await makeApp(clock, { blobMinFreeMb: 1024 * 1024 * 1024 } as any)
})
after(async () => {
  await app?.close()
  await full?.close()
})

test('LT1-L9 1 minute per day for the whole server (set small here): two accounts with 40 seconds each, the second gets 503 voice_unavailable and its pre-charge is refunded; the default is 6000 minutes', async () => {
  assert.equal(VOICE_LIMITS_DEFAULT.globalMinutesPerDay, 6000)
  const a = await emailLogin(app, 'lt1-l9-a@example.com')
  const b = await emailLogin(app, 'lt1-l9-b@example.com')
  const say = (t: string) =>
    call(app, 'POST', '/v1/voice/transcribe', {
      token: t,
      body: { audio: REAL, format: 'm4a', duration_ms: 40_000, lang: 'zh' },
    })
  assert.equal((await say(a.access)).status, 200)
  const total = async () =>
    Number(
      (
        await dbQuery<{ n: string }>(
          "SELECT coalesce(sum(count),0) AS n FROM rate_counters WHERE key LIKE 'voice-ms:%'",
        )
      )[0].n,
    )
  const before2 = await total()
  const r = await say(b.access)
  assert.equal(r.status, 503, r.raw)
  assert.equal(r.body.error.code, 'voice_unavailable')
  assert.equal((await total()) - before2, 0, 'the part blocked by the server-wide total: the pre-charge on the account side is refunded')
})

test('LT1-L10 less free space on disk than BLOB_MIN_FREE_MB: uploading a chunk gives 422 limit_reached and nothing is written to disk', async () => {
  const s = await emailLogin(full, 'lt1-l10@example.com')
  const phone = await phoneFor(full, s.access)
  const r = await deviceRequest(full, phone, 'PUT', `/v1/blobs/b_${'1'.repeat(24)}/0`, {
    data: Buffer.from('ciphertext').toString('base64'),
  })
  assert.equal(r.status, 422, r.raw)
  assert.equal(r.body.error.code, 'limit_reached')
  assert.equal((await dbQuery('SELECT 1 FROM blobs WHERE id = $1', [`b_${'1'.repeat(24)}`]).catch(() => [])).length, 0)
})
