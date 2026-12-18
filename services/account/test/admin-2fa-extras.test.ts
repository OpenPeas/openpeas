// Admin additions: two-step verification, a dedicated host name,
// the three dashboard totals and the push relay, inviting members, identity verification and export, paging through the list is logged, request logs do not record the query string.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, beforeEach, test } from 'node:test'
import pg from 'pg'
import { resetAdminTwoFactor } from '../src/admin/admins.ts'
import { countPush } from '../src/admin/extras.ts'
import { base32, hotp, matchTotp, stepAt } from '../src/admin/totp.ts'
import { configFromEnv } from '../src/config.ts'
import {
  ADMIN_PW,
  addAdmin,
  adminCall,
  adminLogin,
  currentCode,
  makeAdminApp,
  resetAdmin,
  sessionCookie,
} from './admin-helpers.ts'
import { Clock, dbQuery, emailSignup, registerPc, resetDb, testEnv } from './helpers.ts'

const clock = new Clock()
let app: any
const logs: string[] = []

before(async () => {
  await resetDb()
  app = await makeAdminApp(clock, { logSink: (l: string) => logs.push(l), accountPublicUrl: 'https://cs.example.com' })
})
after(async () => {
  await app?.close()
})
beforeEach(async () => {
  await resetAdmin()
  await dbQuery('TRUNCATE rate_counters')
})

const IP = '198.51.100.88'
const pwLogin = (u: string, pw = ADMIN_PW) =>
  adminCall(app, 'POST', '/admin/api/login', { body: { username: u, password: pw }, ip: IP })
const decodeB32 = (s: string) => {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = 0
  let v = 0
  const out: number[] = []
  for (const ch of s) {
    v = (v << 5) | A.indexOf(ch)
    bits += 5
    if (bits >= 8) {
      out.push((v >>> (bits - 8)) & 255)
      bits -= 8
    }
  }
  return Buffer.from(out)
}

test('TF0 TOTP against the RFC 6238 test vectors (SHA1, 20-byte secret 12345678901234567890)', () => {
  const secret = Buffer.from('12345678901234567890')
  // RFC 6238 appendix B: T=59 -> 94287082 (8 digits); the 6-digit code is the last 6, 287082
  assert.equal(hotp(secret, Math.floor(59 / 30)), '287082')
  assert.equal(hotp(secret, Math.floor(1111111109 / 30)), '081804')
  assert.equal(base32(Buffer.from('foobar')), 'MZXW6YTBOI')
  assert.equal(matchTotp(secret, '287082', 59_000), 1)
  assert.equal(matchTotp(secret, '287082', 61_000), 1, 'the previous step code is also accepted at the next step (step 2)')
  assert.equal(matchTotp(secret, '287082', 91_000), null, 'one step later it is not accepted')
})

test('TF1 first login: a correct password gives only a pending session (other endpoints 401); binding: get the secret, enter the first code, get 10 recovery codes, session upgrades', async () => {
  await addAdmin('carol', ADMIN_PW, clock.now(), { totp: false })
  const p = await pwLogin('carol')
  assert.equal(p.status, 200)
  assert.deepEqual(p.body, { next: 'totp_setup' })
  const pend = sessionCookie(p)
  assert.equal((await adminCall(app, 'GET', '/admin/api/stats', { cookie: pend })).status, 401)
  assert.equal((await adminCall(app, 'GET', '/admin/api/me', { cookie: pend })).status, 401)
  const s1 = await adminCall(app, 'POST', '/admin/api/2fa/setup', { cookie: pend, ip: IP })
  assert.equal(s1.status, 200, s1.raw)
  assert.match(s1.body.secret, /^[A-Z2-7]{32}$/)
  assert.match(
    s1.body.otpauth_uri,
    /^otpauth:\/\/totp\/.+carol\?secret=[A-Z2-7]{32}&issuer=.+&algorithm=SHA1&digits=6&period=30$/,
  )
  const secret = decodeB32(s1.body.secret)
  // No plaintext secret in the database
  assert.ok(!JSON.stringify(await dbQuery('SELECT * FROM admins')).includes(s1.body.secret))
  const bad = await adminCall(app, 'POST', '/admin/api/2fa/enable', {
    cookie: pend,
    ip: IP,
    body: { code: '000000' === hotp(secret, stepAt(clock.now())) ? '111111' : '000000' },
  })
  assert.equal(bad.status, 401)
  assert.equal(bad.body.error.code, 'invalid_code')
  const ok = await adminCall(app, 'POST', '/admin/api/2fa/enable', {
    cookie: pend,
    ip: IP,
    body: { code: hotp(secret, stepAt(clock.now())) },
  })
  assert.equal(ok.status, 200, ok.raw)
  assert.equal(ok.body.recovery_codes.length, 10)
  for (const c of ok.body.recovery_codes) assert.match(c, /^[a-z0-9]{4}-[a-z0-9]{4}$/)
  const full = sessionCookie(ok)
  assert.notEqual(full, pend, 'a new token is issued on upgrade')
  assert.equal((await adminCall(app, 'GET', '/admin/api/me', { cookie: full })).status, 200)
  assert.equal((await adminCall(app, 'GET', '/admin/api/me', { cookie: pend })).status, 401, 'the pending session is void')
  const rc = await dbQuery('SELECT code_hash FROM admin_recovery_codes')
  assert.equal(rc.length, 10)
  assert.ok(!JSON.stringify(rc).includes(ok.body.recovery_codes[0]), 'recovery codes are stored hashed only')
  const acts = (await dbQuery('SELECT action FROM admin_audit ORDER BY id')).map((x: any) => x.action)
  assert.deepEqual(
    acts.filter((a: string) => a !== 'admin.created'),
    ['admin.2fa_failed', 'admin.2fa_enabled', 'admin.login'],
  )
})

test('TF2 already bound: log in with a code; a code for the same step works once; a recovery code works once and the remaining count is visible', async () => {
  await addAdmin('dave')
  const code = await currentCode(app, 'dave')
  const p1 = await pwLogin('dave')
  assert.deepEqual(p1.body, { next: 'totp' })
  assert.equal(
    (await adminCall(app, 'POST', '/admin/api/2fa/verify', { cookie: sessionCookie(p1), ip: IP, body: { code } }))
      .status,
    204,
  )
  const p2 = await pwLogin('dave')
  const again = await adminCall(app, 'POST', '/admin/api/2fa/verify', {
    cookie: sessionCookie(p2),
    ip: IP,
    body: { code },
  })
  assert.equal(again.status, 401, 'the same step code is rejected the second time')
  // Recovery code (insert one directly)
  const rc = 'abcd-efgh'
  const { recoveryHash } = await import('../src/admin/totp.ts')
  const id = (await dbQuery("SELECT id FROM admins WHERE username = 'dave'"))[0].id
  await dbQuery('INSERT INTO admin_recovery_codes (admin_id, code_hash) VALUES ($1, $2), ($1, $3)', [
    id,
    recoveryHash(rc),
    recoveryHash('zzzz-zzzz'),
  ])
  const r = await adminCall(app, 'POST', '/admin/api/2fa/verify', {
    cookie: sessionCookie(p2),
    ip: IP,
    body: { recovery_code: rc },
  })
  assert.equal(r.status, 200, r.raw)
  assert.deepEqual(r.body, { recovery_left: 1 })
  const p3 = await pwLogin('dave')
  assert.equal(
    (
      await adminCall(app, 'POST', '/admin/api/2fa/verify', {
        cookie: sessionCookie(p3),
        ip: IP,
        body: { recovery_code: rc },
      })
    ).status,
    401,
    'a used recovery code is void',
  )
})

test('TF3 5 wrong codes lock for 15 minutes (even the right code); a pending session expires after 5 minutes', async () => {
  await addAdmin('erin')
  const p = await pwLogin('erin')
  const c = sessionCookie(p)
  for (let i = 0; i < 5; i++)
    assert.equal(
      (await adminCall(app, 'POST', '/admin/api/2fa/verify', { cookie: c, ip: IP, body: { code: '999999' } })).status,
      401,
    )
  const locked = await adminCall(app, 'POST', '/admin/api/2fa/verify', {
    cookie: c,
    ip: IP,
    body: { code: await currentCode(app, 'erin') },
  })
  assert.equal(locked.status, 429)
  // Expired
  await dbQuery("UPDATE admins SET failed_count = 0, locked_until_ms = NULL WHERE username = 'erin'")
  clock.advance(5 * 60_000 + 1)
  const late = await adminCall(app, 'POST', '/admin/api/2fa/verify', {
    cookie: c,
    ip: IP,
    body: { code: await currentCode(app, 'erin') },
  })
  assert.equal(late.status, 401)
  assert.equal(late.body.error.code, 'unauthenticated')
})

test('TF4 CLI reset-2fa: clears the secret and recovery codes, signs every session out, binding again at next login; logs admin.2fa_reset', async () => {
  await addAdmin('fay')
  const c = await adminLogin(app, 'fay')
  const pool = new pg.Pool({ connectionString: testEnv().DATABASE_URL! })
  try {
    await resetAdminTwoFactor(pool, 'cli', 'fay', clock.now())
  } finally {
    await pool.end()
  }
  assert.equal((await adminCall(app, 'GET', '/admin/api/me', { cookie: c })).status, 401)
  assert.deepEqual((await pwLogin('fay')).body, { next: 'totp_setup' })
  assert.equal((await dbQuery("SELECT 1 FROM admin_audit WHERE action = 'admin.2fa_reset'")).length, 1)
})

test('TF5 ADMIN_HOST: /admin exists only on that host name, other host names 404; a bad value fails at startup', async () => {
  const a = await makeAdminApp(clock, { adminHost: 'admin.couchship.test' })
  try {
    const h = (host: string) =>
      a.inject({ method: 'GET', url: '/admin/api/setup', headers: { host, 'x-forwarded-proto': 'https' } })
    assert.equal((await h('api.couchship.test')).statusCode, 404)
    assert.equal((await h('admin.couchship.test')).statusCode, 200)
    assert.equal((await h('ADMIN.couchship.test:443')).statusCode, 200)
    const user = await a.inject({
      method: 'GET',
      url: '/v1/server-config',
      headers: { host: 'admin.couchship.test', 'x-forwarded-proto': 'https' },
    })
    assert.equal(user.statusCode, 200, 'user API unaffected')
  } finally {
    await a.close()
  }
  const base = { ...testEnv(), RELAY_PUBLIC_URL: 'wss://r.example.com/mqtt' }
  assert.equal(configFromEnv({ ...base, ADMIN_HOST: 'Admin.CouchShip.com' }).adminHost, 'admin.couchship.com')
  for (const bad of ['https://admin.couchship.com', 'admin.couchship.com:443', 'admin/x', 'localhost'])
    assert.throws(() => configFromEnv({ ...base, ADMIN_HOST: bad }), /ADMIN_HOST/, bad)
})

test('TF6 dashboard: sending one push raises today\'s push count by one; push relay status', async () => {
  await addAdmin('gus')
  const c = await adminLogin(app, 'gus')
  const before = (await adminCall(app, 'GET', '/admin/api/stats', { cookie: c })).body.today.pushes
  countPush({ db: { query: (q: string, p: unknown[]) => dbQuery(q, p) }, now: clock.now } as any)
  await new Promise((r) => setTimeout(r, 100))
  const after = (await adminCall(app, 'GET', '/admin/api/stats', { cookie: c })).body
  assert.equal(after.today.pushes, before + 1)
  assert.deepEqual(after.relay, {
    mode: 'none',
    url: null,
    server_id: null,
    state: null,
    used_today: null,
    daily_limit: null,
  })
})

test('TF7 invite members: gives this server\'s address, name, login methods and download address; not the official server', async () => {
  await addAdmin('hal')
  const c = await adminLogin(app, 'hal')
  const r = await adminCall(app, 'GET', '/admin/api/invite', { cookie: c })
  assert.equal(r.status, 200, r.raw)
  assert.equal(r.body.server_url, 'https://cs.example.com')
  assert.equal(r.body.official, false)
  assert.deepEqual(r.body.login_methods, ['email'])
  assert.equal(r.body.downloads.mac, 'https://openpeas.com/download')
  assert.equal((await adminCall(app, 'GET', '/admin/api/invite')).status, 401)
})

test('TF8 verify the person and export: a code is sent to the account e-mail, export only after entering it; export has e-mail and devices but no hashes, public keys or tokens; one audit entry each', async () => {
  await addAdmin('ivy')
  const c = await adminLogin(app, 'ivy')
  const email = `tf8-${Date.now()}@example.com`
  const u = await emailSignup(app, email)
  await registerPc(app, u.access, 'TF8 Mac')
  const ex0 = await adminCall(app, 'GET', `/admin/api/accounts/${u.accountId}/export`, { cookie: c })
  assert.equal(ex0.status, 403, 'cannot export without verification')
  const send = await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/verify/send`, {
    cookie: c,
    body: { lang: 'ja' },
  })
  assert.equal(send.status, 200, send.raw)
  const mail = readFileSync(String(testEnv().EMAIL_OUTBOX), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
    .filter((m) => m.to === email && m.kind === 'verify_identity')
    .at(-1)
  assert.equal(mail.lang, 'ja')
  assert.match(mail.text, /本人確認コード|コード/)
  assert.equal(
    (
      await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/verify/send`, {
        cookie: c,
        body: { lang: 'ja' },
      })
    ).status,
    429,
    'no resend within 60 seconds',
  )
  const wrong = mail.code === '000000' ? '111111' : '000000'
  assert.equal(
    (await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/verify`, { cookie: c, body: { code: wrong } }))
      .status,
    401,
  )
  const v = await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/verify`, {
    cookie: c,
    body: { code: mail.code },
  })
  assert.equal(v.status, 200, v.raw)
  assert.equal(v.body.verified_by, 'ivy')
  const ex = await adminCall(app, 'GET', `/admin/api/accounts/${u.accountId}/export`, { cookie: c })
  assert.equal(ex.status, 200, ex.raw)
  assert.match(String(ex.headers['content-disposition']), new RegExp(`couchship-account-${u.accountId}\\.json`))
  assert.equal(ex.body.account.id, u.accountId)
  assert.equal(ex.body.login_methods[0].email, email)
  assert.equal(ex.body.login_methods[0].subject, null, 'subject of an e-mail login is a hash and is not given')
  assert.ok(ex.body.devices.some((d: any) => d.name === 'TF8 Mac'))
  assert.ok(ex.body.pairings.length >= 1)
  for (const k of [
    'password_hash',
    'sign_public_key',
    'agree_public_key',
    'access_hash',
    'refresh_hash',
    'token',
    'email_hash',
    'scrypt',
  ])
    assert.ok(!ex.raw.includes(k), `export must not contain ${k}`)
  const acts = (await dbQuery('SELECT action FROM admin_audit WHERE account_id = $1 ORDER BY id', [u.accountId])).map(
    (x: any) => x.action,
  )
  assert.deepEqual(acts, ['account.verify_sent', 'account.verified', 'account.exported'])
  // Verification is needed again after 24 hours
  clock.advance(24 * 3600_000 + 1000)
  const c2 = await adminLogin(app, 'ivy')
  assert.equal((await adminCall(app, 'GET', `/admin/api/accounts/${u.accountId}/export`, { cookie: c2 })).status, 403)
})

test('TF9 5 wrong verification codes void it; an account without a stored e-mail cannot send', async () => {
  await addAdmin('jo')
  const c = await adminLogin(app, 'jo')
  const u = await emailSignup(app, `tf9-${Date.now()}@example.com`)
  await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/verify/send`, { cookie: c, body: { lang: 'en' } })
  for (let i = 0; i < 5; i++)
    await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/verify`, {
      cookie: c,
      body: { code: '1234' + String(i).padStart(2, '0') },
    })
  const r = await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/verify`, {
    cookie: c,
    body: { code: '123499' },
  })
  assert.equal(r.status, 410)
  await dbQuery('UPDATE account_identities SET email_enc = NULL, email_hash = NULL WHERE account_id = $1', [
    u.accountId,
  ])
  const none = await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/verify/send`, {
    cookie: c,
    body: { lang: 'en' },
  })
  assert.equal(none.status, 422)
})

test('TF10 paging the account list logs one accounts.listed per page, without the e-mail; after searching by e-mail the logs contain no @', async () => {
  await addAdmin('kim')
  const c = await adminLogin(app, 'kim')
  const email = `tf10-${Date.now()}@example.com`
  await emailSignup(app, email)
  logs.length = 0
  assert.equal((await adminCall(app, 'GET', '/admin/api/accounts', { cookie: c })).status, 200)
  const a = await dbQuery("SELECT detail FROM admin_audit WHERE action = 'accounts.listed'")
  assert.equal(a.length, 1)
  assert.ok(a[0].detail.count >= 1)
  assert.ok(!JSON.stringify(a).includes('@'))
  await adminCall(app, 'GET', `/admin/api/accounts?q=${encodeURIComponent(email)}`, { cookie: c })
  // The user API does not log the query string either
  await app.inject({
    method: 'GET',
    url: `/v1/server-config?probe=${encodeURIComponent(email)}`,
    headers: { 'x-forwarded-proto': 'https' },
  })
  const all = logs.join('')
  assert.ok(!all.includes('@') && !all.includes('%40'), `logs contain an e-mail: ${all.slice(0, 300)}`)
})

test('TF11 admins without two-step verification: 20 per 15 minutes regardless of IP, changing IP does not bypass it; bound admins are not subject to this limit', async () => {
  await addAdmin('newcomer', ADMIN_PW, clock.now(), { totp: false })
  for (let i = 0; i < 20; i++)
    await adminCall(app, 'POST', '/admin/api/login', {
      body: { username: 'newcomer', password: `wrong-pass-${i}-x` },
      ip: `203.0.113.${i + 1}`,
    })
  const r = await adminCall(app, 'POST', '/admin/api/login', {
    body: { username: 'newcomer', password: ADMIN_PW },
    ip: '198.18.1.1',
  })
  assert.equal(r.status, 401, 'the right password from another IP is also rejected')
  const a = await dbQuery("SELECT detail FROM admin_audit WHERE action = 'admin.login_failed' ORDER BY id DESC LIMIT 1")
  assert.equal(a[0].detail.reason, 'locked')
  await addAdmin('veteran')
  for (let i = 0; i < 20; i++)
    await adminCall(app, 'POST', '/admin/api/login', {
      body: { username: 'veteran', password: `wrong-pass-${i}-x` },
      ip: `203.0.114.${i + 1}`,
    })
  assert.equal(
    (
      await adminCall(app, 'POST', '/admin/api/login', {
        body: { username: 'veteran', password: ADMIN_PW },
        ip: '198.18.1.2',
      })
    ).status,
    200,
  )
})

test('TF12 the scheduled cleanup deletes expired admin password-failure counters (they contain an IP)', async () => {
  await addAdmin('old')
  await adminCall(app, 'POST', '/admin/api/login', {
    body: { username: 'old', password: 'wrong-pass-zz-x' },
    ip: '203.0.113.200',
  })
  assert.equal((await dbQuery('SELECT 1 FROM admin_login_fails')).length, 1)
  await dbQuery('UPDATE admin_login_fails SET last_try_ms = $1', [clock.now() - 25 * 3600_000])
  await app.sweepExpired()
  assert.equal((await dbQuery('SELECT 1 FROM admin_login_fails')).length, 0)
})
