import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { addAdmin, adminCall, adminLogin, makeAdminApp, resetAdmin } from './admin-helpers.ts'
import {
  Clock,
  call,
  dbQuery,
  deviceRequest,
  emailLogin,
  emailSignup,
  makeIdToken,
  registerPc,
  resetDb,
} from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeAdminApp>>
let cookie: string

before(async () => {
  app = await makeAdminApp(clock, { loginMethods: ['apple', 'google', 'email'] })
})
after(async () => {
  await app?.close()
})
beforeEach(async () => {
  await resetDb()
  await resetAdmin()
  await addAdmin('alice')
  cookie = await adminLogin(app, 'alice')
})
const get = (url: string) => adminCall(app, 'GET', url, { cookie })
const find = async (q: string) => (await get(`/admin/api/accounts?q=${encodeURIComponent(q)}`)).body.items as any[]

test('LT1-AD1 two cookies with the same name (one real, one fake, in both orders) are not accepted: 401 (guards against cookie injection)', async () => {
  const real = cookie
  const fake = 'pp_admin=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
  assert.equal((await adminCall(app, 'GET', '/admin/api/me', { cookie: real })).status, 200, 'control: the real one alone gets in')
  for (const c of [`${real}; ${fake}`, `${fake}; ${real}`, `${real}; ${real}`]) {
    const r = await adminCall(app, 'GET', '/admin/api/me', { cookie: c })
    assert.equal(r.status, 401, `${c.replace(/=[^;]+/g, '=…')} should be 401, actual ${r.status}`)
  }
})

test('LT1-AD2 accounts made through Apple sign-in or an untrusted Google do not store the email: not found by that email, found by account id', async () => {
  const ap = makeIdToken('apple', { sub: 'apple-lt1-ad2', email: 'lt1-ad2-apple@example.com', email_verified: true })
  const a = await call(app, 'POST', '/v1/auth/apple', { body: { id_token: ap } })
  assert.equal(a.status, 200, a.raw)
  const g = makeIdToken('google', { sub: 'google-lt1-ad2', email: 'lt1-ad2@corp.example', email_verified: true })
  const b = await call(app, 'POST', '/v1/auth/google', { body: { id_token: g } })
  assert.equal(b.status, 200, b.raw)
  for (const [email, acct] of [
    ['lt1-ad2-apple@example.com', a.body.account.id],
    ['lt1-ad2@corp.example', b.body.account.id],
  ]) {
    assert.deepEqual(await find(email), [], `${email} must not be found by email`)
    const byId = await find(acct)
    assert.equal(byId.length, 1, `${acct} is found by id`)
    assert.equal(byId[0].id, acct)
  }
})

test('LT1-AD3 deleting on behalf of a user: if the audit record cannot be written everything rolls back, the account and devices stay (the record and the account deletion are in one transaction)', async () => {
  const u = await emailSignup(app, 'lt1-ad3@example.com')
  const pc = await registerPc(app, u.access, 'lt1 ad3')
  // Temporarily add a trigger in the test database so that the account.deleted record cannot be written (only in this test, dropped afterwards)
  await dbQuery(`CREATE OR REPLACE FUNCTION lt1_block_delete_audit() RETURNS trigger AS $$
    BEGIN IF NEW.action = 'account.deleted' THEN RAISE EXCEPTION 'lt1 blocked'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`)
  await dbQuery(
    'CREATE TRIGGER lt1_block_delete_audit BEFORE INSERT ON admin_audit FOR EACH ROW EXECUTE FUNCTION lt1_block_delete_audit()',
  )
  try {
    const r = await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/delete`, {
      cookie,
      body: { confirm: u.accountId },
    })
    assert.equal(r.status, 500, r.raw)
    assert.equal(
      (await dbQuery('SELECT 1 FROM accounts WHERE id = $1', [u.accountId])).length,
      1,
      'the record was not written, so the account must not be deleted',
    )
    assert.equal(
      (await dbQuery('SELECT status FROM devices WHERE id = $1', [pc.id]))[0].status,
      'active',
      'devices must not be removed',
    )
  } finally {
    await dbQuery('DROP TRIGGER IF EXISTS lt1_block_delete_audit ON admin_audit')
    await dbQuery('DROP FUNCTION IF EXISTS lt1_block_delete_audit()')
  }
  const ok = await adminCall(app, 'POST', `/admin/api/accounts/${u.accountId}/delete`, {
    cookie,
    body: { confirm: u.accountId },
  })
  assert.equal(ok.status, 204, 'deletion works as usual after the fault is removed')
})

test('LT1-AD4 admin removing a phone: other devices in the account get no login notice (removal is not a login)', async () => {
  const u = await emailLogin(app, 'lt1-ad4@example.com')
  const pc = await registerPc(app, u.access, 'lt1 ad4')
  const before = await deviceRequest(app, pc, 'GET', '/v1/notices?after=0')
  assert.equal(before.status, 200)
  const n0 = before.body.notices.length
  const phones = await dbQuery<{ id: string }>("SELECT id FROM devices WHERE account_id = $1 AND kind = 'phone'", [
    u.accountId,
  ])
  const r = await adminCall(app, 'DELETE', `/admin/api/accounts/${u.accountId}/devices/${phones[0].id}`, { cookie })
  assert.equal(r.status, 204, r.raw)
  const after2 = await deviceRequest(app, pc, 'GET', '/v1/notices?after=0')
  assert.equal(after2.body.notices.length, n0, 'no extra login notice should appear')
})
