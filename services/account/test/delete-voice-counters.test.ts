// The rate-limit counters left after deletion must not contain the account id.
// be-13-account-delete-cleanup.test.ts wrote "no account id in the rate-limit keys";
// the privacy policy "Attempt counters" says "IP or email hash". The account made by be-13 never used voice, so the voice counter keys are not tested
// (src/voice/routes.ts counts per account: voice-min:, voice-day:, voice-ms:<account id>). Here the account uses voice once and then is deleted.
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { Clock, call, dbQuery, emailLogin, makeApp, resetDb } from './helpers.ts'

const clock = new Clock()
let app: any
const REAL = Buffer.from('ftypM4A \u0000\u0000 not really aac but bytes', 'utf8').toString('base64')

before(async () => {
  await resetDb()
  app = await makeApp(clock, {
    voice: { provider: 'fake', limits: { perMin: 10, perDay: 300, minutesPerDay: 3 } },
    blobDir: join(tmpdir(), `pp-lt1-voice-${process.pid}`),
  } as any)
})
after(async () => {
  await app?.close()
})

test('LT1-V1 after deleting an account that used voice: rate_counters has no key containing this account id', async () => {
  const u = await emailLogin(app, 'lt1-voice-del@example.com')
  const r = await call(app, 'POST', '/v1/voice/transcribe', {
    token: u.access,
    body: { audio: REAL, format: 'm4a', duration_ms: 8000, lang: 'zh' },
  })
  assert.equal(r.status, 200, r.raw)
  const del = await call(app, 'POST', '/v1/account/delete', { token: u.access, body: { confirm: 'DELETE' } })
  assert.equal(del.status, 204, del.raw)
  const keys = (await dbQuery<{ key: string }>('SELECT key FROM rate_counters')).map((x) => x.key)
  const withAccount = keys.filter((k) => k.includes(u.accountId))
  assert.deepEqual(withAccount, [], `after deletion counters with the account id remain: ${withAccount.join(', ')}`)
})
