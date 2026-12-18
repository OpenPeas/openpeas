// BE-02: code expiry, invalidation after wrong entries, and rate limiting of code sending.
// Semantics: a code is valid for 10 minutes; 5 wrong entries void a code and even the right code then fails; at most 5 sends per e-mail per hour, at least 60 seconds apart
// (under 60 seconds gives 429, Retry-After is the seconds still to wait); at most 20 per IP per hour.
// "5 per hour" counts codes actually sent: a request blocked by the 60-second gap sends no code and does not count toward the 5;
// a blocked request also does not restart the 60-second gap.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { Clock, call, emailSignup, lastEmailCode, makeApp, resetDb, TEST_PASSWORD, testEnv } from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  await resetDb()
  app = await makeApp(clock)
})
after(async () => {
  await app?.close()
})

const start = (email: string, ip?: string) =>
  call(app, 'POST', '/v1/auth/email/start', { body: { email }, ...(ip ? { headers: { 'x-forwarded-for': ip } } : {}) })
const verify = (id: string, code: string) =>
  call(app, 'POST', '/v1/auth/email/verify', { body: { challenge_id: id, code, password: TEST_PASSWORD } })
const mailsTo = (email: string) =>
  readFileSync(String(testEnv().EMAIL_OUTBOX), 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((m) => m.to === email).length
type Res = Awaited<ReturnType<typeof call>>
const tag = (r: Res) => `${r.status} ${r.body?.error?.code ?? ''}`.trim()

test('BE-02 a code is valid for 10 minutes: usable 1 second before, at 10 minutes it is 410 expired', async () => {
  const a = 'be02-ttl-a@example.com'
  const s1 = await start(a)
  assert.equal(s1.status, 202)
  assert.equal(Date.parse(s1.body.expires_at) - clock.now(), 10 * 60 * 1000, 'expires_at is 10 minutes later')
  const code1 = lastEmailCode(a)
  clock.advance(10 * 60 * 1000 - 1000)
  assert.equal((await verify(s1.body.challenge_id, code1)).status, 200, 'still usable at 9 min 59 s')

  const b = 'be02-ttl-b@example.com'
  const s2 = await start(b)
  const code2 = lastEmailCode(b)
  clock.advance(10 * 60 * 1000)
  assert.equal(tag(await verify(s2.body.challenge_id, code2)), '410 expired', 'void at a full 10 minutes')
})

test('BE-02 5 wrong entries void the code: the first 5 are 401 invalid_code, afterwards even the right code is 410 expired', async () => {
  const email = 'be02-five@example.com'
  const s = await start(email)
  const good = lastEmailCode(email)
  const wrong = good === '000000' ? '111111' : '000000'
  for (let i = 0; i < 5; i++)
    assert.equal(tag(await verify(s.body.challenge_id, wrong)), '401 invalid_code', `wrong attempt ${i + 1}`)
  assert.equal(tag(await verify(s.body.challenge_id, good)), '410 expired', 'the right code fails after it is void')
  assert.equal(tag(await verify(s.body.challenge_id, good)), '410 expired', 'still fails on a second try')
})

test('BE-02 after 4 wrong entries the right code still works (void at 5, not fewer)', async () => {
  const email = 'be02-four@example.com'
  const s = await start(email)
  const good = lastEmailCode(email)
  const wrong = good === '000000' ? '111111' : '000000'
  for (let i = 0; i < 4; i++) await verify(s.body.challenge_id, wrong)
  assert.equal((await verify(s.body.challenge_id, good)).status, 200)
})

test('BE-02 sends at least 60 seconds apart: under 60 s gives 429 with Retry-After = remaining seconds; at 60 s it can be sent again', async () => {
  const email = 'be02-gap@example.com'
  assert.equal((await start(email)).status, 202)
  const before = mailsTo(email)
  const r1 = await start(email)
  assert.equal(tag(r1), '429 rate_limited', 'immediately again')
  assert.equal(r1.headers['retry-after'], '60')
  clock.advance(45 * 1000)
  const r2 = await start(email)
  assert.equal(tag(r2), '429 rate_limited', 'after 45 s')
  assert.equal(r2.headers['retry-after'], '15')
  clock.advance(14 * 1000 + 500)
  const r3 = await start(email)
  assert.equal(tag(r3), '429 rate_limited', 'after 59.5 s')
  assert.equal(r3.headers['retry-after'], '1')
  assert.equal(mailsTo(email), before, 'blocked requests send no mail')
  clock.advance(500)
  assert.equal((await start(email)).status, 202, 'at 60 s')
  assert.equal(mailsTo(email), before + 1)
})

test('BE-02 other e-mail addresses are not affected by this address\'s 60-second gap', async () => {
  assert.equal((await start('be02-gap-x@example.com')).status, 202)
  assert.equal((await start('be02-gap-y@example.com')).status, 202)
})

test('BE-02 at most 5 sends per e-mail per hour; ones blocked by the 60 s gap do not count; sendable again after an hour', async () => {
  const email = 'be02-hour@example.com'
  assert.equal((await start(email)).status, 202, '1st')
  for (let i = 0; i < 3; i++) assert.equal(tag(await start(email)), '429 rate_limited', 'rapid repeats within 60 s are blocked')
  for (let n = 2; n <= 5; n++) {
    clock.advance(61 * 1000)
    assert.equal((await start(email)).status, 202, `send ${n} (earlier ones blocked by the 60 s gap do not count)`)
  }
  clock.advance(61 * 1000)
  const sixth = await start(email)
  assert.equal(tag(sixth), '429 rate_limited', '6th within an hour')
  // The 1st was 5×61=305 s ago, so the window has 3600-305=3295 s left
  assert.equal(sixth.headers['retry-after'], String(3600 - 5 * 61))
  assert.equal(mailsTo(email), 5, 'only 5 mails in total')
  clock.advance((3600 - 5 * 61) * 1000)
  assert.equal((await start(email)).status, 202, 'after an hour')
})

// Concurrency: send 60 at once (as in BE-05). Each request uses its own IP (203.0.113.x) so only the per-address limit applies,
// and the 20-per-hour IP limit does not block some first. With a small number the requests do not queue (with 10, each finished before the next began),
// so an implementation that "reads the last send time, then writes, without a lock" is not caught; with 60 it was caught in 3 runs out of 3.
test('BE-02 60 simultaneous email/start for one address: only 1 mail is sent, the rest are 429 with Retry-After 60', async () => {
  const email = 'be02-race@example.com'
  const results = await Promise.all(Array.from({ length: 60 }, (_, i) => start(email, `203.0.113.${i + 1}`)))
  const ok = results.filter((r) => r.status === 202)
  const limited = results.filter((r) => tag(r) === '429 rate_limited')
  assert.deepEqual(
    results.filter((r) => r.status !== 202 && tag(r) !== '429 rate_limited').map(tag),
    [],
    'must be 202 or 429',
  )
  assert.equal(ok.length, 1, `${ok.length} were sent, expected exactly 1`)
  assert.equal(limited.length, 59)
  for (const r of limited) assert.equal(r.headers['retry-after'], '60')
  assert.equal(mailsTo(email), 1, 'only 1 mail sent')
})

test('BE-02 a resend within 60 s: registered and unregistered addresses return the same (anti-enumeration)', async () => {
  const known = 'be02-enum-has@example.com'
  const unknown = 'be02-enum-none@example.com'
  await emailSignup(app, known)
  clock.advance(61 * 1000)
  assert.equal((await start(known)).status, 202)
  assert.equal((await start(unknown)).status, 202)
  const a = await start(known)
  const b = await start(unknown)
  assert.equal(tag(a), '429 rate_limited')
  const noReq = (body: Res['body']) => ({ ...body, error: { ...body.error, request_id: undefined } })
  assert.deepEqual(noReq(a.body), noReq(b.body), 'same body (request_id differs each time, not compared)')
  assert.equal(a.headers['retry-after'], b.headers['retry-after'])
  assert.deepEqual(Object.keys(a.headers).sort(), Object.keys(b.headers).sort(), 'same headers')
})

test('BE-02 at most 20 per IP per hour (other addresses count too): the 21st gets Retry-After 3600, still blocked at 59 minutes, recovers at 60; other IPs are unaffected', async () => {
  const ip = '192.0.2.77'
  // All 20 are sent at the same instant (clock still), the IP window starts here
  for (let i = 0; i < 20; i++) assert.equal((await start(`be02-ip-${i}@example.com`, ip)).status, 202, `send ${i + 1}`)
  const r = await start('be02-ip-20@example.com', ip)
  assert.equal(tag(r), '429 rate_limited', '21st')
  assert.equal(r.headers['retry-after'], '3600', 'window is 1 hour, a full hour left')
  assert.equal(mailsTo('be02-ip-20@example.com'), 0, 'blocked requests send no mail')
  assert.equal((await start('be02-ip-other@example.com', '192.0.2.78')).status, 202, 'another IP')
  clock.advance(59 * 60 * 1000)
  const r59 = await start('be02-ip-59m@example.com', ip)
  assert.equal(tag(r59), '429 rate_limited', 'still blocked at 59 minutes')
  assert.equal(r59.headers['retry-after'], '60', '1 minute left')
  assert.equal(mailsTo('be02-ip-59m@example.com'), 0)
  clock.advance(60 * 1000)
  assert.equal((await start('be02-ip-21@example.com', ip)).status, 202, 'at 60 minutes')
})

// A request blocked by the hourly cap must roll back entirely: it must not set "last send time" to the blocked moment, otherwise the 60 s gap restarts,
// requests within the next 60 s get the remaining gap seconds, and the gap would still block when the hourly window ends.
test('BE-02 after the 5-per-hour cap blocks, the 60 s gap does not restart: later requests still get the hourly-window Retry-After and can send when it ends', async () => {
  const email = 'be02-hour-noreset@example.com'
  const ip = '192.0.2.90' // its own IP; 12 requests below, so the 20-per-hour IP limit is not touched
  assert.equal((await start(email, ip)).status, 202, '1st')
  for (let n = 2; n <= 5; n++) {
    clock.advance(61 * 1000)
    assert.equal((await start(email, ip)).status, 202, `send ${n}`)
  }
  // The 1st was at t=0, the 5th at t=244 s; now t=305 s, 60 s past the 5th, so only the hourly cap blocks
  clock.advance(61 * 1000)
  let t = 5 * 61
  const sixth = await start(email, ip)
  assert.equal(tag(sixth), '429 rate_limited', 'the 6th is blocked by the hourly cap')
  assert.equal(sixth.headers['retry-after'], String(3600 - t))
  // 1 s, 30 s, 59 s, 60 s after being blocked (all still within the hour): still 429, Retry-After is the hourly window remainder, not a restarted 60 s gap
  for (const step of [1, 29, 29, 1]) {
    clock.advance(step * 1000)
    t += step
    const r = await start(email, ip)
    assert.equal(tag(r), '429 rate_limited', `${t - 5 * 61} s after being blocked`)
    assert.equal(r.headers['retry-after'], String(3600 - t), `${t - 5 * 61} s after being blocked: ${3600 - t} s left in the hourly window`)
  }
  // Blocked once more 1 s before the hourly window ends; at the end it must be sendable (if the blocked request restarted the 60 s gap this would still 429)
  clock.advance((3600 - t - 1) * 1000)
  t = 3599
  const last = await start(email, ip)
  assert.equal(tag(last), '429 rate_limited', '1 s before the hour')
  assert.equal(last.headers['retry-after'], '1')
  clock.advance(1000)
  assert.equal((await start(email, ip)).status, 202, 'sendable at a full hour, not blocked by a restarted 60 s gap')
  assert.equal(mailsTo(email), 6, '6 mails in total (5 in the first hour, 1 after it ends)')
})
