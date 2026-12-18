// BE-11: no need to log in again within 30 days of the last time the app was opened; a refresh token works only once, reusing an old one voids the whole session chain.
// "Opening the app" is, on the server, exchanging the refresh token for a new session (the session token expires after 1 hour, so opening the app always refreshes).
// Every refresh issues a new 30-day refresh token, so the 30 days count from the last refresh. One-time use and chain voiding on reuse are tested in login.test.ts L9;
// this adds the 30-day boundary: 29 days 23 h 59 min still refreshes, a full 30 days does not; if refreshed in between, counting restarts from that refresh.
// Uses the test clock to fast-forward, no real waiting.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { Clock, call, emailLogin, makeApp, resetDb } from './helpers.ts'

const MIN = 60 * 1000
const DAY = 24 * 60 * MIN
const JUST_BEFORE_30_DAYS = 30 * DAY - MIN // 29 days 23 h 59 min

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  await resetDb()
  app = await makeApp(clock)
})
after(async () => {
  await app?.close()
})

const refresh = (token: string) => call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: token } })

test('BE-11 not opened for 29 days 23 h 59 min after login: opening still renews; the returned refresh token gets another 30 days from now', async () => {
  const login = await emailLogin(app, 'be11-a@example.com')
  clock.advance(JUST_BEFORE_30_DAYS)
  const r = await refresh(login.refresh)
  assert.equal(r.status, 200, 'no need to log in again if opened within 30 days')
  assert.equal(
    Date.parse(r.body.session.refresh_expires_at),
    clock.now() + 30 * DAY,
    'the new refresh token counts 30 days from this opening',
  )
  assert.equal((await call(app, 'GET', '/v1/me', { token: r.body.session.access_token })).status, 200)
})

test('BE-11 not opened for a full 30 days after login: cannot refresh, must log in again', async () => {
  const login = await emailLogin(app, 'be11-b@example.com')
  clock.advance(30 * DAY)
  const r = await refresh(login.refresh)
  assert.equal(r.status, 401, 'only after more than 30 days unopened is the login page shown')
  assert.equal(r.body.error.code, 'unauthenticated')
})

test('BE-11 opened in between: counts 30 days again from that opening (still renews even if login was long over 30 days ago)', async () => {
  const login = await emailLogin(app, 'be11-c@example.com')
  clock.advance(20 * DAY)
  const mid = await refresh(login.refresh)
  assert.equal(mid.status, 200)
  // 49 days 23 h 59 min since login, 29 days 23 h 59 min since the last opening
  clock.advance(JUST_BEFORE_30_DAYS)
  const late = await refresh(mid.body.session.refresh_token)
  assert.equal(late.status, 200, 'counted from the last opening, not from login')
})

test('BE-11 opened in between: opening again a full 30 days after that opening requires logging in again', async () => {
  const login = await emailLogin(app, 'be11-d@example.com')
  clock.advance(20 * DAY)
  const mid = await refresh(login.refresh)
  assert.equal(mid.status, 200)
  clock.advance(30 * DAY)
  const late = await refresh(mid.body.session.refresh_token)
  assert.equal(late.status, 401, 'expired a full 30 days after the last opening')
})
