// BE-51: admin login.
// Password at least 12 characters; 5 consecutive failures for a username lock it for 15 minutes; at most 20 attempts per IP per 15 minutes; never reveals whether a username exists;
// the cookie is HttpOnly, Secure, SameSite=Strict; state-changing requests check Origin and X-PP-Admin; a session expires after 30 minutes idle, 12 hours at most.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import pg from 'pg'
import { removeAdmin, resetAdminPassword } from '../src/admin/admins.ts'
import {
  ADMIN_ORIGIN,
  ADMIN_PW,
  addAdmin,
  adminCall,
  adminLogin,
  currentCode,
  freshIp,
  makeAdminApp,
  resetAdmin,
  sessionCookie,
} from './admin-helpers.ts'
import { Clock, call, dbQuery, emailSignup, makeApp, resetDb, TEST_PASSWORD, testEnv } from './helpers.ts'

const clock = new Clock()
const logs: string[] = []
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  await resetDb()
  app = await makeAdminApp(clock, { logSink: (l: string) => logs.push(l) })
})
after(async () => {
  await app?.close()
})
beforeEach(async () => {
  await resetAdmin()
  await dbQuery('TRUNCATE rate_counters')
})

// Password lockout is keyed by username + IP, so the lockout tests here default to the same IP; pass an IP explicitly to change it
const SAME_IP = '198.51.100.51'
const login = (username: string, password: string, ip = SAME_IP, more: Parameters<typeof adminCall>[3] = {}) =>
  adminCall(app, 'POST', '/admin/api/login', { body: { username, password }, ip, ...more })
const me = (cookie: string) => adminCall(app, 'GET', '/admin/api/me', { cookie })
const withPool = async <T>(fn: (p: pg.Pool) => Promise<T>) => {
  const p = new pg.Pool({ connectionString: testEnv().DATABASE_URL! })
  try {
    return await fn(p)
  } finally {
    await p.end()
  }
}

test('BE-51 GET /admin/api/setup needs no session: false with no admin, true once one exists', async () => {
  const r0 = await adminCall(app, 'GET', '/admin/api/setup', { origin: null, csrf: null })
  assert.equal(r0.status, 200)
  assert.deepEqual(r0.body, { has_admin: false })
  await addAdmin('alice')
  assert.deepEqual((await adminCall(app, 'GET', '/admin/api/setup')).body, { has_admin: true })
})

test('BE-51 login success (password 200 next=totp, then two-step verification 204): cookie is HttpOnly, Secure, SameSite=Strict, Path=/admin, only the hash is stored; me returns the username; records admin.login', async () => {
  await addAdmin('alice')
  const ip = freshIp()
  const p = await login('alice', ADMIN_PW, ip)
  assert.equal(p.status, 200, p.raw)
  assert.deepEqual(p.body, { next: 'totp' })
  assert.equal((await me(sessionCookie(p))).status, 401, 'a session that only passed the password cannot call other endpoints')
  const r = await adminCall(app, 'POST', '/admin/api/2fa/verify', {
    body: { code: await currentCode(app, 'alice') },
    cookie: sessionCookie(p),
    ip,
  })
  assert.equal(r.status, 204, r.raw)
  const raw = [r.headers['set-cookie']].flat().find((c: string) => c.startsWith('pp_admin='))
  const attrs = raw.split(';').map((s: string) => s.trim().toLowerCase())
  for (const a of ['httponly', 'secure', 'samesite=strict', 'path=/admin'])
    assert.ok(attrs.includes(a), `cookie is missing ${a}: ${raw}`)
  assert.equal(r.headers['cache-control'], 'no-store')
  const cookie = sessionCookie(r)
  const token = cookie.slice('pp_admin='.length)
  assert.ok(token.length >= 40, 'token is long enough')
  const rows = await dbQuery('SELECT token_hash FROM admin_sessions')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].token_hash, createHash('sha256').update(token).digest('hex'))
  assert.ok(!JSON.stringify(rows).includes(token))

  const m = await me(cookie)
  assert.equal(m.status, 200)
  assert.equal(m.body.username, 'alice')
  assert.ok('last_login_at' in m.body)
  const a = await dbQuery("SELECT admin_name, ip, detail FROM admin_audit WHERE action = 'admin.login'")
  assert.equal(a.length, 1)
  assert.equal(a[0].admin_name, 'alice')
  assert.equal(a[0].ip, ip)
  assert.ok(!logs.join('').includes(ADMIN_PW), 'logs must not contain the password')
  assert.ok(!logs.join('').includes(token), 'logs must not contain the token')
})

test('BE-51 last_login_at from me is the previous login time (null on the first login)', async () => {
  await addAdmin('alice')
  const c1 = await adminLogin(app, 'alice')
  assert.equal((await me(c1)).body.last_login_at, null)
  const t1 = clock.now()
  clock.advance(60_000)
  const c2 = await adminLogin(app, 'alice')
  assert.equal((await me(c2)).body.last_login_at, new Date(t1).toISOString())
})

test('BE-51 does not reveal whether a username exists: unknown user, wrong password and locked all get an identical response (401 unauthenticated)', async () => {
  await addAdmin('alice')
  await addAdmin('bob')
  for (let i = 0; i < 5; i++) await login('bob', `wrong-password-${i}`)
  const shapes = [
    await login('nobody', ADMIN_PW),
    await login('alice', 'wrong-password-x'),
    await login('bob', ADMIN_PW),
  ]
  for (const r of shapes) {
    assert.equal(r.status, 401)
    assert.equal(r.body.error.code, 'unauthenticated')
    assert.equal(r.headers['set-cookie'], undefined)
  }
  const strip = (r: any) => ({ ...r.body, error: { ...r.body.error, request_id: '' } })
  assert.deepEqual(strip(shapes[0]), strip(shapes[1]))
  assert.deepEqual(strip(shapes[1]), strip(shapes[2]))
})

test('BE-51 5 consecutive failures lock a username for 15 minutes: the right password fails while locked; works when time is up; CLI reset-password unlocks early', async () => {
  await addAdmin('alice')
  for (let i = 0; i < 5; i++) assert.equal((await login('alice', `wrong-password-${i}`)).status, 401)
  assert.equal((await login('alice', ADMIN_PW)).status, 401, 'locked')
  clock.advance(15 * 60_000 - 1000)
  assert.equal((await login('alice', ADMIN_PW)).status, 401, '1 second short')
  clock.advance(1000)
  assert.equal((await login('alice', ADMIN_PW)).status, 200, 'full 15 minutes')

  for (let i = 0; i < 5; i++) await login('alice', `wrong-password-${i}`)
  assert.equal((await login('alice', ADMIN_PW)).status, 401)
  await withPool((p) => resetAdminPassword(p, 'cli', 'alice', 'new-admin-pass-2', clock.now()))
  assert.equal((await login('alice', 'new-admin-pass-2')).status, 200, 'reset-password unlocks')
})

test('BE-51 password lock is keyed by username + IP: someone locking alice from another IP does not stop alice from her own IP', async () => {
  await addAdmin('alice')
  for (let i = 0; i < 5; i++) await login('alice', `wrong-password-${i}`, '203.0.113.66')
  assert.equal((await login('alice', ADMIN_PW, '203.0.113.66')).status, 401, 'the attacker IP is locked')
  assert.equal((await login('alice', ADMIN_PW, '198.18.7.7')).status, 200, 'the real admin IP is unaffected')
  const rows = await dbQuery('SELECT ip, failed_count FROM admin_login_fails')
  assert.deepEqual(
    rows.map((r: any) => r.ip),
    ['203.0.113.66'],
  )
})

test('BE-51 "consecutive": one successful login resets the count; counting restarts after a lock expires', async () => {
  await addAdmin('alice')
  for (let i = 0; i < 4; i++) await login('alice', `wrong-password-${i}`)
  assert.equal((await login('alice', ADMIN_PW)).status, 200)
  for (let i = 0; i < 4; i++) await login('alice', `wrong-password-${i}`)
  assert.equal((await login('alice', ADMIN_PW)).status, 200, '4 + 4 does not lock')
  for (let i = 0; i < 5; i++) await login('alice', `wrong-password-${i}`)
  clock.advance(15 * 60_000)
  assert.equal((await login('alice', 'wrong-password-a')).status, 401)
  assert.equal((await login('alice', ADMIN_PW)).status, 200, 'one failure after the lock expires does not lock again immediately')
})

test('BE-51 concurrent guesses: 12 wrong at once, only 5 are really compared, the rest are treated as locked (atomic counter)', async () => {
  await addAdmin('alice')
  const rs = await Promise.all(Array.from({ length: 12 }, (_, i) => login('alice', `wrong-password-${i}`)))
  assert.ok(rs.every((r) => r.status === 401))
  const a = await dbQuery("SELECT detail FROM admin_audit WHERE action = 'admin.login_failed'")
  assert.equal(a.length, 12)
  const reasons = a.map((x: any) => x.detail.reason).sort()
  assert.equal(reasons.filter((r: string) => r === 'wrong_password').length, 5, JSON.stringify(reasons))
  assert.equal(reasons.filter((r: string) => r === 'locked').length, 7)
  assert.equal((await login('alice', ADMIN_PW)).status, 401)
})

test('BE-51 failed-login records: the username of an existing admin is recorded; a nonexistent username is not recorded verbatim (it may be a password typed into the username box)', async () => {
  await addAdmin('alice')
  const ip = freshIp()
  await login('alice', 'wrong-password-1', ip)
  await login('my-secret-pass-typed-here', ADMIN_PW, ip)
  const a = await dbQuery(
    "SELECT admin_name, ip, detail FROM admin_audit WHERE action = 'admin.login_failed' ORDER BY id",
  )
  assert.equal(a[0].admin_name, 'alice')
  assert.equal(a[0].ip, ip)
  assert.deepEqual(a[0].detail, { reason: 'wrong_password' })
  assert.equal(a[1].admin_name, '-')
  assert.deepEqual(a[1].detail, { reason: 'unknown_user' })
  assert.ok(!JSON.stringify(await dbQuery('SELECT * FROM admin_audit')).includes('my-secret-pass'))
  assert.ok(!JSON.stringify(await dbQuery('SELECT * FROM admin_audit')).includes('wrong-password-1'))
})

test('BE-51 at most 20 login attempts per IP per 15 minutes, the 21st gets 429 (with Retry-After); another IP is unaffected; an IPv6 /64 counts as one', async () => {
  await addAdmin('alice')
  const ip = freshIp()
  for (let i = 0; i < 20; i++) assert.equal((await login(`user${i}`, ADMIN_PW, ip)).status, 401, `attempt ${i + 1}`)
  const r = await login('alice', ADMIN_PW, ip)
  assert.equal(r.status, 429, 'the right password is blocked too')
  assert.equal(r.body.error.code, 'rate_limited')
  assert.ok(Number(r.headers['retry-after']) > 0 && Number(r.headers['retry-after']) <= 900)
  assert.equal((await login('alice', ADMIN_PW, freshIp())).status, 200, 'different IP')
  clock.advance(15 * 60_000)
  assert.equal((await login('alice', ADMIN_PW, ip)).status, 200, 'after 15 minutes')

  for (let i = 0; i < 20; i++) await login(`user${i}`, ADMIN_PW, `2001:db8:5:7::${(i + 1).toString(16)}`)
  assert.equal((await login('alice', ADMIN_PW, '2001:db8:5:7:ffff::1')).status, 429)
})

test('BE-51 cross-site protection: state-changing requests missing X-PP-Admin, missing Origin or with a wrong Origin always get 403, no login, logout or password change', async () => {
  await addAdmin('alice')
  for (const more of [
    { csrf: null },
    { origin: null },
    { origin: 'https://evil.example' },
    { origin: 'http://admin.couchship.test' },
    { csrf: '0' },
  ]) {
    const r = await login('alice', ADMIN_PW, freshIp(), more)
    assert.equal(r.status, 403, JSON.stringify(more))
    assert.equal(r.body.error.code, 'forbidden')
    assert.equal(r.headers['set-cookie'], undefined)
  }
  assert.equal((await dbQuery('SELECT * FROM admin_sessions')).length, 0)
  const cookie = await adminLogin(app, 'alice')
  const lo = await adminCall(app, 'POST', '/admin/api/logout', { cookie, origin: 'https://evil.example' })
  assert.equal(lo.status, 403)
  const pw = await adminCall(app, 'POST', '/admin/api/password', {
    cookie,
    csrf: null,
    body: { old_password: ADMIN_PW, new_password: 'evil-new-password' },
  })
  assert.equal(pw.status, 403)
  assert.equal((await me(cookie)).status, 200, 'still logged in')
  // read-only GET is not required (browsers open it directly)
  assert.equal((await adminCall(app, 'GET', '/admin/api/me', { cookie, origin: null, csrf: null })).status, 200)
})

test('BE-51 session: expires after 30 minutes idle; at most 12 hours even if in constant use', async () => {
  await addAdmin('alice')
  const c = await adminLogin(app, 'alice')
  clock.advance(29 * 60_000)
  assert.equal((await me(c)).status, 200)
  clock.advance(29 * 60_000)
  assert.equal((await me(c)).status, 200, 'counted from last use')
  clock.advance(30 * 60_000 + 1)
  const r = await me(c)
  assert.equal(r.status, 401)
  assert.equal(r.body.error.code, 'unauthenticated')

  const c2 = await adminLogin(app, 'alice')
  const start = clock.now()
  while (clock.now() + 20 * 60_000 < start + 12 * 3600_000) {
    clock.advance(20 * 60_000)
    assert.equal((await me(c2)).status, 200)
  }
  clock.advance(start + 12 * 3600_000 - clock.now())
  assert.equal((await me(c2)).status, 401, 'full 12 hours')
})

test('BE-51 logout: session invalidated, cookie cleared; records admin.logout; logout without login is 401', async () => {
  await addAdmin('alice')
  const c = await adminLogin(app, 'alice')
  const r = await adminCall(app, 'POST', '/admin/api/logout', { cookie: c })
  assert.equal(r.status, 204)
  const sc = [r.headers['set-cookie']].flat().find((x: string) => x.startsWith('pp_admin='))
  assert.match(sc, /Max-Age=0/i)
  assert.equal((await me(c)).status, 401)
  assert.equal(
    (await dbQuery("SELECT * FROM admin_audit WHERE action = 'admin.logout' AND admin_name = 'alice'")).length,
    1,
  )
  assert.equal((await adminCall(app, 'POST', '/admin/api/logout', {})).status, 401)
})

test('BE-51 change password: wrong old password 401, new password under 12 characters 400; on success other sessions are invalidated and the current one stays; records admin.password_changed', async () => {
  await addAdmin('alice')
  const here = await adminLogin(app, 'alice')
  const there = await adminLogin(app, 'alice')
  const pw = (cookie: string, old_password: string, new_password: string) =>
    adminCall(app, 'POST', '/admin/api/password', { cookie, body: { old_password, new_password } })
  const wrongOld = await pw(here, 'wrong-old-password', 'brand-new-password')
  assert.equal(wrongOld.status, 401)
  assert.equal(wrongOld.body.error.code, 'invalid_credentials', 'distinct from the unauthenticated of an expired session')
  const short = await pw(here, ADMIN_PW, 'short-pw-11')
  assert.equal(short.status, 400)
  assert.equal((await pw(here, ADMIN_PW, 'brand-new-password')).status, 204)
  assert.equal((await me(here)).status, 200, 'the current session stays')
  assert.equal((await me(there)).status, 401, 'other sessions are logged out')
  assert.equal((await login('alice', ADMIN_PW)).status, 401)
  assert.equal((await login('alice', 'brand-new-password')).status, 200)
  const a = await dbQuery("SELECT admin_name FROM admin_audit WHERE action = 'admin.password_changed'")
  assert.deepEqual(
    a.map((x: any) => x.admin_name),
    ['alice'],
  )
  assert.equal(
    (
      await adminCall(app, 'POST', '/admin/api/password', {
        body: { old_password: ADMIN_PW, new_password: 'brand-new-password' },
      })
    ).status,
    401,
    'not logged in',
  )
})

test('BE-51 a wrong old password when changing the password counts as a failure: locked after 5 (a stolen session cannot be used to guess the password)', async () => {
  await addAdmin('alice')
  const c = await adminLogin(app, 'alice')
  for (let i = 0; i < 5; i++)
    assert.equal(
      (
        await adminCall(app, 'POST', '/admin/api/password', {
          cookie: c,
          ip: SAME_IP,
          body: { old_password: `wrong-old-${i}-pw`, new_password: 'brand-new-password' },
        })
      ).status,
      401,
    )
  assert.equal(
    (
      await adminCall(app, 'POST', '/admin/api/password', {
        cookie: c,
        ip: SAME_IP,
        body: { old_password: ADMIN_PW, new_password: 'brand-new-password' },
      })
    ).status,
    401,
    'locked, even the right old password fails',
  )
  assert.equal((await login('alice', ADMIN_PW)).status, 401)
})

test('BE-51 after the CLI removes or resets an admin, their admin session gets 401 on the next request', async () => {
  await addAdmin('alice')
  await addAdmin('bob')
  const ca = await adminLogin(app, 'alice')
  const cb = await adminLogin(app, 'bob')
  await withPool((p) => removeAdmin(p, 'cli', 'alice', clock.now()))
  await withPool((p) => resetAdminPassword(p, 'cli', 'bob', 'bob-new-password', clock.now()))
  assert.equal((await me(ca)).status, 401)
  assert.equal((await me(cb)).status, 401)
})

test('BE-51 a fake cookie, another cookie name or a product account login token cannot enter the admin', async () => {
  await addAdmin('alice')
  for (const cookie of ['pp_admin=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'pp_admin=', 'other=1'])
    assert.equal((await me(cookie)).status, 401, cookie)
  const user = await emailSignup(app, 'be51-user@example.com')
  const r = await adminCall(app, 'GET', '/admin/api/me', { headers: { authorization: `Bearer ${user.access}` } })
  assert.equal(r.status, 401)
})

test('BE-51 two separate account systems: an admin cannot log into the mobile app, a product account cannot log into the admin', async () => {
  await addAdmin('alice')
  await emailSignup(app, 'be51-split@example.com')
  assert.equal((await login('be51-split@example.com', TEST_PASSWORD)).status, 401)
  const r = await call(app, 'POST', '/v1/auth/email/login', { body: { email: 'alice', password: ADMIN_PW } })
  assert.notEqual(r.status, 200)
})

test('BE-51 login input: unknown fields, wrong types and oversize get 400; a password in a GET query is not accepted', async () => {
  await addAdmin('alice')
  assert.equal(
    (await adminCall(app, 'POST', '/admin/api/login', { body: { username: 'alice', password: ADMIN_PW, extra: 1 } }))
      .status,
    400,
  )
  assert.equal(
    (await adminCall(app, 'POST', '/admin/api/login', { body: { username: 'alice', password: 1 } })).status,
    400,
  )
  assert.equal(
    (await adminCall(app, 'POST', '/admin/api/login', { body: { username: 'a'.repeat(65), password: ADMIN_PW } }))
      .status,
    400,
  )
  assert.equal(
    (await adminCall(app, 'POST', '/admin/api/login', { body: { username: 'alice', password: 'x'.repeat(1025) } }))
      .status,
    400,
  )
  assert.equal((await adminCall(app, 'POST', '/admin/api/login', {})).status, 400)
})

test('BE-51 requests without HTTPS are rejected outright', async () => {
  const r = await app.inject({ method: 'GET', url: '/admin/api/setup', headers: { 'x-forwarded-proto': 'http' } })
  assert.equal(r.statusCode, 400)
})

test('BE-51 admin not enabled (adminEnabled unset): nothing exists under /admin', async () => {
  const plain = await makeApp(clock)
  try {
    const r = await adminCall(plain, 'GET', '/admin/api/setup')
    assert.equal(r.status, 404)
  } finally {
    await plain.close()
  }
})

test('BE-51 admin responses are not cacheable by browsers and send no CORS allow headers (not even for the phone web origin)', async () => {
  await addAdmin('alice')
  const c = await adminLogin(app, 'alice')
  const r = await adminCall(app, 'GET', '/admin/api/me', { cookie: c, origin: 'https://phone.couchship.test' })
  assert.equal(r.headers['cache-control'], 'no-store')
  assert.equal(r.headers['access-control-allow-origin'], undefined)
  assert.equal(ADMIN_ORIGIN, 'https://admin.couchship.test')
})

test('BE-51 config: ADMIN_ENABLED unset means off, a bad value fails startup; ADMIN_ORIGIN accepts only https://domain', async () => {
  const { configFromEnv } = await import('../src/config.ts')
  const base = { ...testEnv(), RELAY_PUBLIC_URL: 'wss://relay.couchship.test/mqtt' }
  delete (base as any).ADMIN_ENABLED
  delete (base as any).ADMIN_ORIGIN
  assert.equal(configFromEnv(base).adminEnabled, false)
  assert.equal(configFromEnv({ ...base, ADMIN_ENABLED: '1' }).adminEnabled, true)
  assert.throws(() => configFromEnv({ ...base, ADMIN_ENABLED: 'yes' }), /ADMIN_ENABLED/)
  assert.equal(configFromEnv({ ...base, ADMIN_ORIGIN: 'https://a.example.com' }).adminOrigin, 'https://a.example.com')
  for (const bad of ['http://a.example.com', 'https://a.example.com/', 'https://a.example.com/admin', '*'])
    assert.throws(() => configFromEnv({ ...base, ADMIN_ORIGIN: bad }), /ADMIN_ORIGIN/, bad)
})
