// BE-04 supplementary test: wrong password, email not registered, and signed in only with Google:
// the response times of the three failures are about the same, so nobody can tell from timing whether an email is registered. login.test.ts L13 compared only the content returned.
// Method: log in 7 times in turn for each of the three cases and compare the medians. Password comparison uses scrypt (tens of milliseconds); with no such account a fake one is also computed (src/auth/password.ts DUMMY);
// if scrypt were skipped for a missing account the median would differ by an order of magnitude. The threshold is 2x: no false alarms on a busy machine, yet it still catches "one scrypt too few".
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { Clock, call, emailSignup, makeApp, makeIdToken, resetDb } from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  await resetDb()
  app = await makeApp(clock, { loginMethods: ['email', 'google'] })
})
after(async () => {
  await app?.close()
})

const ROUNDS = 7
const login = (email: string, password: string, ip: string) =>
  call(app, 'POST', '/v1/auth/email/login', { body: { email, password }, headers: { 'x-forwarded-for': ip } })

async function timed(email: string, password: string, ip: string): Promise<number> {
  const t0 = process.hrtime.bigint()
  const r = await login(email, password, ip)
  const ms = Number(process.hrtime.bigint() - t0) / 1e6
  assert.equal(r.status, 401, `${email} should be 401, actual ${r.status}`)
  assert.equal(r.body.error.code, 'invalid_credentials')
  return ms
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]

test('BE-04 wrong password, email not registered, signed in only with Google: the median response times of the three failures differ by less than 2x', async () => {
  // Each round uses its own account and its own IP: avoids the limits of 5 wrong attempts on one email and 20 per minute on one IP
  for (let i = 0; i < ROUNDS; i++) {
    await emailSignup(app, `lt-timing-${i}@example.com`)
    const g = makeIdToken('google', {
      sub: `google-lt-timing-${i}`,
      email: `lt-timing-google-${i}@example.com`,
      email_verified: true,
    })
    assert.equal((await call(app, 'POST', '/v1/auth/google', { body: { id_token: g } })).status, 200)
  }
  const t = { wrong: [] as number[], nobody: [] as number[], googleOnly: [] as number[] }
  for (let i = 0; i < ROUNDS; i++) {
    t.wrong.push(await timed(`lt-timing-${i}@example.com`, 'wrong-password-x', `10.0.71.${i}`))
    t.nobody.push(await timed(`lt-timing-nobody-${i}@example.com`, 'whatever-password', `10.0.72.${i}`))
    t.googleOnly.push(await timed(`lt-timing-google-${i}@example.com`, 'whatever-password', `10.0.73.${i}`))
  }
  const m = { wrong: median(t.wrong), nobody: median(t.nobody), googleOnly: median(t.googleOnly) }
  const hi = Math.max(m.wrong, m.nobody, m.googleOnly)
  const lo = Math.min(m.wrong, m.nobody, m.googleOnly)
  assert.ok(hi < lo * 2, `medians (ms) differ too much: ${JSON.stringify(m)}`)
})
