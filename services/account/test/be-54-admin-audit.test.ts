// BE-54: every admin action is recorded (who, when, which account, what), and the database account has no update or delete permission on this table.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { ADMIN_PW, addAdmin, adminCall, adminLogin, freshIp, makeAdminApp, resetAdmin } from './admin-helpers.ts'
import { Clock, dbQuery, type makeApp, resetDb, testEnv } from './helpers.ts'

const here = dirname(fileURLToPath(import.meta.url))
const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  await resetDb()
  app = await makeAdminApp(clock)
})
after(async () => {
  await app?.close()
})
beforeEach(async () => {
  await resetAdmin()
  await dbQuery('TRUNCATE rate_counters')
})

const audit = (cookie: string, query = '') => adminCall(app, 'GET', `/admin/api/audit${query}`, { cookie })
// insert in order (ids follow the order, so descending order lines up)
const insertAudit = async (rows: [string, string, string | null, number][]) => {
  for (const [who, action, account, at] of rows)
    await dbQuery('INSERT INTO admin_audit (admin_name, action, account_id, at_ms) VALUES ($1, $2, $3, $4)', [
      who,
      action,
      account,
      at,
    ])
}

test('BE-54 even the table owner cannot update, delete or truncate admin_audit (trigger)', async () => {
  await dbQuery("INSERT INTO admin_audit (admin_name, action, at_ms) VALUES ('alice', 'admin.login', 1)")
  await assert.rejects(dbQuery("UPDATE admin_audit SET admin_name = 'mallory'"), /admin_audit is append-only/)
  await assert.rejects(dbQuery('DELETE FROM admin_audit'), /admin_audit is append-only/)
  await assert.rejects(dbQuery('TRUNCATE admin_audit'), /admin_audit is append-only/)
  const rows = await dbQuery('SELECT admin_name FROM admin_audit')
  assert.deepEqual(
    rows.map((r: any) => r.admin_name),
    ['alice'],
  )
})

test('BE-54 runtime account granted per db-grants.sql: can SELECT and INSERT; UPDATE, DELETE and TRUNCATE are denied by the database on permissions', async () => {
  const role = `pp_app_test_${process.pid}`
  const sql = readFileSync(join(here, '..', 'src', 'admin', 'db-grants.sql'), 'utf8').replaceAll(
    ':"app_role"',
    `"${role}"`,
  )
  await dbQuery(`DROP ROLE IF EXISTS ${role}`)
  // with a password and permission to connect to this database: the compose PostgreSQL uses scram auth, and after migration db-app-role has revoked CONNECT from PUBLIC (runs in the deploy test)
  const pw = randomBytes(16).toString('hex')
  await dbQuery(`CREATE ROLE ${role} LOGIN PASSWORD '${pw}'`)
  const dbName = (await dbQuery<{ d: string }>('SELECT current_database() AS d'))[0].d
  await dbQuery(`GRANT CONNECT ON DATABASE "${dbName}" TO ${role}`)
  await dbQuery(`GRANT USAGE ON SCHEMA public TO ${role}`)
  const url = new URL(testEnv().DATABASE_URL!)
  url.username = role
  url.password = pw
  const appDb = new pg.Pool({ connectionString: url.toString() })
  try {
    await dbQuery(sql)
    await appDb.query("INSERT INTO admin_audit (admin_name, action, at_ms) VALUES ('alice', 'admin.login', 1)")
    assert.equal((await appDb.query('SELECT count(*)::int AS n FROM admin_audit')).rows[0].n, 1)
    for (const q of ["UPDATE admin_audit SET admin_name = 'x'", 'DELETE FROM admin_audit', 'TRUNCATE admin_audit'])
      await assert.rejects(appDb.query(q), (e: any) => e.code === '42501', `${q} should fail with insufficient privilege (42501)`)
    // the other two admin tables must still work
    await appDb.query("INSERT INTO admins (id, username, password_hash, created_at_ms) VALUES ('adm_x', 'zed', 'h', 1)")
    await appDb.query("UPDATE admins SET failed_count = 1 WHERE id = 'adm_x'")
    await appDb.query("DELETE FROM admins WHERE id = 'adm_x'")
  } finally {
    await appDb.end()
    await dbQuery(`DROP OWNED BY ${role}`)
    await dbQuery(`DROP ROLE IF EXISTS ${role}`)
  }
})

test('BE-54 each admin action is recorded once: who, when, what, IP (login, failed login, password change, logout)', async () => {
  await addAdmin('alice')
  const ip = freshIp()
  await adminCall(app, 'POST', '/admin/api/login', { body: { username: 'alice', password: 'wrong-password-1' }, ip })
  const c = await adminLogin(app, 'alice', ADMIN_PW, ip)
  clock.advance(1000)
  await adminCall(app, 'POST', '/admin/api/password', {
    cookie: c,
    ip,
    body: { old_password: ADMIN_PW, new_password: 'brand-new-password' },
  })
  clock.advance(1000)
  await adminCall(app, 'POST', '/admin/api/logout', { cookie: c, ip })
  const rows = await dbQuery(
    "SELECT admin_name, action, ip, at_ms FROM admin_audit WHERE admin_name = 'alice' ORDER BY id",
  )
  assert.deepEqual(
    rows.map((r: any) => r.action),
    ['admin.login_failed', 'admin.login', 'admin.password_changed', 'admin.logout'],
  )
  assert.ok(rows.every((r: any) => r.ip === ip))
  assert.equal(Number(rows[3].at_ms) - Number(rows[1].at_ms), 2000)
})

test('BE-54 GET /admin/api/audit: needs a session; descending order, 50 per page, cursor paging; all fields present', async () => {
  assert.equal((await adminCall(app, 'GET', '/admin/api/audit')).status, 401)
  await addAdmin('alice')
  await insertAudit(
    Array.from(
      { length: 120 },
      (_, i) =>
        ['bob', 'account.viewed', `a_${String(i).padStart(24, '0')}`, 1000 + i] as [string, string, string, number],
    ),
  )
  const c = await adminLogin(app, 'alice')
  const p1 = await audit(c)
  assert.equal(p1.status, 200)
  assert.equal(p1.body.items.length, 50)
  assert.equal(p1.body.items[0].action, 'admin.login', 'newest first (the login just made)')
  assert.equal(p1.body.items[1].account_id, `a_${'119'.padStart(24, '0')}`)
  const item = p1.body.items[1]
  for (const k of ['id', 'at', 'admin', 'action', 'account_id', 'device_id', 'detail', 'ip', 'account_exists'])
    assert.ok(k in item, `missing ${k}`)
  assert.equal(item.at, new Date(1119).toISOString())
  assert.equal(item.admin, 'bob')
  assert.equal(item.account_exists, false, 'account is gone (deleted)')
  assert.equal(typeof p1.body.next_cursor, 'string')
  const p2 = await audit(c, `?cursor=${p1.body.next_cursor}`)
  assert.equal(p2.body.items.length, 50)
  const p3 = await audit(c, `?cursor=${p2.body.next_cursor}`)
  // 120 rows + creating alice (cli) + login
  assert.equal(p3.body.items.length, 22)
  assert.equal(p3.body.next_cursor, null)
  assert.equal(p3.body.items.at(-1).action, 'admin.created')
  const ids = [...p1.body.items, ...p2.body.items, ...p3.body.items].map((x: any) => x.id)
  assert.equal(new Set(ids).size, 122, 'no duplicates, none missing')
})

test('BE-54 GET /admin/api/audit filters: admin= username or cli; action= one or several (comma separated)', async () => {
  await addAdmin('alice')
  await insertAudit([
    ['bob', 'account.disabled', null, 1],
    ['bob', 'account.enabled', null, 2],
    ['cli', 'admin.created', null, 3],
    ['carol', 'account.disabled', null, 4],
  ])
  const c = await adminLogin(app, 'alice')
  const by = async (q: string) => (await audit(c, q)).body.items.map((x: any) => `${x.admin}:${x.action}`)
  assert.deepEqual(await by('?admin=bob'), ['bob:account.enabled', 'bob:account.disabled'])
  assert.deepEqual(await by('?admin=cli'), ['cli:admin.created', 'cli:admin.created'], 'the inserted one and the one for creating alice')
  assert.deepEqual(await by('?action=account.disabled'), ['carol:account.disabled', 'bob:account.disabled'])
  assert.deepEqual(await by('?action=account.disabled,account.enabled&admin=bob'), [
    'bob:account.enabled',
    'bob:account.disabled',
  ])
  assert.deepEqual(await by('?admin=nobody'), [])
  for (const q of [
    '?action=drop table',
    '?action=account.nope',
    '?cursor=abc',
    '?cursor=-1',
    '?limit=10',
    `?admin=${'x'.repeat(65)}`,
  ])
    assert.equal((await audit(c, q)).status, 400, q)
})

test('BE-54 records whose account still exists have account_exists true (the page can open the detail)', async () => {
  await addAdmin('alice')
  await dbQuery("INSERT INTO accounts (id, created_at_ms) VALUES ('a_000000000000000000000001', 1)")
  await insertAudit([['bob', 'account.viewed', 'a_000000000000000000000001', 5]])
  const c = await adminLogin(app, 'alice')
  const item = (await audit(c, '?action=account.viewed')).body.items[0]
  assert.equal(item.account_exists, true)
})

test('BE-54 the admin has no endpoint that deletes or edits audit records', async () => {
  await addAdmin('alice')
  const c = await adminLogin(app, 'alice')
  for (const m of ['DELETE', 'PUT', 'PATCH', 'POST'])
    assert.equal(
      (await adminCall(app, m, '/admin/api/audit', { cookie: c, body: m === 'DELETE' ? undefined : {} })).status,
      404,
      m,
    )
})
