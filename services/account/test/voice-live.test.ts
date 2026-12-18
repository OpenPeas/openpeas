// Full chain against the real Soniox (phone -> account service -> Soniox -> phone); skipped by default. To run:
//   SONIOX_API_KEY=… VOICE_LIVE_AUDIO_DIR=<directory holding v10.m4a, v60.m4a, v120.m4a> sh scripts/selfcheck.sh
// Measures, per clip, the time from request to text (about release-to-text on the phone, excluding phone network). The key never goes into the repo.

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { Clock, call, dbQuery, emailLogin, makeApp, resetDb } from './helpers.ts'

const key = process.env.SONIOX_API_KEY
const dir = process.env.VOICE_LIVE_AUDIO_DIR
const skip = !key || !dir ? 'SONIOX_API_KEY and VOICE_LIVE_AUDIO_DIR not set, skipping real Soniox' : false
let app: any
const logs: string[] = []

before(async () => {
  if (skip) return
  await resetDb()
  app = await makeApp(new Clock(), { voice: { provider: 'soniox', apiKey: key }, logSink: (l: string) => logs.push(l) })
})
after(async () => {
  await app?.close()
})

test('VL1 real Soniox: 10, 60 and 120 second recordings are transcribed through the account service, timing recorded; no text in logs or database', { skip }, async () => {
  const u = await emailLogin(app, 'vl1@example.com')
  for (const sec of [10, 60, 120]) {
    const f = path.join(dir!, `v${sec}.m4a`)
    if (!existsSync(f)) continue
    const audio = readFileSync(f).toString('base64')
    const t0 = Date.now()
    const r = await call(app, 'POST', '/v1/voice/transcribe', {
      token: u.access,
      body: { audio, format: 'm4a', duration_ms: sec * 1000, lang: 'zh' },
    })
    const took = Date.now() - t0
    assert.equal(r.status, 200, r.raw)
    assert.ok(r.body.text.length > 0)
    console.log(
      `VOICE-LIVE ${sec}s ${audio.length}B64 took_ms=${took} text=${JSON.stringify(r.body.text.slice(0, 60))}`,
    )
    const words = r.body.text.slice(0, 12)
    assert.ok(!logs.join('\n').includes(words), 'logs must not contain the transcribed text')
    for (const { tablename } of await dbQuery<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
    ))
      assert.ok(
        !JSON.stringify(await dbQuery(`SELECT * FROM "${tablename}"`)).includes(words),
        `${tablename} must not contain the text`,
      )
  }
})
