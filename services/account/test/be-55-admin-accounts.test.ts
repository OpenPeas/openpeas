// BE-55: find accounts by email hash, view account detail; deleting on behalf of the user follows the same flow as in the phone; change one account's device limit
// BE-56: the dashboard has only the registered count and online computer count, nothing that identifies a user
import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { addAdmin, adminCall, adminLogin, makeAdminApp, resetAdmin } from './admin-helpers.ts'
import {
  Clock,
  call,
  dbQuery,
  emailLogin,
  emailSignup,
  type makeApp,
  registerPc,
  registerPhone,
  resetDb,
  uid,
} from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>
let cookie: string

before(async () => {
  app = await makeAdminApp(clock)
})
after(async () => {
  await app?.close()
})
beforeEach(async () => {
  await resetDb()
  // push counts are kept per day and a DB reset does not clear them: pushes sent by earlier files are counted
  await dbQuery('DELETE FROM daily_stats')
  await resetAdmin()
  await addAdmin('alice')
  cookie = await adminLogin(app, 'alice')
})

const get = (url: string) => adminCall(app, 'GET', url, { cookie })
const send = (method: string, url: string, body?: unknown) => adminCall(app, method, url, { cookie, body })
const auditOf = (action: string) =>
  dbQuery('SELECT admin_name, account_id, device_id, detail, ip FROM admin_audit WHERE action = $1 ORDER BY id', [
    action,
  ])

// ---------- BE-56 dashboard ----------

test('BE-56 dashboard: accounts_total, pcs_online, at, plus today, days (three anonymous totals) and relay; numbers are right (disabled accounts, offline, phones and removed computers do not count as online)', async () => {
  const u1 = await emailSignup(app, 'be56-a@example.com')
  const u2 = await emailSignup(app, 'be56-b@example.com')
  await emailSignup(app, 'be56-c@example.com')
  const pcOn = await registerPc(app, u1.access, 'Online Mac')
  const pcOff = await registerPc(app, u1.access, 'Offline Mac')
  const pcDisabledAcct = await registerPc(app, u2.access, 'Disabled account Mac')
  const now = clock.now()
  await dbQuery('UPDATE devices SET last_seen_ms = $1', [now - 10_000])
  await dbQuery('UPDATE devices SET last_seen_ms = $2 WHERE id = $1', [pcOff.id, now - 91_000])
  await dbQuery("UPDATE accounts SET status = 'disabled' WHERE id = $1", [u2.accountId])
  void pcOn
  void pcDisabledAcct
  const r = await get('/admin/api/stats')
  assert.equal(r.status, 200)
  assert.deepEqual(Object.keys(r.body).sort(), ['accounts_total', 'at', 'days', 'pcs_online', 'relay', 'today'])
  // three totals: 3 pairings created today (one scan per computer), 3 active accounts (all logged in), no pushes sent
  assert.deepEqual(Object.keys(r.body.today).sort(), ['active_accounts', 'day', 'pairings', 'pushes'])
  assert.equal(r.body.today.day, new Date(now).toISOString().slice(0, 10))
  assert.equal(r.body.today.pairings, 3)
  assert.equal(r.body.today.active_accounts, 3)
  assert.equal(r.body.today.pushes, 0)
  assert.equal(r.body.days.length, 7)
  assert.deepEqual(r.body.days[0], r.body.today)
  assert.equal(r.body.relay.mode, 'none', 'test app has no push configured')
  assert.equal(r.body.accounts_total, 3, 'includes disabled')
  assert.equal(r.body.pcs_online, 1)
  assert.equal(r.body.at, new Date(now).toISOString())
  for (const s of ['be56-', u1.accountId, pcOn.id, 'Mac']) assert.ok(!r.raw.includes(s), `dashboard must not contain ${s}`)
})

test('BE-56 dashboard needs a session', async () => {
  assert.equal((await adminCall(app, 'GET', '/admin/api/stats')).status, 401)
})

// ---------- BE-55 find accounts ----------

test('BE-55 find accounts: a full email (case-insensitive) is found, a partial one is not; find by account id and device id; every item has all fields', async () => {
  const u = await emailSignup(app, 'be55-find@example.com')
  const phone = await registerPhone(app, u.access, 'My iPhone')
  await emailSignup(app, 'be55-other@example.com')
  const one = async (q: string) => (await get(`/admin/api/accounts?q=${encodeURIComponent(q)}`)).body.items
  const hit = await one('BE55-Find@Example.com')
  assert.equal(hit.length, 1)
  const item = hit[0]
  assert.deepEqual(Object.keys(item).sort(), [
    'created_at',
    'email',
    'id',
    'last_active_at',
    'pcs',
    'phones',
    'providers',
    'status',
  ])
  assert.equal(item.id, u.accountId)
  assert.equal(item.email, 'be55-find@example.com')
  assert.deepEqual(item.providers, ['email'])
  assert.equal(item.status, 'active')
  assert.equal(item.phones, 1)
  assert.equal(item.pcs, 0)
  assert.deepEqual(await one('be55-find@example'), [], 'partial does not match')
  assert.deepEqual(await one('be55-find'), [])
  assert.equal((await one(u.accountId))[0].id, u.accountId)
  assert.equal((await one(phone.id))[0].id, u.accountId)
  assert.deepEqual(await one(uid('a')), [])
  assert.deepEqual(await one(uid('d')), [])
})

test('BE-55 without q: list all by signup time descending, 50 per page with cursor paging; filter by status', async () => {
  const ids: string[] = []
  for (let i = 0; i < 55; i++) {
    const id = `a_${String(i).padStart(24, '0')}`
    ids.push(id)
    await dbQuery('INSERT INTO accounts (id, created_at_ms) VALUES ($1, $2)', [id, 1000 + i])
  }
  await dbQuery("UPDATE accounts SET status = 'disabled' WHERE id = $1", [ids[3]])
  const p1 = await get('/admin/api/accounts')
  assert.equal(p1.status, 200)
  assert.equal(p1.body.items.length, 50)
  assert.equal(p1.body.items[0].id, ids[54])
  assert.equal(p1.body.items[0].email, null, 'account without an email')
  const p2 = await get(`/admin/api/accounts?cursor=${encodeURIComponent(p1.body.next_cursor)}`)
  assert.equal(p2.body.items.length, 5)
  assert.equal(p2.body.next_cursor, null)
  assert.equal(new Set([...p1.body.items, ...p2.body.items].map((x: any) => x.id)).size, 55)
  const dis = await get('/admin/api/accounts?status=disabled')
  assert.deepEqual(
    dis.body.items.map((x: any) => x.id),
    [ids[3]],
  )
  for (const q of ['?status=gone', '?cursor=zzz', '?q=' + 'x'.repeat(300), '?page=2'])
    assert.equal((await get(`/admin/api/accounts${q}`)).status, 400, q)
})

test('BE-55 finding accounts by email or id writes no audit record; viewing detail records account.viewed (who, which account, IP)', async () => {
  const u = await emailSignup(app, 'be55-view@example.com')
  await get(`/admin/api/accounts?q=be55-view@example.com`)
  assert.equal((await auditOf('account.viewed')).length, 0)
  assert.equal((await auditOf('accounts.listed')).length, 0, 'searches with a term are not recorded (recording would mean recording the email)')
  const r = await get(`/admin/api/accounts/${u.accountId}`)
  assert.equal(r.status, 200)
  const a = await auditOf('account.viewed')
  assert.equal(a.length, 1)
  assert.equal(a[0].admin_name, 'alice')
  assert.equal(a[0].account_id, u.accountId)
  assert.ok(a[0].ip)
  assert.ok(!JSON.stringify(a).includes('be55-view'), 'no email in the record')
})

// ---------- BE-55 account detail ----------

test('BE-55 account detail: fields as documented; device list has no public keys or tokens; sessions only as a count; default limit 5', async () => {
  const u = await emailSignup(app, 'be55-detail@example.com')
  const pc = await registerPc(app, u.access, 'Study Mac')
  await dbQuery('UPDATE devices SET last_seen_ms = $1 WHERE id = $2', [clock.now() - 1000, pc.id])
  const r = await get(`/admin/api/accounts/${u.accountId}`)
  assert.equal(r.status, 200)
  const b = r.body
  assert.deepEqual(Object.keys(b).sort(), [
    'created_at',
    'devices',
    'disabled_at',
    'disabled_by',
    'disabled_note',
    'email',
    'id',
    'last_active_at',
    'limits',
    'mail_lang',
    'providers',
    'public_name',
    'sessions',
    'status',
    'verified_at',
    'verified_by',
  ])
  assert.equal(b.email, 'be55-detail@example.com')
  assert.deepEqual(b.limits, { pcs: 5, phones: 5, custom: false })
  assert.equal(b.sessions, 1)
  assert.equal(b.devices.length, 2)
  const d = b.devices.find((x: any) => x.id === pc.id)
  assert.deepEqual(Object.keys(d).sort(), [
    'created_at',
    'id',
    'kind',
    'label',
    'last_seen_at',
    'online',
    'platform',
    'require_approval',
    'status',
  ])
  assert.equal(d.kind, 'pc')
  assert.equal(d.label, 'Study Mac')
  assert.equal(d.online, true)
  assert.equal(d.require_approval, true)
  assert.ok(!r.raw.includes(pc.keys.signPub) && !r.raw.includes(pc.keys.agreePub), 'no public keys')
  assert.ok(!r.raw.includes(u.access) && !r.raw.includes(u.refresh), 'no tokens')
})

test('BE-55 account detail: unknown account or malformed id both 404; needs a session', async () => {
  assert.equal((await get(`/admin/api/accounts/${uid('a')}`)).status, 404)
  assert.equal((await get('/admin/api/accounts/x')).status, 404)
  assert.equal((await get("/admin/api/accounts/a_1'or'1")).status, 404)
  assert.equal((await adminCall(app, 'GET', `/admin/api/accounts/${uid('a')}`)).status, 401)
})

test('BE-55 audit records of an account: admin_audit and audit_events of this account merged in descending order, records of other accounts not mixed in', async () => {
  const u = await emailSignup(app, 'be55-events@example.com')
  const other = await emailSignup(app, 'be55-events-2@example.com')
  // registering and logging in write user.login themselves (user-audit-events.test.ts): clear it first, this test only looks at merging and ordering
  await dbQuery('DELETE FROM audit_events')
  await dbQuery(
    "INSERT INTO audit_events (account_id, event, at_ms) VALUES ($1, 'user.login', 10), ($2, 'user.login', 11)",
    [u.accountId, other.accountId],
  )
  await get(`/admin/api/accounts/${u.accountId}`)
  await get(`/admin/api/accounts/${other.accountId}`)
  const r = await get(`/admin/api/accounts/${u.accountId}/events`)
  assert.equal(r.status, 200)
  assert.deepEqual(
    r.body.items.map((x: any) => `${x.who}:${x.action}`),
    ['alice:account.viewed', 'user:user.login'],
  )
  assert.ok('at' in r.body.items[0] && 'device_id' in r.body.items[0])
  assert.equal(r.body.next_cursor, null)
})

// ---------- BE-55 change account ----------

test('BE-55 forced sign-out: all login sessions of the account revoked, devices untouched; records account.signed_out', async () => {
  const u = await emailSignup(app, 'be55-signout@example.com')
  const pc = await registerPc(app, u.access)
  assert.equal((await call(app, 'GET', '/v1/me', { token: u.access })).status, 200)
  const r = await send('POST', `/admin/api/accounts/${u.accountId}/sign-out`)
  assert.equal(r.status, 204)
  assert.equal((await call(app, 'GET', '/v1/me', { token: u.access })).status, 401)
  assert.equal((await call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: u.refresh } })).status, 401)
  assert.equal((await dbQuery('SELECT status FROM devices WHERE id = $1', [pc.id]))[0].status, 'active')
  const a = await auditOf('account.signed_out')
  assert.equal(a.length, 1)
  assert.equal(a[0].account_id, u.accountId)
  assert.equal((await send('POST', `/admin/api/accounts/${uid('a')}/sign-out`)).status, 404)
})

test('BE-55 remove device: goes through revokeDevice (device revoked, pairing revoked); a device of another account 404; records account.device_removed', async () => {
  const u = await emailSignup(app, 'be55-rmdev@example.com')
  const other = await emailSignup(app, 'be55-rmdev-2@example.com')
  const pc = await registerPc(app, u.access)
  const otherPc = await registerPc(app, other.access)
  assert.equal((await send('DELETE', `/admin/api/accounts/${u.accountId}/devices/${otherPc.id}`)).status, 404)
  const r = await send('DELETE', `/admin/api/accounts/${u.accountId}/devices/${pc.id}`)
  assert.equal(r.status, 204)
  assert.equal((await dbQuery('SELECT status FROM devices WHERE id = $1', [pc.id]))[0].status, 'revoked')
  const pairs = await dbQuery('SELECT status FROM pairings WHERE pc_device_id = $1', [pc.id])
  assert.ok(pairs.length > 0 && pairs.every((p: any) => p.status === 'revoked'))
  assert.equal((await dbQuery('SELECT status FROM devices WHERE id = $1', [otherPc.id]))[0].status, 'active')
  const a = await auditOf('account.device_removed')
  assert.equal(a.length, 1)
  assert.equal(a[0].account_id, u.accountId)
  assert.equal(a[0].device_id, pc.id)
  // removing an already removed one again: no error, and no new record
  assert.equal((await send('DELETE', `/admin/api/accounts/${u.accountId}/devices/${pc.id}`)).status, 204)
  assert.equal((await auditOf('account.device_removed')).length, 1)
})

test('BE-55 change limit: 1-50 or null (back to default 5); below the current count 422; visible in detail; records account.limits_changed', async () => {
  const u = await emailSignup(app, 'be55-limits@example.com')
  await registerPc(app, u.access)
  await registerPc(app, u.access)
  const patch = (body: unknown) => send('PATCH', `/admin/api/accounts/${u.accountId}/limits`, body)
  assert.equal((await patch({ pcs: 8, phones: null })).status, 204)
  assert.deepEqual((await get(`/admin/api/accounts/${u.accountId}`)).body.limits, { pcs: 8, phones: 5, custom: true })
  const a = await auditOf('account.limits_changed')
  assert.equal(a.length, 1)
  assert.deepEqual(a[0].detail, { pcs: 8, phones: null })
  for (const bad of [
    { pcs: 0, phones: 5 },
    { pcs: 51, phones: 5 },
    { pcs: '5', phones: 5 },
    { pcs: 5 },
    {},
    { pcs: 5, phones: 5, x: 1 },
  ])
    assert.equal((await patch(bad)).status, 400, JSON.stringify(bad))
  const tooSmall = await patch({ pcs: 1, phones: null })
  assert.equal(tooSmall.status, 422, 'already has 2 computers')
  assert.equal(tooSmall.body.error.code, 'limit_reached')
  assert.equal(tooSmall.body.pcs, 2, 'response carries the current count')
  assert.equal(typeof tooSmall.body.phones, 'number')
  assert.equal((await patch({ pcs: null, phones: null })).status, 204)
  assert.deepEqual((await get(`/admin/api/accounts/${u.accountId}`)).body.limits, { pcs: 5, phones: 5, custom: false })
  assert.equal(
    (await adminCall(app, 'PATCH', `/admin/api/accounts/${uid('a')}/limits`, { cookie, body: { pcs: 5, phones: 5 } }))
      .status,
    404,
  )
})

test('BE-55 after changing the limit the user side really uses it: 6 computers fit, the 7th gets 422; phones limited to 2, the 3rd gets 422; back to default is 5 again', async () => {
  const u = await emailSignup(app, 'be55-enforce@example.com')
  assert.equal((await send('PATCH', `/admin/api/accounts/${u.accountId}/limits`, { pcs: 6, phones: 2 })).status, 204)
  for (let i = 0; i < 6; i++) await registerPc(app, u.access, `Mac ${i}`)
  await assert.rejects(registerPc(app, u.access, '7th'), /422|limit_reached/)
  // registerPc above registered 1 phone with this login; log in again to add the 2nd, the 3rd gets 422 (one login can register only one phone)
  const second = await emailLogin(app, 'be55-enforce@example.com')
  await registerPhone(app, second.access, '2nd')
  const third = await emailLogin(app, 'be55-enforce@example.com')
  await assert.rejects(registerPhone(app, third.access, '3rd'), /422|limit_reached/)
  // other accounts are unaffected, default 5
  const v = await emailSignup(app, 'be55-enforce-b@example.com')
  for (let i = 0; i < 5; i++) await registerPc(app, v.access, `Mac ${i}`)
  await assert.rejects(registerPc(app, v.access, '6th'), /422|limit_reached/)
})

test('BE-55 delete on behalf of the user: confirm must equal the account id; same flow as the user deleting (devices removed, sessions revoked, account deleted); records kept; records account.deleted', async () => {
  const u = await emailSignup(app, 'be55-delete@example.com')
  const pc = await registerPc(app, u.access)
  await get(`/admin/api/accounts/${u.accountId}`)
  assert.equal((await send('POST', `/admin/api/accounts/${u.accountId}/delete`, { confirm: 'DELETE' })).status, 400)
  assert.equal((await send('POST', `/admin/api/accounts/${u.accountId}/delete`, {})).status, 400)
  const r = await send('POST', `/admin/api/accounts/${u.accountId}/delete`, { confirm: u.accountId })
  assert.equal(r.status, 204)
  assert.equal((await dbQuery('SELECT 1 FROM accounts WHERE id = $1', [u.accountId])).length, 0)
  assert.equal((await dbQuery('SELECT 1 FROM account_identities WHERE account_id = $1', [u.accountId])).length, 0)
  const dev = (await dbQuery('SELECT status, account_id FROM devices WHERE id = $1', [pc.id]))[0]
  assert.equal(dev.status, 'revoked')
  assert.equal(dev.account_id, null)
  assert.equal((await call(app, 'GET', '/v1/me', { token: u.access })).status, 401)
  const a = await auditOf('account.deleted')
  assert.equal(a.length, 1)
  assert.equal(a[0].account_id, u.accountId)
  assert.equal((await auditOf('account.viewed')).length, 1, 'earlier records are kept')
  assert.equal((await send('POST', `/admin/api/accounts/${u.accountId}/delete`, { confirm: u.accountId })).status, 404)
  // the same email can register again later (fully deleted)
  await dbQuery('TRUNCATE rate_counters') // sending codes to the same email is rate limited, unrelated here
  const again = await emailSignup(app, 'be55-delete@example.com')
  assert.notEqual(again.accountId, u.accountId)
})

test('BE-55 mutating endpoints all need X-PP-Admin and the Origin of this server', async () => {
  const u = await emailSignup(app, 'be55-csrf@example.com')
  for (const [m, url, body] of [
    ['POST', `/admin/api/accounts/${u.accountId}/sign-out`, undefined],
    ['PATCH', `/admin/api/accounts/${u.accountId}/limits`, { pcs: 6, phones: 6 }],
    ['POST', `/admin/api/accounts/${u.accountId}/delete`, { confirm: u.accountId }],
  ] as const) {
    const evil = await adminCall(app, m, url, { cookie, body, origin: 'https://evil.example' })
    assert.equal(evil.status, 403, url)
    assert.equal(evil.body.error.code, 'forbidden', url)
    assert.equal((await adminCall(app, m, url, { cookie, body, csrf: null })).status, 403, url)
  }
  assert.equal((await dbQuery('SELECT 1 FROM accounts WHERE id = $1', [u.accountId])).length, 1)
  assert.equal((await call(app, 'GET', '/v1/me', { token: u.access })).status, 200)
})

test('BE-55 finding accounts by email: the email does not go into the server log', async () => {
  const logs: string[] = []
  const logged = await makeAdminApp(clock, { logSink: (l: string) => logs.push(l) })
  try {
    await addAdmin('logcheck')
    const c = await adminLogin(logged, 'logcheck')
    await adminCall(logged, 'GET', `/admin/api/accounts?q=${encodeURIComponent('be55-secret-mail@example.com')}`, {
      cookie: c,
    })
    const all = logs.join('\n')
    assert.ok(!all.includes('be55-secret-mail'), 'email appeared in the log')
    assert.ok(!all.includes('be55-secret-mail%40'), 'encoded email appeared in the log')
  } finally {
    await logged.close()
  }
})

test('BE-55 change limit without a request body: 400, not 500', async () => {
  const u = await emailSignup(app, 'be55-nobody@example.com')
  const r = await app.inject({
    method: 'PATCH',
    url: `/admin/api/accounts/${u.accountId}/limits`,
    headers: { 'x-forwarded-proto': 'https', cookie, origin: 'https://admin.couchship.test', 'x-pp-admin': '1' },
  })
  assert.equal(r.statusCode, 400)
})
