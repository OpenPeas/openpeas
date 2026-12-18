//   Minimum password length changed from 8 to 7: the earlier tests used only a 6-character short password and missed the boundary.
//   Removing the confirm check of account deletion: there was no test for "no confirm or a wrong one".
//   The computer-count check in the scan-into-account transaction changed from >= to >: there is a pre-check outside the transaction, so a single request cannot show it; the codes of two different computers must be scanned at the same time.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { Clock, call, dbQuery, emailLogin, makeApp, newPcOffer, phoneFor, registerPc, resetDb } from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  await resetDb()
  app = await makeApp(clock)
})
after(async () => {
  await app?.close()
})

test('LT1-M1 password length boundary: 7 gives too_short, exactly 8 passes (password/check and email/verify agree)', async () => {
  const seven = 'qz7#Kp2'
  const eight = 'qz7#Kp2x'
  const c7 = await call(app, 'POST', '/v1/auth/password/check', { body: { password: seven } })
  assert.equal(c7.status, 422)
  assert.equal(c7.body.reason, 'too_short')
  assert.equal((await call(app, 'POST', '/v1/auth/password/check', { body: { password: eight } })).status, 204)
  const email = 'lt1-m1@example.com'
  const start = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  const { lastEmailCode } = await import('./helpers.ts')
  const code = lastEmailCode(email)
  const v7 = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: start.body.challenge_id, code, password: seven },
  })
  assert.equal(v7.status, 422)
  assert.equal(v7.body.reason, 'too_short')
  const v8 = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: start.body.challenge_id, code, password: eight },
  })
  assert.equal(v8.status, 200, v8.raw)
})

test('LT1-M2 account deletion needs confirm to be exactly "DELETE": missing, lowercase or any other value gives 400, the account stays', async () => {
  const u = await emailLogin(app, 'lt1-m2@example.com')
  for (const body of [{}, { confirm: 'delete' }, { confirm: 'yes' }, { confirm: '' }]) {
    const r = await call(app, 'POST', '/v1/account/delete', { token: u.access, body })
    assert.equal(r.status, 400, `${JSON.stringify(body)} should be 400, actual ${r.status}`)
    assert.equal(r.body.error.code, 'invalid_request')
  }
  assert.equal((await dbQuery('SELECT 1 FROM accounts WHERE id = $1', [u.accountId])).length, 1, 'the account is still there')
  assert.equal((await call(app, 'GET', '/v1/me', { token: u.access })).status, 200, 'the session still works')
})

test('LT1-M3 with 4 computers already in the account, scanning the codes of two different computers at once: exactly one 200 and one 422 limit_reached, and exactly 5 in the end', async () => {
  const u = await emailLogin(app, 'lt1-m3@example.com')
  for (let i = 0; i < 4; i++) await registerPc(app, u.access, `lt1 computer ${i}`)
  const phone = await phoneFor(app, u.access)
  const a = await newPcOffer(app, 'lt1 fifth A')
  const b = await newPcOffer(app, 'lt1 fifth B')
  const [ra, rb] = await Promise.all([
    call(app, 'POST', `/v1/pc-offers/${a.offer.offer_id}/claim`, {
      token: u.access,
      body: { phone_device_id: phone.id },
    }),
    call(app, 'POST', `/v1/pc-offers/${b.offer.offer_id}/claim`, {
      token: u.access,
      body: { phone_device_id: phone.id },
    }),
  ])
  const codes = [ra.status, rb.status].sort()
  assert.deepEqual(codes, [200, 422], `actual ${ra.status} ${ra.raw} / ${rb.status} ${rb.raw}`)
  const loser = ra.status === 422 ? ra : rb
  assert.equal(loser.body.error.code, 'limit_reached')
  const n = await dbQuery<{ n: number }>(
    "SELECT count(*)::int AS n FROM devices WHERE account_id = $1 AND kind = 'pc' AND status = 'active'",
    [u.accountId],
  )
  assert.equal(n[0].n, 5)
})
