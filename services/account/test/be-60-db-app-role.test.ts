// BE-60 (security review: least-privilege database access): the database identity the account service uses at runtime
// can only select/insert/update/delete on application tables.
// Migrations (create/alter tables) run as the PostgreSQL superuser; after they finish, src/db-app-role.ts creates the
// application role and grants privileges in one pass. In deploy/compose.yaml the account service connects as the
// application role; the superuser is only for migrations and pgBackRest.
// Test points:
//   1. The application role can read and modify application tables (privileges are checked even with WHERE false).
//   2. It cannot run DDL (create/alter/drop/truncate tables, create functions), cannot COPY ... PROGRAM or read server files, and cannot touch schema_migrations.
//   3. It is not a superuser and cannot create databases or roles.
//   4. Running again (the next deploy) does not fail and the password is replaced with a new one.
//   5. In compose the account service uses the application role and migrations use a different secrets volume; the account service's volume holds no superuser password.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { testEnv } from './helpers.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO = path.resolve(ROOT, '../..')
const ROLE = `pp_app_t${process.pid}`
let admin: pg.Pool
let app: pg.Pool
let password = randomBytes(16).toString('hex')

function urlFor(user: string, pw: string): string {
  const u = new URL(testEnv().DATABASE_URL as string)
  u.username = user
  u.password = pw
  return u.toString()
}

before(async () => {
  admin = new pg.Pool({ connectionString: testEnv().DATABASE_URL })
  const { ensureAppRole } = await import('../src/db-app-role.ts')
  await ensureAppRole(admin, ROLE, password)
  app = new pg.Pool({ connectionString: urlFor(ROLE, password), max: 1 })
})

after(async () => {
  await app?.end()
  await admin?.query(`DROP OWNED BY ${ROLE}`).catch(() => {})
  await admin?.query(`DROP ROLE IF EXISTS ${ROLE}`).catch(() => {})
  await admin?.end()
})

const denied = async (sql: string) => {
  await assert.rejects(app.query(sql), (e: Error & { code?: string }) => {
    assert.equal(e.code, '42501', `${sql} should be permission denied (42501), got ${e.code} ${e.message}`)
    return true
  })
}

test('BE-60 the runtime database role can read and modify application tables', async () => {
  await app.query('SELECT count(*) FROM accounts')
  await app.query('SELECT count(*) FROM devices')
  await app.query('UPDATE devices SET last_seen_ms = last_seen_ms WHERE false')
  await app.query('DELETE FROM rate_counters WHERE false')
  await app.query('INSERT INTO rate_counters SELECT * FROM rate_counters WHERE false')
})

test('BE-60 the runtime database role cannot run DDL, COPY PROGRAM, read server files, or touch the migration records', async () => {
  await denied('CREATE TABLE pp_probe_ddl (x int)')
  await denied('ALTER TABLE accounts ADD COLUMN pp_probe int')
  await denied('DROP TABLE rate_counters')
  await denied('TRUNCATE rate_counters')
  await denied('CREATE FUNCTION pp_probe() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$')
  await denied("COPY (SELECT 1) TO PROGRAM 'id'")
  await denied("SELECT pg_read_file('/etc/passwd')")
  await denied('SELECT * FROM schema_migrations')
})

test('BE-60 + BE-54 the runtime database role can only select and insert on the admin audit log admin_audit: update, delete and truncate are denied (src/admin/db-grants.sql is merged into db-app-role)', async () => {
  await app.query('SELECT count(*) FROM admin_audit')
  await app.query("INSERT INTO admin_audit (admin_name, action, at_ms) VALUES ('cli', 'admin.created', 1)")
  await denied('UPDATE admin_audit SET action = action WHERE false')
  await denied('DELETE FROM admin_audit WHERE false')
  await denied('TRUNCATE admin_audit')
  // Admin accounts and admin sessions keep full select/insert/update/delete
  await app.query('UPDATE admins SET failed_count = failed_count WHERE false')
  await app.query('DELETE FROM admin_sessions WHERE false')
})

test('BE-60 the runtime database role is not a superuser and cannot create databases or roles', async () => {
  const r = await admin.query(
    'SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls FROM pg_roles WHERE rolname = $1',
    [ROLE],
  )
  assert.deepEqual(r.rows[0], {
    rolsuper: false,
    rolcreatedb: false,
    rolcreaterole: false,
    rolreplication: false,
    rolbypassrls: false,
  })
  await denied('CREATE DATABASE pp_probe_db')
  await denied('CREATE ROLE pp_probe_role')
})

test('BE-60 running again does not fail and the password really changes: the stored password differs; the old password cannot connect on a password-authenticated database', async () => {
  const { ensureAppRole } = await import('../src/db-app-role.ts')
  const stored = async () =>
    (await admin.query<{ p: string }>('SELECT rolpassword AS p FROM pg_authid WHERE rolname = $1', [ROLE])).rows[0].p
  const beforePw = await stored()
  const old = password
  const next = randomBytes(16).toString('hex')
  await ensureAppRole(admin, ROLE, next)
  const afterPw = await stored()
  assert.ok(beforePw && afterPw, 'password stored')
  assert.notEqual(afterPw, beforePw, 'the password stored in pg_authid changed')
  assert.match(afterPw, /^SCRAM-SHA-256\$4096:/, 'a SCRAM verifier is stored')
  assert.ok(!afterPw.includes(next), 'the stored value is not plaintext')
  password = next
  // Later cases keep connecting with the new password (idle pool connections get closed and reconnect with it)
  await app.end()
  app = new pg.Pool({ connectionString: urlFor(ROLE, next), max: 1 })
  await app.query('SELECT count(*) FROM accounts')
  // The local selfcheck database is initdb -A trust (any password works); only a password-authenticated database (the deploy test setup) can test that the old password is rejected
  const methods = (
    await admin.query<{ m: string }>("SELECT DISTINCT auth_method AS m FROM pg_hba_file_rules WHERE type LIKE 'host%'")
  ).rows.map((r) => r.m)
  // Deploy test setup (PP_DB_AUTH_REQUIRED=1): every network connection requires a password, so this branch must run.
  // There, "connects with the new password" above also proves the client-side SCRAM verifier is correct
  if (process.env.PP_DB_AUTH_REQUIRED === '1') {
    assert.ok(
      methods.length > 0 && !methods.includes('trust'),
      `compose PostgreSQL must have no trust rule for network connections: ${methods.join(',')}`,
    )
  }
  if (methods.length > 0 && !methods.includes('trust')) {
    const stale = new pg.Client({ connectionString: urlFor(ROLE, old) })
    await assert.rejects(stale.connect(), (e: Error & { code?: string }) => {
      assert.equal(e.code, '28P01', `the old password should fail authentication (28P01), got ${e.code}`)
      return true
    })
    await stale.end().catch(() => {})
  } else {
    console.log('# This database uses trust auth; old-password rejection is tested in the deploy/test/run.sh setup (scram)')
  }
})

test('BE-60 the password is turned into a SCRAM verifier on the client: same format PostgreSQL stores, no plaintext inside, a different salt each time', async () => {
  const { scramVerifier } = await import('../src/db-app-role.ts')
  const v = scramVerifier('pp-scram-probe-password-1')
  assert.match(v, /^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/)
  assert.ok(!v.includes('pp-scram-probe-password-1'))
  assert.notEqual(scramVerifier('pp-scram-probe-password-1'), v, 'the salt is random')
  const salt = Buffer.alloc(16, 7)
  assert.equal(scramVerifier('x-pw-1234567890', salt), scramVerifier('x-pw-1234567890', salt), 'the same salt gives the same result')
})

test('BE-60 SCRAM known answer: the verifier PostgreSQL computes for a known password, recomputed on the client with its salt and iteration count, is identical', async () => {
  const { scramVerifier } = await import('../src/db-app-role.ts')
  const role = `pp_scram_kat_${process.pid}`
  const known = 'pp-scram-known-answer-1'
  try {
    await admin.query("SET password_encryption = 'scram-sha-256'")
    await admin.query(`CREATE ROLE ${role} PASSWORD '${known}'`)
    const pgv = (await admin.query<{ p: string }>('SELECT rolpassword AS p FROM pg_authid WHERE rolname = $1', [role]))
      .rows[0].p
    const m = pgv.match(/^SCRAM-SHA-256\$(\d+):([^$]+)\$/)
    assert.ok(m, `PostgreSQL did not store SCRAM: ${pgv.slice(0, 20)}`)
    assert.equal(scramVerifier(known, Buffer.from(m[2], 'base64'), Number(m[1])), pgv)
    assert.notEqual(scramVerifier(`${known}x`, Buffer.from(m[2], 'base64'), Number(m[1])), pgv, 'one different character gives a different result')
  } finally {
    await admin.query(`DROP ROLE IF EXISTS ${role}`)
  }
})

test('BE-60 the runtime database role can only connect to its own database and cannot create temporary tables', async () => {
  const other = new pg.Client({ connectionString: urlFor(ROLE, password).replace(/\/[^/?]+(\?|$)/, '/postgres$1') })
  await assert.rejects(other.connect(), (e: Error & { code?: string }) => {
    assert.equal(e.code, '42501', `connecting to the postgres database should be permission denied (42501), got ${e.code} ${e.message}`)
    return true
  })
  await other.end().catch(() => {})
  await denied('CREATE TEMP TABLE pp_probe_tmp (x int)')
})

test('BE-60 tables created after migration are usable by the application role without extra grants (default privileges)', async () => {
  const table = `pp_probe_new_${process.pid}`
  await admin.query(`CREATE TABLE ${table} (x int)`)
  try {
    await app.query(`INSERT INTO ${table} VALUES (1)`)
    assert.equal((await app.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 1)
    await app.query(`DELETE FROM ${table}`)
    await denied(`DROP TABLE ${table}`)
  } finally {
    await admin.query(`DROP TABLE ${table}`)
  }
})

test('BE-60 in compose the account service uses the application role and the superuser password is not in its volume', () => {
  const compose = readFileSync(path.join(REPO, 'deploy/compose.yaml'), 'utf8')
  const block = (name: string) => compose.match(new RegExp(`^ {2}${name}:\\n((?: {4}.*\\n|\\n)+)`, 'm'))?.[1] ?? ''
  assert.match(block('account'), /PP_DB_USER:\s*pp_app/)
  assert.match(block('account'), /PP_DB_PASSWORD_FILE:\s*postgres_app_password/)
  assert.match(block('account'), /secrets-account:\/run\/pp-secrets:ro/)
  assert.match(block('migrate'), /secrets-migrate:\/run\/pp-secrets:ro/)
  assert.match(block('migrate'), /db-app-role\.ts/)
  const gen = readFileSync(path.join(ROOT, 'scripts/gen-secrets.sh'), 'utf8')
  const pgLine = gen.split('\n').find((l) => /^put postgres_password /.test(l)) ?? ''
  assert.ok(pgLine, 'gen-secrets.sh has postgres_password')
  assert.doesNotMatch(pgLine, /\/out\/account/, 'the superuser password is not given to the account service')
})
