// After 7 days a login notice row is really deleted from the database when the next new phone signs in.
// src/access/service.ts recordLoginNotices: before writing a new notice it deletes this account's notices older than 7 days (NOTICE_KEEP_MS). access.test.ts S8 only tested that the API no longer returns them.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { Clock, dbQuery, emailLogin, makeApp, registerPc, registerPhone, resetDb } from './helpers.ts'

const MIN = 60_000
const DAY = 24 * 60 * MIN
const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  await resetDb()
  app = await makeApp(clock)
})
after(async () => {
  await app?.close()
})

const noticesFor = (accountId: string, phoneId: string) =>
  dbQuery('SELECT id FROM login_notices WHERE account_id = $1 AND phone_device_id = $2', [accountId, phoneId])

test('LT1-NR1 login notices: when the next new phone signs in 1 minute short of 7 days, the old rows are still there; when another comes after the full 7 days, the old rows are deleted from the database', async () => {
  const email = 'lt1-nr1@example.com'
  const first = await emailLogin(app, email)
  await registerPc(app, first.access, 'lt1 nr1 computer') // the first phone + one computer
  const s2 = await emailLogin(app, email)
  const p2 = await registerPhone(app, s2.access, 'lt1 second')
  const old = await noticesFor(first.accountId, p2.id)
  assert.ok(old.length >= 2, `when the second came in, the computer and the first phone each logged one, actual ${old.length}`)

  clock.advance(7 * DAY - MIN)
  const s3 = await emailLogin(app, email)
  const p3 = await registerPhone(app, s3.access, 'lt1 third')
  assert.equal((await noticesFor(first.accountId, p2.id)).length, old.length, '1 minute short of 7 days: the old ones are still there')

  clock.advance(2 * MIN)
  const s4 = await emailLogin(app, email)
  await registerPhone(app, s4.access, 'lt1 fourth')
  assert.equal((await noticesFor(first.accountId, p2.id)).length, 0, 'next sign-in after the full 7 days: the notices of the second are deleted from the database')
  assert.ok((await noticesFor(first.accountId, p3.id)).length >= 1, 'the notices of the third (not yet 7 days) are kept')
})
