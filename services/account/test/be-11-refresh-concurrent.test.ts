// BE-11 extra: the same refresh token refreshed concurrently.
// After a refresh the old refresh token is void at once; reusing the old one voids the whole session chain (theft detection).
// A token arriving concurrently also counts as "reuse": two must not both get a new session (one token would split into two live sessions, so a stolen token and the real phone could both keep going).
// Server: at most one 200, the rest 401, no 500; afterwards nobody on this chain can renew.
// The phone side "send only one refresh at a time" is a separate matter, covered by the phone tests.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { Clock, call, emailLogin, emailSignup, makeApp, resetDb } from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  await resetDb()
  app = await makeApp(clock)
})
after(async () => {
  await app?.close()
})

const refresh = (token: string) => call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: token } })

for (const n of [2, 8]) {
  test(`BE-11 concurrency: the same refresh token sent ${n} times at once, at most one gets a new session, the rest 401, no 500`, async () => {
    const email = `be11-conc-${n}@example.com`
    await emailSignup(app, email)
    const login = await emailLogin(app, email)
    const res = await Promise.all(Array.from({ length: n }, () => refresh(login.refresh)))
    const codes = res.map((r) => r.status)
    assert.ok(
      codes.every((c) => c === 200 || c === 401),
      `only 200 or 401 allowed, got ${codes.join(',')}`,
    )
    const won = res.filter((r) => r.status === 200)
    assert.ok(won.length <= 1, `one token split into ${won.length} new sessions`)
    for (const r of res.filter((x) => x.status === 401)) assert.equal(r.body.error.code, 'unauthenticated')
    // Reusing the old token: always 401
    assert.equal((await refresh(login.refresh)).status, 401, 'reusing the old refresh token must be 401')
    // Someone "reused" it, the whole chain is void: the new refresh token that won the race cannot renew either
    if (won.length === 1) {
      assert.equal((await refresh(won[0].body.session.refresh_token)).status, 401, 'after the chain is void even the winner cannot renew')
      assert.equal(
        (await call(app, 'GET', '/v1/me', { token: won[0].body.session.access_token })).status,
        401,
        'after the chain is void the new session token cannot be used either',
      )
    }
  })
}

test('BE-11 concurrency: two different refresh tokens (two logins of one account) each refreshed concurrently do not affect each other', async () => {
  const email = 'be11-conc-two@example.com'
  await emailSignup(app, email)
  const a = await emailLogin(app, email)
  const b = await emailLogin(app, email)
  const [ra, rb] = await Promise.all([refresh(a.refresh), refresh(b.refresh)])
  assert.equal(ra.status, 200)
  assert.equal(rb.status, 200)
  assert.equal((await refresh(ra.body.session.refresh_token)).status, 200, 'refreshing the other session must not take this one down')
  assert.equal((await refresh(rb.body.session.refresh_token)).status, 200)
})
