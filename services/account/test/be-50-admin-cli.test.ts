// BE-50: create, reset, remove and list admins from the command line.
// Key points: the password is read only from the prompt (terminal) or stdin, a password in command arguments is always rejected; what the CLI does goes into admin_audit with actor 'cli'.
// The test really spawns a child process running src/admin/cli.ts and feeds the password on stdin (one per line when not a terminal).
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkPassword } from '../src/auth/password.ts'
import { resetAdmin } from './admin-helpers.ts'
import { dbQuery, testEnv } from './helpers.ts'

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'admin', 'cli.ts')
const PW = 'admin-pass-0123456'
const PW2 = 'another-pass-98765'

function run(args: string[], stdin = ''): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [CLI, ...args], {
      env: { PATH: process.env.PATH, DATABASE_URL: testEnv().DATABASE_URL },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    p.stdout.on('data', (d) => (out += d))
    p.stderr.on('data', (d) => (err += d))
    p.on('error', reject)
    p.on('close', (code) => resolve({ code: code ?? -1, out, err }))
    p.stdin.end(stdin)
  })
}

const admins = () => dbQuery('SELECT * FROM admins ORDER BY username')
const audit = () =>
  dbQuery('SELECT admin_name, action, account_id, device_id, detail, ip, at_ms FROM admin_audit ORDER BY id')

beforeEach(async () => {
  await resetAdmin()
})

test('BE-50 create: password entered twice on stdin, stored as a scrypt hash not plaintext; audit records cli / admin.created', async () => {
  const r = await run(['create', 'alice'], `${PW}\n${PW}\n`)
  assert.equal(r.code, 0, r.err)
  const rows = await admins()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].username, 'alice')
  assert.match(rows[0].id, /^adm_[a-f0-9]{24}$/)
  assert.match(rows[0].password_hash, /^scrypt\$/)
  assert.ok(!rows[0].password_hash.includes(PW))
  assert.ok(await checkPassword(PW, rows[0].password_hash))
  assert.equal(rows[0].failed_count, 0)
  assert.equal(rows[0].locked_until_ms, null)
  assert.ok(!r.out.includes(PW) && !r.err.includes(PW), 'the output must not contain the password')
  const a = await audit()
  assert.equal(a.length, 1)
  assert.equal(a[0].admin_name, 'cli')
  assert.equal(a[0].action, 'admin.created')
  assert.deepEqual(a[0].detail, { username: 'alice' })
  assert.equal(a[0].account_id, null)
  assert.ok(Math.abs(Number(a[0].at_ms) - Date.now()) < 60_000)
})

test('BE-50 password never in command arguments: --password and an extra argument are both rejected, no admin created', async () => {
  for (const args of [
    ['create', 'bob', '--password', PW],
    ['create', 'bob', `--password=${PW}`],
    ['create', 'bob', PW],
    ['reset-password', 'bob', PW],
  ]) {
    const r = await run(args, `${PW}\n${PW}\n`)
    assert.notEqual(r.code, 0, `${args.join(' ')} should fail`)
    assert.ok(!r.out.includes(PW) && !r.err.includes(PW), 'the error output does not echo the arguments either')
  }
  assert.equal((await admins()).length, 0)
  assert.equal((await audit()).length, 0)
})

test('BE-50 create: mismatched entries, under 12 or over 128 characters are all rejected', async () => {
  assert.notEqual((await run(['create', 'bob'], `${PW}\n${PW2}\n`)).code, 0, 'entries differ')
  assert.notEqual((await run(['create', 'bob'], `short-pw-11\nshort-pw-11\n`)).code, 0, '11 characters')
  const long = 'x'.repeat(129)
  assert.notEqual((await run(['create', 'bob'], `${long}\n${long}\n`)).code, 0, '129 characters')
  assert.notEqual((await run(['create', 'bob'], '')).code, 0, 'no input')
  assert.equal((await admins()).length, 0)
  // Exactly 12 characters is fine; counted by character (a Chinese character counts as one)
  const twelve = '密码密码密码密码密码密码' // zh-ok CJK counted per character
  assert.equal((await run(['create', 'bob'], `${twelve}\n${twelve}\n`)).code, 0)
  assert.ok(await checkPassword(twelve, (await admins())[0].password_hash))
})

test('BE-50 create: bad username format, reserved names (cli, user) and duplicates are rejected', async () => {
  for (const name of ['cli', 'user', 'CLI', 'Alice', 'a', 'has space', 'x'.repeat(33), '-dash', 'emoji😀']) {
    const r = await run(['create', name], `${PW}\n${PW}\n`)
    assert.notEqual(r.code, 0, `username ${JSON.stringify(name)} should be rejected`)
  }
  assert.equal((await admins()).length, 0)
  assert.equal((await run(['create', 'alice'], `${PW}\n${PW}\n`)).code, 0)
  const dup = await run(['create', 'alice'], `${PW2}\n${PW2}\n`)
  assert.notEqual(dup.code, 0)
  assert.ok(await checkPassword(PW, (await admins())[0].password_hash), 'a duplicate does not change the original password')
  assert.equal((await audit()).length, 1, 'failures are not recorded')
})

test('BE-50 reset-password: changes the password, invalidates all sessions of this admin, clears the lock; sessions of other admins untouched; records admin.password_reset', async () => {
  await run(['create', 'alice'], `${PW}\n${PW}\n`)
  await run(['create', 'carol'], `${PW}\n${PW}\n`)
  const [alice, carol] = await admins()
  const now = Date.now()
  await dbQuery(
    `INSERT INTO admin_sessions (token_hash, admin_id, created_at_ms, last_used_at_ms, expires_at_ms)
     VALUES ('h1', $1, $3, $3, $4), ('h2', $1, $3, $3, $4), ('h3', $2, $3, $3, $4)`,
    [alice.id, carol.id, now, now + 3600_000],
  )
  await dbQuery('UPDATE admins SET failed_count = 5, locked_until_ms = $2 WHERE id = $1', [alice.id, now + 900_000])

  const r = await run(['reset-password', 'alice'], `${PW2}\n${PW2}\n`)
  assert.equal(r.code, 0, r.err)
  const after = (await admins()).find((x: any) => x.username === 'alice')
  assert.ok(await checkPassword(PW2, after.password_hash))
  assert.ok(!(await checkPassword(PW, after.password_hash)))
  assert.equal(after.failed_count, 0)
  assert.equal(after.locked_until_ms, null)
  const sessions = await dbQuery('SELECT token_hash FROM admin_sessions ORDER BY token_hash')
  assert.deepEqual(
    sessions.map((s: any) => s.token_hash),
    ['h3'],
  )
  const last = (await audit()).at(-1)
  assert.equal(last.admin_name, 'cli')
  assert.equal(last.action, 'admin.password_reset')
  assert.deepEqual(last.detail, { username: 'alice' })

  assert.notEqual((await run(['reset-password', 'nobody'], `${PW2}\n${PW2}\n`)).code, 0, 'no such admin')
  assert.notEqual((await run(['reset-password', 'carol'], `${PW2}\n${PW}\n`)).code, 0, 'entries differ')
  assert.ok(await checkPassword(PW, (await admins()).find((x: any) => x.username === 'carol').password_hash))
})

test('BE-50 remove: deletes the admin and sessions; their earlier audit records remain with the username still visible; records admin.removed', async () => {
  await run(['create', 'alice'], `${PW}\n${PW}\n`)
  const [alice] = await admins()
  const now = Date.now()
  await dbQuery(
    `INSERT INTO admin_sessions (token_hash, admin_id, created_at_ms, last_used_at_ms, expires_at_ms) VALUES ('h1', $1, $2, $2, $3)`,
    [alice.id, now, now + 3600_000],
  )
  await dbQuery(`INSERT INTO admin_audit (admin_name, action, at_ms) VALUES ('alice', 'admin.login', $1)`, [now])
  const r = await run(['remove', 'alice'])
  assert.equal(r.code, 0, r.err)
  assert.equal((await admins()).length, 0)
  assert.equal((await dbQuery('SELECT * FROM admin_sessions')).length, 0)
  const a = await audit()
  assert.ok(
    a.some((x: any) => x.admin_name === 'alice' && x.action === 'admin.login'),
    'their own records are kept',
  )
  assert.equal(a.at(-1).action, 'admin.removed')
  assert.equal(a.at(-1).admin_name, 'cli')
  assert.deepEqual(a.at(-1).detail, { username: 'alice' })
  assert.notEqual((await run(['remove', 'alice'])).code, 0, 'already removed')
  assert.equal((await audit()).length, a.length)
})

test('BE-50 list: shows username, created time, last login, locked or not; prints no hash; read-only, not recorded', async () => {
  assert.equal((await run(['list'])).code, 0)
  await run(['create', 'alice'], `${PW}\n${PW}\n`)
  await run(['create', 'bob'], `${PW}\n${PW}\n`)
  const now = Date.now()
  await dbQuery("UPDATE admins SET locked_until_ms = $1 WHERE username = 'bob'", [now + 600_000])
  await dbQuery("UPDATE admins SET last_login_at_ms = $1 WHERE username = 'alice'", [now])
  const before = (await audit()).length
  const r = await run(['list'])
  assert.equal(r.code, 0, r.err)
  const lines = r.out.trim().split('\n')
  const aliceLine = lines.find((l) => l.startsWith('alice'))!
  const bobLine = lines.find((l) => l.startsWith('bob'))!
  assert.ok(aliceLine && bobLine, r.out)
  assert.match(aliceLine, /\d{4}-\d{2}-\d{2}/)
  assert.match(aliceLine, /\bno\b/, 'alice is not locked')
  assert.match(bobLine, /\byes\b/, 'bob is locked')
  assert.match(bobLine, /\bnever\b/, 'bob has never logged in')
  assert.ok(!r.out.includes('scrypt'))
  assert.equal((await audit()).length, before)
  // an expired lock shows as not locked
  await dbQuery("UPDATE admins SET locked_until_ms = $1 WHERE username = 'bob'", [now - 1])
  assert.match((await run(['list'])).out.split('\n').find((l) => l.startsWith('bob'))!, /\bno\b/)
})

test('BE-50 unknown command or missing username: prints usage, exits non-zero', async () => {
  for (const args of [[], ['frobnicate'], ['create'], ['remove'], ['list', 'extra']]) {
    const r = await run(args)
    assert.notEqual(r.code, 0, args.join(' '))
    assert.match(r.err, /couchship-admin/)
  }
})

test('BE-50 DATABASE_URL not set: error and exit', async () => {
  const r = await new Promise<{ code: number; err: string }>((resolve) => {
    const p = spawn(process.execPath, [CLI, 'list'], {
      env: { PATH: process.env.PATH },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let err = ''
    p.stderr.on('data', (d) => (err += d))
    p.on('close', (code) => resolve({ code: code ?? -1, err }))
    p.stdin.end()
  })
  assert.notEqual(r.code, 0)
  assert.match(r.err, /DATABASE_URL/)
})
