// Group X: privacy (test matrix 4.6). Logs and the database must not contain plaintext.

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import {
  Clock,
  call,
  dbQuery,
  deviceCredentials,
  emailLogin,
  lastEmailCode,
  makeApp,
  registerPc,
  resetDb,
  TEST_PASSWORD,
} from './helpers.ts'

const clock = new Clock()
let app: any
const logLines: string[] = []

before(async () => {
  await resetDb()
  app = await makeApp(clock, { logSink: (line: string) => logLines.push(line) })
})
after(async () => {
  await app?.close()
})

test('X1 logs contain no e-mail, session token, MQTT password or device name', async () => {
  const email = 'x1-secret-person@example.com'
  const login = await emailLogin(app, email)
  await emailLogin(app, email) // second login goes through the password
  const pc = await registerPc(app, login.access)
  const cred = await deviceCredentials(app, pc)
  await call(app, 'GET', '/v1/me', { token: login.access })
  await call(app, 'GET', '/v1/devices', { token: login.access })
  await call(app, 'POST', '/v1/auth/email/start', { body: { email: 'x1-other@example.com' } })
  await call(app, 'GET', '/v1/no-such-route')
  const all = logLines.join('\n')
  assert.ok(logLines.length > 0, 'there should be log output, otherwise this test is meaningless')
  for (const secret of [
    email,
    login.access,
    login.refresh,
    cred.mqtt_password,
    'Test computer',
    lastEmailCode(email),
    TEST_PASSWORD,
  ]) {
    assert.ok(!all.includes(secret), `logs must not contain sensitive content (first 6 chars: ${String(secret).slice(0, 6)}…)`)
  }
})

test('X2 the database contains no plaintext session token or code (hashes only)', async () => {
  const email = 'x2-check@example.com'
  const start = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  const code = lastEmailCode(email)
  const v = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: start.body.challenge_id, code, password: TEST_PASSWORD },
  })
  const dump =
    JSON.stringify(await dbQuery('SELECT * FROM email_challenges')) +
    JSON.stringify(await dbQuery('SELECT * FROM sessions'))
  assert.ok(!dump.includes(code), 'the code must not exist in plaintext')
  assert.ok(!dump.includes(v.body.session.access_token), 'the access token must not exist in plaintext')
  assert.ok(!dump.includes(email), 'the e-mail must not appear in plaintext in the session or challenge tables')
})

test('X3 error responses contain no stack trace or internal paths', async () => {
  const bad = await app.inject({
    method: 'POST',
    url: '/v1/auth/email/start',
    payload: '{"email": ',
    headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
  })
  assert.equal(bad.statusCode, 400)
  assert.ok(!/\bat\s|\.ts:|\/Users\/|node_modules/.test(bad.body), 'error responses must not contain a stack trace or paths')
  const notFound = await call(app, 'GET', '/v1/nope')
  assert.ok(!/\bat\s|\.ts:|\/Users\//.test(notFound.raw))
})
