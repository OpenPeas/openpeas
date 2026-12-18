// BE-05: rate limiting of wrong passwords.
// Semantics: after the 5th consecutive wrong password for one e-mail wait 1 minute, after the 6th wait 5 minutes, from the 7th every wrong one waits 15 minutes; a successful login resets;
// during the wait even the right password is not let through; at most 20 attempts per IP per minute (right or wrong); every concurrent request takes a quota slot before comparing.
// A 401 means the password was really compared (a blocked 429 does not compare), so the number of 401s shows "how many comparisons really happened".
import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { Clock, call, dbQuery, emailSignup, makeApp, resetDb, TEST_PASSWORD } from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>
let ipSeq = 0
// A new IP each time so the 20-per-minute IP limit does not interfere with the per-e-mail cases
const freshIp = () => {
  ipSeq++
  return `10.5.${Math.floor(ipSeq / 250)}.${(ipSeq % 250) + 1}`
}

before(async () => {
  await resetDb()
  app = await makeApp(clock)
})
after(async () => {
  await app?.close()
})
beforeEach(async () => {
  await dbQuery('TRUNCATE rate_counters')
})

const login = (email: string, password: string, ip = freshIp()) =>
  call(app, 'POST', '/v1/auth/email/login', { body: { email, password }, headers: { 'x-forwarded-for': ip } })

const reset = (r: { headers: Record<string, unknown> }) => Number(r.headers['ratelimit-reset'])

// Headers of a 429: RateLimit-Reset and Retry-After both present with the same value; no RateLimit-Limit or RateLimit-Remaining
function assert429Headers(r: Awaited<ReturnType<typeof login>>, what: string) {
  assert.equal(
    r.headers['retry-after'],
    r.headers['ratelimit-reset'],
    `${what}: Retry-After (${r.headers['retry-after']}) should equal RateLimit-Reset (${r.headers['ratelimit-reset']})`,
  )
  assert.equal(r.headers['ratelimit-limit'], undefined, `${what}: 429 must not carry RateLimit-Limit`)
  assert.equal(r.headers['ratelimit-remaining'], undefined, `${what}: 429 must not carry RateLimit-Remaining`)
}

function assertLocked(r: Awaited<ReturnType<typeof login>>, waitSec: number, what: string) {
  assert.equal(r.status, 429, `${what}: expected 429, got ${r.status}`)
  assert.equal(r.body.error.code, 'rate_limited')
  assert.equal(reset(r), waitSec, `${what}: RateLimit-Reset should be ${waitSec}, got ${r.headers['ratelimit-reset']}`)
  assert429Headers(r, what)
}

// Normally (200, 204, 401) no rate-limit headers at all
function assertNoRateHeaders(r: Awaited<ReturnType<typeof login>>, status: number, what: string) {
  assert.equal(r.status, status, `${what}: expected ${status}, got ${r.status}`)
  for (const h of ['ratelimit-limit', 'ratelimit-remaining', 'ratelimit-reset', 'retry-after'])
    assert.equal(r.headers[h], undefined, `${what}: must not carry ${h}, got ${r.headers[h]}`)
}

test('BE-05 5 consecutive wrong passwords for one e-mail wait 1 minute: first 5 are 401, the 6th is 429 (RateLimit-Reset 60), even the right password is not let through', async () => {
  const email = 'be05-a@example.com'
  await emailSignup(app, email)
  for (let i = 0; i < 5; i++) assert.equal((await login(email, `wrong-${i}-password`)).status, 401, `attempt ${i + 1}`)
  assertLocked(await login(email, 'wrong-x-password'), 60, 'trying again right after the 5th wrong one')
  assertLocked(await login(email, TEST_PASSWORD), 60, 'right password during the wait')
  clock.advance(30 * 1000)
  assertLocked(await login(email, TEST_PASSWORD), 30, 'after 30 seconds')
  clock.advance(30 * 1000)
  assert.equal((await login(email, TEST_PASSWORD)).status, 200, 'the right password logs in after a full 1 minute')
})

test('BE-05 escalating wait: the 6th wrong waits 5 minutes, from the 7th every one waits 15 minutes, the account is never locked permanently', async () => {
  const email = 'be05-b@example.com'
  await emailSignup(app, email)
  for (let i = 0; i < 5; i++) assert.equal((await login(email, `wrong-${i}-password`)).status, 401)
  clock.advance(60 * 1000)
  assert.equal((await login(email, 'wrong-6-password')).status, 401, 'after the 1 minute wait the 6th is compared as usual')
  assertLocked(await login(email, TEST_PASSWORD), 300, 'after the 6th wrong one')
  clock.advance(5 * 60 * 1000 - 1000)
  assertLocked(await login(email, TEST_PASSWORD), 1, '1 second short of 5 minutes')
  clock.advance(1000)
  assert.equal((await login(email, 'wrong-7-password')).status, 401)
  assertLocked(await login(email, TEST_PASSWORD), 900, 'after the 7th wrong one')
  for (let n = 8; n <= 10; n++) {
    clock.advance(15 * 60 * 1000)
    assert.equal((await login(email, `wrong-${n}-password`)).status, 401, `after a full 15 minutes attempt ${n} is compared as usual`)
    assertLocked(await login(email, TEST_PASSWORD), 900, `after wrong attempt ${n} it is still 15 minutes`)
  }
  clock.advance(15 * 60 * 1000)
  assert.equal((await login(email, TEST_PASSWORD)).status, 200, 'not locked permanently: logs in after the wait')
})

test('BE-05 a successful login resets: after 4 wrong ones and a successful login, 5 more wrong ones are needed before waiting', async () => {
  const email = 'be05-c@example.com'
  await emailSignup(app, email)
  for (let i = 0; i < 4; i++) assert.equal((await login(email, `wrong-${i}-password`)).status, 401)
  assert.equal((await login(email, TEST_PASSWORD)).status, 200)
  for (let i = 0; i < 5; i++)
    assert.equal((await login(email, `again-${i}-password`)).status, 401, `attempt ${i + 1} after reset`)
  assertLocked(await login(email, TEST_PASSWORD), 60, 'wrong 5 times again after the reset')
})

test('BE-05 a successful login resets: locked, then logged in after the wait, the next round starts again at 1 minute', async () => {
  const email = 'be05-d@example.com'
  await emailSignup(app, email)
  for (let i = 0; i < 5; i++) await login(email, `wrong-${i}-password`)
  clock.advance(60 * 1000)
  await login(email, 'wrong-6-password')
  clock.advance(5 * 60 * 1000)
  assert.equal((await login(email, TEST_PASSWORD)).status, 200)
  for (let i = 0; i < 5; i++) assert.equal((await login(email, `again-${i}-password`)).status, 401)
  assertLocked(await login(email, TEST_PASSWORD), 60, 'the first round after the reset is 1 minute, not 15')
})

test('BE-05 other e-mail addresses are unaffected; unregistered addresses are counted the same', async () => {
  const email = 'be05-e@example.com'
  await emailSignup(app, email)
  for (let i = 0; i < 5; i++) assert.equal((await login('be05-nobody@example.com', `wrong-${i}-password`)).status, 401)
  assertLocked(await login('be05-nobody@example.com', 'wrong-x-password'), 60, 'unregistered e-mail')
  assert.equal((await login(email, TEST_PASSWORD)).status, 200)
})

test('BE-05 at most 20 attempts per IP per minute: right or wrong both count, changing e-mail is blocked too; can retry after that minute', async () => {
  const ip = '10.5.200.1'
  const email = 'be05-ip@example.com'
  await emailSignup(app, email)
  for (let i = 0; i < 19; i++)
    assert.equal((await login(`be05-ip-${i}@example.com`, 'some-password-1', ip)).status, 401, `attempt ${i + 1}`)
  assert.equal((await login(email, TEST_PASSWORD, ip)).status, 200, 'the 20th (right) goes through as usual')
  const over = await login(email, TEST_PASSWORD, ip)
  assert.equal(over.status, 429, '21st: even the right password is blocked')
  assert.equal(over.body.error.code, 'rate_limited')
  assert429Headers(over, 'same IP 21st')
  assert.ok(
    reset(over) > 0 && reset(over) <= 60,
    `RateLimit-Reset should be 1 to 60 seconds, got ${over.headers['ratelimit-reset']}`,
  )
  assert.equal((await login(email, TEST_PASSWORD)).status, 200, 'another IP is unaffected')
  clock.advance(60 * 1000)
  assert.equal((await login(email, TEST_PASSWORD, ip)).status, 200, 'can retry after that minute')
})

test('BE-05 a request blocked by the IP does not count as a wrong attempt for that e-mail', async () => {
  const ip = '10.5.201.1'
  const email = 'be05-ipnocount@example.com'
  await emailSignup(app, email)
  for (let i = 0; i < 20; i++) await login(`be05-ipn-${i}@example.com`, 'some-password-1', ip)
  for (let i = 0; i < 3; i++) assert.equal((await login(email, 'wrong-password-1', ip)).status, 429)
  for (let i = 0; i < 5; i++)
    assert.equal((await login(email, `wrong-${i}-password`)).status, 401, `after switching IP attempt ${i + 1} should still be compared`)
})

test('BE-05 concurrency: 60 wrong passwords for one e-mail at once (each from a different IP), only 5 are really compared (401), the rest 429; afterwards the right password is 429 too', async () => {
  const email = 'be05-race@example.com'
  await emailSignup(app, email)
  const results = await Promise.all(Array.from({ length: 60 }, (_, i) => login(email, `wrong-${i}-password`)))
  const compared = results.filter((r) => r.status === 401).length
  const limited = results.filter((r) => r.status === 429).length
  assert.equal(compared, 5, `${compared} were really compared, expected exactly 5`)
  assert.equal(limited, 55)
  const [row] = await dbQuery<{ count: number }>("SELECT count FROM rate_counters WHERE key LIKE 'pwfail-email:%'")
  assert.equal(row?.count, 5, `the database recorded ${row?.count} consecutive wrong attempts, expected exactly 5`)
  assertLocked(await login(email, TEST_PASSWORD), 60, 'after the concurrent burst')
})

test('BE-05 concurrency: 60 from one IP at once (each for a different e-mail), only 20 are really compared, the rest 429', async () => {
  const ip = '10.5.202.1'
  const results = await Promise.all(
    Array.from({ length: 60 }, (_, i) => login(`be05-iprace-${i}@example.com`, 'some-password-1', ip)),
  )
  const compared = results.filter((r) => r.status === 401).length
  assert.equal(compared, 20, `${compared} were really compared, expected exactly 20`)
  assert.equal(results.filter((r) => r.status === 429).length, 40)
})

// ---------- old-password check when changing the password, same mechanism ----------

const change = (token: string, current: string, next = 'brand-new-password-1', ip = freshIp()) =>
  call(app, 'POST', '/v1/auth/password', {
    token,
    body: { current_password: current, new_password: next },
    headers: { 'x-forwarded-for': ip },
  })

test('BE-05 change password: 5 consecutive wrong old passwords wait 1 minute, even the right old password is not let through; can change after the wait', async () => {
  const email = 'be05-chg@example.com'
  const me = await emailSignup(app, email)
  for (let i = 0; i < 5; i++) {
    const r = await change(me.access, `wrong-${i}-password`)
    assert.equal(r.status, 401, `attempt ${i + 1}`)
    assert.equal(r.body.error.code, 'invalid_credentials')
  }
  assertLocked(await change(me.access, TEST_PASSWORD), 60, 'after 5 wrong old passwords on change-password')
  clock.advance(60 * 1000)
  assert.equal((await change(me.access, 'wrong-6-password')).status, 401)
  assertLocked(await change(me.access, TEST_PASSWORD), 300, 'after the 6th wrong one on change-password, wait 5 minutes')
  clock.advance(5 * 60 * 1000)
  assert.equal((await change(me.access, TEST_PASSWORD)).status, 204)
})

test('BE-05 change password concurrency: 30 wrong old passwords at once, only 5 are really compared', async () => {
  const me = await emailSignup(app, 'be05-chgrace@example.com')
  const results = await Promise.all(Array.from({ length: 30 }, (_, i) => change(me.access, `wrong-${i}-password`)))
  assert.equal(results.filter((r) => r.status === 401).length, 5)
  assert.equal(results.filter((r) => r.status === 429).length, 25)
})

test('BE-05 change password: at most 20 attempts per IP per minute', async () => {
  const ip = '10.5.203.1'
  const results: number[] = []
  for (let i = 0; i < 21; i++) {
    const me = await emailSignup(app, `be05-chgip-${i}@example.com`)
    results.push((await change(me.access, 'wrong-password-1', undefined, ip)).status)
  }
  assert.deepEqual(results.slice(0, 20), Array(20).fill(401))
  assert.equal(results[20], 429)
})

// ---------- change-password and login share the same e-mail and IP counters ----------

test('BE-05 shared e-mail counter: 3 wrong old passwords on change-password, then 2 more wrong logins from another phone with this e-mail are blocked, the right password is 429', async () => {
  const email = 'be05-share-a@example.com'
  const me = await emailSignup(app, email)
  for (let i = 0; i < 3; i++)
    assert.equal((await change(me.access, `wrong-${i}-password`)).status, 401, `change-password attempt ${i + 1}`)
  for (let i = 3; i < 5; i++)
    assert.equal((await login(email, `wrong-${i}-password`)).status, 401, `login continues the count at ${i + 1}`)
  assertLocked(await login(email, TEST_PASSWORD), 60, 'login after 3 wrong change-password plus 2 wrong logins')
  assertLocked(await change(me.access, TEST_PASSWORD), 60, 'change-password after 3 wrong change-password plus 2 wrong logins')
})

test('BE-05 shared e-mail counter (reverse): 3 wrong logins, then 2 more wrong old passwords on change-password are blocked, the right old password is 429', async () => {
  const email = 'be05-share-b@example.com'
  const me = await emailSignup(app, email)
  for (let i = 0; i < 3; i++)
    assert.equal((await login(email, `wrong-${i}-password`)).status, 401, `login attempt ${i + 1}`)
  for (let i = 3; i < 5; i++)
    assert.equal((await change(me.access, `wrong-${i}-password`)).status, 401, `change-password continues the count at ${i + 1}`)
  assertLocked(await change(me.access, TEST_PASSWORD), 60, 'change-password after 3 wrong logins plus 2 wrong change-password')
  assertLocked(await login(email, TEST_PASSWORD), 60, 'login after 3 wrong logins plus 2 wrong change-password')
})

test('BE-05 shared IP counter: from one IP 10 change-password tries and 10 login tries, the 21st (login) is blocked', async () => {
  const ip = '10.5.204.1'
  const email = 'be05-shareip-a@example.com'
  await emailSignup(app, email)
  for (let i = 0; i < 10; i++) {
    const me = await emailSignup(app, `be05-shareip-a-${i}@example.com`)
    assert.equal((await change(me.access, 'wrong-password-1', undefined, ip)).status, 401, `change-password attempt ${i + 1}`)
  }
  for (let i = 10; i < 20; i++)
    assert.equal(
      (await login(`be05-shareip-a-x${i}@example.com`, 'some-password-1', ip)).status,
      401,
      `login attempt ${i + 1}`,
    )
  const over = await login(email, TEST_PASSWORD, ip)
  assert.equal(over.status, 429, '21st: even the right password is blocked')
  assert429Headers(over, 'shared IP 21st')
})

test('BE-05 shared IP counter (reverse): from one IP 10 login tries and 10 change-password tries, the 21st (change-password) is blocked', async () => {
  const ip = '10.5.205.1'
  const me = await emailSignup(app, 'be05-shareip-b@example.com')
  for (let i = 0; i < 10; i++)
    assert.equal(
      (await login(`be05-shareip-b-x${i}@example.com`, 'some-password-1', ip)).status,
      401,
      `login attempt ${i + 1}`,
    )
  for (let i = 10; i < 20; i++) {
    const other = await emailSignup(app, `be05-shareip-b-${i}@example.com`)
    assert.equal((await change(other.access, 'wrong-password-1', undefined, ip)).status, 401, `change-password attempt ${i + 1}`)
  }
  const over = await change(me.access, TEST_PASSWORD, undefined, ip)
  assert.equal(over.status, 429, '21st: even the right old password is blocked')
  assert429Headers(over, 'shared IP 21st')
})

test('BE-05 a successful password change resets: after 4 wrong old passwords, changing with the right one succeeds, then 5 more wrong ones are needed to lock', async () => {
  const email = 'be05-chgclear@example.com'
  const next = 'be05-chgclear-new-password-1'
  const me = await emailSignup(app, email)
  for (let i = 0; i < 4; i++)
    assert.equal((await change(me.access, `wrong-${i}-password`)).status, 401, `attempt ${i + 1}`)
  assert.equal((await change(me.access, TEST_PASSWORD, next)).status, 204, 'the right old password changes it')
  for (let i = 0; i < 5; i++)
    assert.equal((await change(me.access, `again-${i}-password`)).status, 401, `attempt ${i + 1} after reset should still be compared`)
  assertLocked(await change(me.access, next), 60, 'wrong 5 times again after the reset')
  assertLocked(await login(email, next), 60, 'login with the same e-mail is blocked too')
})

// ---------- no rate-limit headers normally; the 15-minute tier one second short ----------

test('BE-05 no rate-limit headers normally: login 200 and 401, change-password 204 and 401 carry no RateLimit-* or Retry-After', async () => {
  const email = 'be05-headers@example.com'
  const next = 'be05-headers-new-password-1'
  const me = await emailSignup(app, email)
  assertNoRateHeaders(await login(email, 'wrong-0-password'), 401, 'login 401')
  assertNoRateHeaders(await login(email, TEST_PASSWORD), 200, 'login 200')
  assertNoRateHeaders(await change(me.access, 'wrong-1-password'), 401, 'change-password 401')
  assertNoRateHeaders(await change(me.access, TEST_PASSWORD, next), 204, 'change-password 204')
})

test('BE-05 the 15-minute tier one second short is still 429 (RateLimit-Reset 1), compared only when full', async () => {
  const email = 'be05-15min@example.com'
  await emailSignup(app, email)
  for (let i = 0; i < 5; i++) await login(email, `wrong-${i}-password`)
  clock.advance(60 * 1000)
  await login(email, 'wrong-5-password')
  clock.advance(5 * 60 * 1000)
  assert.equal((await login(email, 'wrong-6-password')).status, 401, 'the 7th is compared as usual')
  assertLocked(await login(email, TEST_PASSWORD), 900, 'after the 7th wrong one')
  clock.advance(15 * 60 * 1000 - 1000)
  assertLocked(await login(email, TEST_PASSWORD), 1, '1 second short of 15 minutes')
  clock.advance(1000)
  assert.equal((await login(email, TEST_PASSWORD)).status, 200, 'the right password logs in after a full 15 minutes')
})

// ---------- a successful "forgot password" also counts as a successful login and resets ----------

test('BE-05 forgot-password succeeds while locked: the new password logs in right away and the count restarts from zero', async () => {
  const email = 'be05-forgot@example.com'
  const fresh = 'be05-forgot-new-password-1'
  await emailSignup(app, email)
  for (let i = 0; i < 5; i++) await login(email, `wrong-${i}-password`)
  clock.advance(60 * 1000)
  for (let i = 5; i < 8; i++) {
    await login(email, `wrong-${i}-password`)
    clock.advance(15 * 60 * 1000)
  }
  await login(email, 'wrong-8-password')
  assertLocked(await login(email, TEST_PASSWORD), 900, 'after 9 wrong ones')
  await emailSignup(app, email, fresh) // for a registered e-mail, email/start + email/verify is a password reset
  assert.equal((await login(email, fresh)).status, 200, 'logs in with the new password right after forgot-password succeeds')
  for (let i = 0; i < 5; i++)
    assert.equal((await login(email, `again-${i}-password`)).status, 401, `attempt ${i + 1} after reset`)
  assertLocked(await login(email, fresh), 60, 'the first round after the reset is 1 minute')
})

test('BE-05 forgot-password succeeds while locked: changing the password with the new password is not blocked', async () => {
  const email = 'be05-forgot-chg@example.com'
  const fresh = 'be05-forgot-new-password-2'
  await emailSignup(app, email)
  clock.advance(60 * 1000) // two sends for one e-mail must be at least 60 s apart (BE-02); placed before the wrong attempts, so it is still locked when forgot-password runs
  for (let i = 0; i < 5; i++) await login(email, `wrong-${i}-password`)
  assertLocked(await login(email, TEST_PASSWORD), 60, 'after 5 wrong ones')
  const me = await emailSignup(app, email, fresh)
  assert.equal((await change(me.access, fresh)).status, 204, 'change the password using the just-set new password as the old one')
})
