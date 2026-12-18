// Error branches of two-step verification and identity verification.
//   TOTP accepts one step either side (+-30 seconds), earlier or later is refused; a wrong code locks for 15 minutes and unlocks at the due time;
//   a verification code expires after 30 minutes (410), no code sent gives 410, an address on the suppression list gives 422, a resend voids the old code; suspension sends no mail to the user.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, beforeEach, test } from 'node:test'
import { hotp, stepAt } from '../src/admin/totp.ts'
import { keyedHash } from '../src/security/crypto.ts'
import {
  ADMIN_PW,
  addAdmin,
  adminCall,
  adminLogin,
  makeAdminApp,
  resetAdmin,
  sessionCookie,
  totpSecrets,
} from './admin-helpers.ts'
import { Clock, dbQuery, emailSignup, resetDb, testEnv } from './helpers.ts'

const clock = new Clock()
let app: any

before(async () => {
  await resetDb()
  app = await makeAdminApp(clock, { accountPublicUrl: 'https://cs.example.com' })
})
after(async () => {
  await app?.close()
})
beforeEach(async () => {
  await resetAdmin()
  await dbQuery('TRUNCATE rate_counters')
})

const IP = '198.51.100.91'
const pwLogin = (u: string) =>
  adminCall(app, 'POST', '/admin/api/login', { body: { username: u, password: ADMIN_PW }, ip: IP })
const verify2fa = (cookie: string, code: string) =>
  adminCall(app, 'POST', '/admin/api/2fa/verify', { cookie, ip: IP, body: { code } })
const codeAt = (user: string, offsetSteps: number) => hotp(totpSecrets.get(user)!, stepAt(clock.now()) + offsetSteps)
const clearLastStep = (user: string) => dbQuery('UPDATE admins SET totp_last_step = NULL WHERE username = $1', [user])

test('LT1-2F1 TOTP accepts one step either side: the codes of the previous and next step log in, those two steps before or after are refused', async () => {
  await addAdmin('w1')
  for (const [off, ok] of [
    [-1, true],
    [1, true],
    [-2, false],
    [2, false],
  ] as const) {
    await clearLastStep('w1')
    const c = sessionCookie(await pwLogin('w1'))
    const r = await verify2fa(c, codeAt('w1', off))
    assert.equal(
      r.status === 204 || r.status === 200,
      ok,
      `off by ${off} steps: expected ${ok ? 'allowed' : 'not allowed'} to log in, actual ${r.status} ${r.raw}`,
    )
  }
})

// Run a complete login with the right code: being locked at the password step (429) or at the code step (429) both count as "locked"
async function fullLoginStatus(user: string): Promise<number> {
  const p = await pwLogin(user)
  if (p.status !== 200 && p.status !== 204) return p.status
  await clearLastStep(user)
  return (await verify2fa(sessionCookie(p), codeAt(user, 0))).status
}

test('LT1-2F2 5 wrong codes in a row lock, 1 second short of 15 minutes it is still locked, at a full 15 minutes the right code logs in', async () => {
  await addAdmin('w2')
  const c = sessionCookie(await pwLogin('w2'))
  for (let i = 0; i < 5; i++) assert.equal((await verify2fa(c, '999999')).status, 401)
  assert.equal(await fullLoginStatus('w2'), 429, 'just locked')
  clock.advance(15 * 60_000 - 1000)
  assert.equal(await fullLoginStatus('w2'), 429, '1 second short and still locked')
  clock.advance(2000)
  const st = await fullLoginStatus('w2')
  assert.ok(st === 200 || st === 204, `at a full 15 minutes login should work, actual ${st}`)
})

function lastVerifyMail(to: string) {
  return readFileSync(String(testEnv().EMAIL_OUTBOX), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
    .filter((m) => m.to === to && m.kind === 'verify_identity')
    .at(-1)
}

test('LT1-2F3 verification code: handing one in when none was sent gives 410; after sending, 1 second short of 30 minutes it still works, at a full 30 minutes 410; after a resend the old code is void', async () => {
  await addAdmin('w3')
  const email = `lt1-verify-${Date.now()}@example.com`
  const u = await emailSignup(app, email)
  let c = await adminLogin(app, 'w3')
  const verify = (code: string) =>
    adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/verify`, { cookie: c, body: { code } })
  const send = () =>
    adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/verify/send`, { cookie: c, body: { lang: 'en' } })
  const none = await verify('123456')
  assert.equal(none.status, 410, `no code sent should be 410, actual ${none.status}`)
  assert.equal(none.body.error.code, 'expired')
  // Expires after 30 minutes
  assert.equal((await send()).status, 200)
  const first = lastVerifyMail(email).code as string
  clock.advance(30 * 60_000 - 1000)
  c = await adminLogin(app, 'w3') // the admin session expires after 30 minutes without activity, so log in again
  const wrong = first === '000000' ? '111111' : '000000'
  assert.equal((await verify(wrong)).status, 401, '1 second short: the code is still there (a wrong one gets 401, not 410)')
  clock.advance(2000)
  const late = await verify(first)
  assert.equal(late.status, 410, `at a full 30 minutes should be 410, actual ${late.status}`)
  // After a resend the old code is void
  assert.equal((await send()).status, 200)
  const second = lastVerifyMail(email).code as string
  clock.advance(61_000)
  assert.equal((await send()).status, 200, 'it can be resent after 60 seconds')
  const third = lastVerifyMail(email).code as string
  if (second !== third) assert.equal((await verify(second)).status, 401, 'after a resend the old code is not accepted')
  assert.equal((await verify(third)).status, 200, 'the new code works')
})

test('LT1-2F4 sending the verification mail: an address on the suppression list (bounced, complained) gives 422 and no mail is sent', async () => {
  await addAdmin('w4')
  const email = `lt1-suppressed-${Date.now()}@example.com`
  const u = await emailSignup(app, email)
  await dbQuery("INSERT INTO mail_suppressions (email_hash, reason, created_at_ms) VALUES ($1, 'bounce', $2)", [
    keyedHash(testEnv().DATA_KEY!, email),
    clock.now(),
  ])
  const c = await adminLogin(app, 'w4')
  const r = await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/verify/send`, {
    cookie: c,
    body: { lang: 'en' },
  })
  assert.equal(r.status, 422, r.raw)
  assert.equal(lastVerifyMail(email), undefined, 'no mail should be sent')
})

test('LT1-AD6 suspending an account sends no mail to the user', async () => {
  await addAdmin('w5')
  const email = `lt1-nomail-${Date.now()}@example.com`
  const u = await emailSignup(app, email)
  const c = await adminLogin(app, 'w5')
  const count = () =>
    readFileSync(String(testEnv().EMAIL_OUTBOX), 'utf8')
      .split('\n')
      .filter((l) => l.includes(email)).length
  const n0 = count()
  assert.equal(
    (await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/disable`, { cookie: c, body: { note: 'x' } }))
      .status,
    204,
  )
  assert.equal((await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/enable`, { cookie: c })).status, 204)
  assert.equal(count(), n0, 'neither suspending nor restoring should send mail to the user')
})
