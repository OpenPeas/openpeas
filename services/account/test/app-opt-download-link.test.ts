// Someone who installed the phone app first and has no Mac client taps "send the download link to my e-mail".
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { Clock, deviceRequest, emailLogin, makeApp, phoneFor, registerPc, resetDb, testEnv } from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>
before(async () => {
  await resetDb()
  app = await makeApp(clock)
})
after(async () => {
  await app?.close()
})

const mailsTo = (to: string) =>
  readFileSync(testEnv().EMAIL_OUTBOX!, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((m) => m.to === to && m.kind === 'download_link')

test('download link: sent to the account e-mail, contains openpeas.com/download; a PC cannot request it; at most 3 a day', async () => {
  const a = await emailLogin(app, 'dl1@example.com')
  const phone = await phoneFor(app, a.access)
  const r = await deviceRequest(app, phone, 'POST', '/v1/account/download-link', {})
  assert.equal(r.status, 202, r.raw)
  const m = mailsTo('dl1@example.com')
  assert.equal(m.length, 1)
  assert.match(m[0].text, /https:\/\/openpeas\.com\/download/)
  const pc = await registerPc(app, a.access)
  assert.equal((await deviceRequest(app, pc, 'POST', '/v1/account/download-link', {})).status, 403)
  await deviceRequest(app, phone, 'POST', '/v1/account/download-link', {})
  await deviceRequest(app, phone, 'POST', '/v1/account/download-link', {})
  assert.equal((await deviceRequest(app, phone, 'POST', '/v1/account/download-link', {})).status, 429, '4th mail')
})
