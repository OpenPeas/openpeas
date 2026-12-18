//   The session token expires after 1 hour (src/auth/session.ts ACCESS_TTL_MS);
//   the device signature binds the method (pairings.test.ts P7 only changed the path); the relay credential renewal time has jitter (devices.test.ts D3 took just one sample).
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { actionMessage } from '../src/security/messages.ts'
import { Clock, call, challengeMessage, emailLogin, makeApp, registerPc, resetDb, signWith } from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>
const HOUR = 3600_000

before(async () => {
  await resetDb()
  app = await makeApp(clock)
})
after(async () => {
  await app?.close()
})

test('LT1-T1 the session token expires after 1 hour: still usable at 59 min 59 s, 401 at a full hour; the refresh token still gets a new one', async () => {
  const s = await emailLogin(app, 'lt1-ttl@example.com')
  const login = await call(app, 'POST', '/v1/auth/email/login', {
    body: { email: 'lt1-ttl@example.com', password: 'pp-test-password-1' },
  })
  assert.equal(login.status, 200)
  const exp = Date.parse(login.body.session.access_expires_at)
  assert.ok(
    Math.abs(exp - clock.now() - HOUR) < 2000,
    `access_expires_at should be about 1 hour later, actual difference ${(exp - clock.now()) / 1000} seconds`,
  )
  const access = login.body.session.access_token
  clock.advance(HOUR - 1000)
  assert.equal((await call(app, 'GET', '/v1/me', { token: access })).status, 200, 'still usable at 59 min 59 s')
  clock.advance(1000)
  assert.equal((await call(app, 'GET', '/v1/me', { token: access })).status, 401, 'not usable at a full hour')
  const r = await call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: login.body.session.refresh_token } })
  assert.equal(r.status, 200, 'an expired session token does not stop the refresh token from getting a new one')
  assert.equal((await call(app, 'GET', '/v1/me', { token: r.body.session.access_token })).status, 200)
  void s
})

// What is signed is (method, path): using it to send another method on the same path must give 401
async function signedAs(
  pc: { id: string; keys: any },
  signMethod: string,
  sendMethod: string,
  path: string,
  body?: unknown,
) {
  const c = await call(app, 'POST', `/v1/devices/${pc.id}/challenge`)
  assert.equal(c.status, 200)
  const sig = signWith(pc.keys.signPriv, actionMessage(pc.id, c.body.nonce, signMethod, path))
  return call(app, sendMethod, path, {
    body,
    headers: { 'x-device-id': pc.id, 'x-nonce': c.body.nonce, 'x-signature': sig },
  })
}

test('LT1-T2 the device signature binds the method: signing GET and sending DELETE, signing GET and sending POST, signing PATCH and sending DELETE all give 401 on the same path; a correct one works as usual', async () => {
  const s = await emailLogin(app, 'lt1-method@example.com')
  const pc = await registerPc(app, s.access, 'lt1 method')
  const self = `/v1/devices/${pc.id}`
  const del = await signedAs(pc, 'GET', 'DELETE', self)
  assert.equal(del.status, 401, `signing GET and sending DELETE should be 401, actual ${del.status} ${del.raw}`)
  const del2 = await signedAs(pc, 'PATCH', 'DELETE', self)
  assert.equal(del2.status, 401)
  const post = await signedAs(pc, 'GET', 'POST', '/v1/access-requests', {})
  assert.equal(post.status, 401, `signing GET and sending POST should be 401, actual ${post.status}`)
  // The computer is still in the account: a correctly signed GET works as usual
  const ok = await signedAs(pc, 'GET', 'GET', '/v1/access-requests')
  assert.equal(ok.status, 200, ok.raw)
})

test('LT1-T3 relay credential renewal time has jitter: 12 credential exchanges, refresh_after is always 2 to 6 hours before expiry and not one single value (spread over 30 minutes)', async () => {
  const s = await emailLogin(app, 'lt1-jitter@example.com')
  const pc = await registerPc(app, s.access, 'lt1 jitter')
  const gaps: number[] = []
  for (let i = 0; i < 12; i++) {
    const c = await call(app, 'POST', `/v1/devices/${pc.id}/challenge`)
    const sig = signWith(pc.keys.signPriv, challengeMessage(pc.id, c.body.nonce))
    const t = await call(app, 'POST', `/v1/devices/${pc.id}/token`, { body: { nonce: c.body.nonce, signature: sig } })
    assert.equal(t.status, 200, t.raw)
    const gap = (Date.parse(t.body.expires_at) - Date.parse(t.body.refresh_after)) / HOUR
    assert.ok(gap >= 2 && gap <= 6, `attempt ${i + 1}: ${gap} hours before expiry, should be between 2 and 6`)
    gaps.push(gap)
  }
  assert.ok(new Set(gaps.map((g) => g.toFixed(4))).size >= 6, `too few distinct values out of 12: ${gaps.join(', ')}`)
  assert.ok(Math.max(...gaps) - Math.min(...gaps) > 0.5, `spread under 30 minutes: ${gaps.join(', ')}`)
})
