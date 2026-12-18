// Privacy policy "Account status": the suspension note (the reason written by an admin) is kept until account deletion;
// "Admin console log": the admin log is kept permanently, and after deletion it holds only the random account id.
// On suspension the note is written into the append-only admin_audit.detail (src/admin/accounts.ts), and account deletion does not delete that table,
// so after deletion a note written by hand by an admin, possibly containing personal information, must not remain in any table.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { addAdmin, adminCall, adminLogin, makeAdminApp, resetAdmin } from './admin-helpers.ts'
import { Clock, call, dbQuery, emailSignup, resetDb } from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeAdminApp>>
let cookie: string
const NOTE = 'lt1 user email note-marker-7f3a asks for suspension'

before(async () => {
  await resetDb()
  await resetAdmin()
  app = await makeAdminApp(clock)
  await addAdmin('lt1note')
  cookie = await adminLogin(app, 'lt1note')
})
after(async () => {
  await app?.close()
})

test('LT1-N1 suspension note: after the account is deleted, the note cannot be found anywhere in the database', async () => {
  const u = await emailSignup(app, 'lt1-note@example.com')
  const d = await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/disable`, { cookie, body: { note: NOTE } })
  assert.equal(d.status, 204, d.raw)
  const e = await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/enable`, { cookie })
  assert.equal(e.status, 204, e.raw)
  clock.advance(1000)
  const login = await call(app, 'POST', '/v1/auth/email/login', {
    body: { email: 'lt1-note@example.com', password: 'pp-test-password-1' },
  })
  assert.equal(login.status, 200, login.raw)
  const del = await call(app, 'POST', '/v1/account/delete', {
    token: login.body.session.access_token,
    body: { confirm: 'DELETE' },
  })
  assert.equal(del.status, 204, del.raw)
  const tables = await dbQuery<{ table_name: string }>(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
  )
  const hits: string[] = []
  for (const { table_name } of tables) {
    const rows = await dbQuery(`SELECT * FROM "${table_name}"`)
    if (JSON.stringify(rows).includes('note-marker-7f3a')) hits.push(table_name)
  }
  assert.deepEqual(hits, [], `the note remains after deletion: ${hits.join(', ')}`)
})
