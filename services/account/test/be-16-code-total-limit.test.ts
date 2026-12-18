// BE-16: total cap on code submissions.
// Semantics:
// - At most 30 code submissions per IP per hour: every email/verify counts (right code, wrong code, nonexistent challenge, unacceptable password, blocked ones),
//   from the 31st it is 429 rate_limited and Retry-After is the seconds left in this hour window; a blocked request does not touch the challenge and is not counted as a wrong entry.
// - Wrong submissions accumulated per e-mail: a fixed 24-hour window (counted from the first wrong one in the window), counting only wrong entries really recorded on a challenge;
//   from the 20th wrong one, for 24 hours email/start for this e-mail is 429, exactly the same as other per-e-mail send rate-limit 429s, Retry-After is the remaining seconds;
//   during these 24 hours the unused codes this e-mail holds also stop working (submitting any gives 410 expired, even the right code; an unacceptable password gets 422 first).
// - Does not affect email/login with a password.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import pg from 'pg'
import { keyedHash } from '../src/security/crypto.ts'
import {
  Clock,
  call,
  dbQuery,
  emailSignup,
  lastEmailCode,
  makeApp,
  resetDb,
  TEST_PASSWORD,
  testEnv,
  uid,
} from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  await resetDb()
  app = await makeApp(clock)
})
after(async () => {
  await app?.close()
})

// Each request gets a fresh unused IP by default (10.16.x.y), so that only the cap under test applies
let ipSeq = 0
const freshIp = () => {
  ipSeq += 1
  return `10.16.${Math.floor(ipSeq / 250)}.${(ipSeq % 250) + 1}`
}
const start = (email: string, ip = freshIp()) =>
  call(app, 'POST', '/v1/auth/email/start', { body: { email }, headers: { 'x-forwarded-for': ip } })
const verify = (id: string, code: string, ip = freshIp()) =>
  call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: id, code, password: TEST_PASSWORD },
    headers: { 'x-forwarded-for': ip },
  })
const login = (email: string, password: string) =>
  call(app, 'POST', '/v1/auth/email/login', { body: { email, password }, headers: { 'x-forwarded-for': freshIp() } })
const mailsTo = (email: string) =>
  readFileSync(String(testEnv().EMAIL_OUTBOX), 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((m) => m.to === email).length
type Res = Awaited<ReturnType<typeof call>>
const tag = (r: Res) => `${r.status} ${r.body?.error?.code ?? ''}`.trim()
const wrongOf = (code: string) => (code === '000000' ? '111111' : '000000')

// Send a code, returning challenge_id and the code. The clock is moved past the 60-second gap before sending.
const issue = async (email: string) => {
  clock.advance(61 * 1000)
  const s = await start(email)
  assert.equal(s.status, 202, `send a code to ${email}`)
  return { id: s.body.challenge_id as string, code: lastEmailCode(email) }
}
// Submit n wrong codes for this e-mail: each code is wrong 5 times (used up and void), fewer than 5 stay on the last code; returns the last code (it may still be alive)
const wrongTimes = async (email: string, n: number) => {
  let last = await issue(email)
  let used = 0
  for (let i = 0; i < n; i++) {
    if (used === 5) {
      last = await issue(email)
      used = 0
    }
    assert.equal(tag(await verify(last.id, wrongOf(last.code))), '401 invalid_code', `wrong submission ${i + 1}`)
    used += 1
  }
  return { ...last, left: 5 - used }
}

// ---------- at most 30 code submissions per IP per hour ----------

test('BE-16 30 code submissions per IP per hour (right, wrong and nonexistent challenges all count), the 31st is 429 with Retry-After; a blocked request does not touch the challenge', async () => {
  const ip = '192.0.2.160'
  // One right code (submitted right from this IP, counts as 1), one code for wrong submissions, the rest use nonexistent challenges
  const ok = await issue('be16-ip-ok@example.com')
  assert.equal((await verify(ok.id, ok.code, ip)).status, 200, '1st: right')
  const w = await issue('be16-ip-wrong@example.com')
  for (let i = 0; i < 5; i++)
    assert.equal(tag(await verify(w.id, wrongOf(w.code), ip)), '401 invalid_code', `${i + 2}th: wrong`)
  for (let n = 7; n <= 30; n++)
    assert.equal(tag(await verify(uid('c'), '123456', ip)), '401 unauthenticated', `${n}th: challenge does not exist`)

  // 31st: a brand-new right code submitted from this IP is blocked too
  const fresh = await issue('be16-ip-fresh@example.com')
  const r = await verify(fresh.id, fresh.code, ip)
  assert.equal(tag(r), '429 rate_limited', '31st')
  assert.equal(r.headers['retry-after'], String(3600 - 2 * 61), 'the hour window counts from the 1st submission, this many seconds left')
  // The blocked request did not touch the challenge: the same right code from another IP works
  assert.equal((await verify(fresh.id, fresh.code)).status, 200, 'the same code from another IP works')
  // Other IPs are unaffected
  assert.equal(tag(await verify(uid('c'), '123456', '192.0.2.161')), '401 unauthenticated', 'another IP')
})

test('BE-16 after an IP is blocked for submitting codes: still blocked at 59 minutes, recovers at a full hour', async () => {
  const ip = '192.0.2.170'
  for (let n = 1; n <= 30; n++) await verify(uid('c'), '123456', ip)
  assert.equal(tag(await verify(uid('c'), '123456', ip)), '429 rate_limited')
  clock.advance(59 * 60 * 1000)
  const r = await verify(uid('c'), '123456', ip)
  assert.equal(tag(r), '429 rate_limited', 'at 59 minutes')
  assert.equal(r.headers['retry-after'], '60')
  clock.advance(60 * 1000)
  assert.equal(tag(await verify(uid('c'), '123456', ip)), '401 unauthenticated', 'at a full hour')
})

// Concurrency: 60 at once (the same count as BE-02 and BE-05; with 10 the requests do not queue)
test('BE-16 concurrency: 60 code submissions from one IP at once, exactly 30 are accepted, the rest 429', async () => {
  const ip = '192.0.2.180'
  const results = await Promise.all(Array.from({ length: 60 }, () => verify(uid('c'), '123456', ip)))
  assert.deepEqual(
    results.filter((r) => tag(r) !== '401 unauthenticated' && tag(r) !== '429 rate_limited').map(tag),
    [],
    'must be 401 or 429',
  )
  const passed = results.filter((r) => r.status === 401).length
  assert.equal(passed, 30, `${passed} were accepted, expected exactly 30`)
})

// ---------- 20 wrong submissions accumulated per e-mail within a day ----------

test('BE-16 19 wrong submissions for one e-mail still allow sending codes; after the 20th wrong one email/start is 429, Retry-After is the 24-hour remainder, recovers when due', async () => {
  const email = 'be16-day@example.com'
  await wrongTimes(email, 19)
  clock.advance(61 * 1000)
  const s20 = await start(email)
  assert.equal(s20.status, 202, 'at 19 a code can still be sent')
  const c = { id: s20.body.challenge_id, code: lastEmailCode(email) }
  assert.equal(tag(await verify(c.id, wrongOf(c.code))), '401 invalid_code', 'the 20th wrong one still returns 401')
  const sent = mailsTo(email)

  // The 24-hour block counts from the 20th wrong submission; moved past the 60-second gap so other send rate limits do not block
  clock.advance(61 * 1000)
  const r = await start(email)
  assert.equal(tag(r), '429 rate_limited', 'sending a code after the 20th wrong one')
  assert.equal(r.headers['retry-after'], String(24 * 3600 - 61))
  clock.advance(2 * 3600 * 1000)
  const r2 = await start(email)
  assert.equal(tag(r2), '429 rate_limited', 'still blocked after the hourly window passes')
  assert.equal(r2.headers['retry-after'], String(24 * 3600 - 61 - 2 * 3600))
  clock.advance((24 * 3600 - 61 - 2 * 3600 - 1) * 1000)
  const r3 = await start(email)
  assert.equal(tag(r3), '429 rate_limited', '1 second short of 24 hours')
  assert.equal(r3.headers['retry-after'], '1')
  assert.equal(mailsTo(email), sent, 'no mail sent while blocked')
  clock.advance(1000)
  assert.equal((await start(email)).status, 202, 'a code can be sent at a full 24 hours')
})

test('BE-16 while this e-mail is blocked, the unused codes it holds cannot be used either: even the right code is 410 expired', async () => {
  const email = 'be16-live@example.com'
  // The first 15 use up 3 codes; the 4th code is wrong 4 times (1 more allowed), 19 in total
  const c4 = await wrongTimes(email, 19)
  assert.equal(c4.left, 1)
  const c5 = await issue(email)
  assert.equal(tag(await verify(c5.id, wrongOf(c5.code))), '401 invalid_code', '20th wrong one')
  assert.equal(tag(await verify(c4.id, c4.code)), '410 expired', 'an old code not yet used up does not work even if right')
  assert.equal(tag(await verify(c5.id, c5.code)), '410 expired', 'the code just submitted wrong does not work even if right')
  // Other e-mails are unaffected
  const other = await issue('be16-live-other@example.com')
  assert.equal((await verify(other.id, other.code)).status, 200, 'another e-mail')
})

// Order: the password is checked first, only an acceptable password leads to checking whether it is blocked (BE-16)
test('BE-16 while blocked, submitting a code with an unacceptable password first returns 422 weak_password, it is not a wrong entry and does not use up the code; with a fixed password the right code then returns 410 expired', async () => {
  const email = 'be16-blocked-weak@example.com'
  const c4 = await wrongTimes(email, 19)
  assert.equal(c4.left, 1)
  const c5 = await issue(email)
  assert.equal(tag(await verify(c5.id, wrongOf(c5.code))), '401 invalid_code', '20th wrong one, blocked')
  assert.equal((await codeFailCount(email)).count, 20)
  const weakVerify = (id: string, code: string) =>
    call(app, 'POST', '/v1/auth/email/verify', {
      body: { challenge_id: id, code, password: 'short' },
      headers: { 'x-forwarded-for': freshIp() },
    })
  const challenge = async (id: string) =>
    (
      await dbQuery<{ consumed: boolean; attempts: number }>(
        'SELECT consumed, attempts FROM email_challenges WHERE id = $1',
        [id],
      )
    )[0]
  const before = await challenge(c5.id)
  assert.equal(tag(await weakVerify(c5.id, c5.code)), '422 weak_password', 'while blocked: right code + unacceptable password')
  assert.equal(tag(await weakVerify(c5.id, wrongOf(c5.code))), '422 weak_password', 'while blocked: wrong code + unacceptable password')
  assert.deepEqual(await challenge(c5.id), before, 'the code was not used up, the wrong-attempt count did not rise')
  assert.equal((await codeFailCount(email)).count, 20, 'the accumulated wrong count did not rise')
  assert.equal(tag(await verify(c5.id, c5.code)), '410 expired', 'the right code after fixing the password')
  assert.equal((await challenge(c5.id)).consumed, false, 'the right code is still not used up (the password was not changed)')
})

test('BE-16 the 429 after being blocked by 20 wrong submissions is exactly the same as other per-e-mail send rate-limit 429s; registered and unregistered e-mails alike (anti-enumeration)', async () => {
  const known = 'be16-enum-has@example.com'
  const unknown = 'be16-enum-none@example.com'
  await emailSignup(app, known)
  await wrongTimes(known, 20)
  await wrongTimes(unknown, 20)
  // Move past the 5-sends-per-hour window so only the wrong-submission cap blocks
  clock.advance(3600 * 1000)
  // Control: an e-mail that merely sent twice within 60 seconds
  const gap = 'be16-enum-gap@example.com'
  clock.advance(61 * 1000)
  assert.equal((await start(gap)).status, 202)
  const a = await start(known)
  const b = await start(unknown)
  const g = await start(gap)
  for (const [name, r] of [
    ['registered', a],
    ['unregistered', b],
    ['60-second gap', g],
  ] as const)
    assert.equal(tag(r), '429 rate_limited', name)
  const noReq = (body: Res['body']) => ({ ...body, error: { ...body.error, request_id: undefined } })
  assert.deepEqual(noReq(a.body), noReq(g.body), 'registered, blocked: same response as the 60-second gap')
  assert.deepEqual(noReq(b.body), noReq(g.body), 'unregistered, blocked: same response as the 60-second gap')
  assert.deepEqual(Object.keys(a.headers).sort(), Object.keys(g.headers).sort(), 'same kinds of headers')
  assert.deepEqual(Object.keys(b.headers).sort(), Object.keys(g.headers).sort(), 'same kinds of headers')
  // The two e-mails were blocked a few minutes apart, so each Retry-After is its own remaining seconds and equality is not compared
  for (const r of [a, b])
    assert.ok(Number(r.headers['retry-after']) > 22 * 3600, 'Retry-After is the remaining seconds of the 24-hour block')
})

test('BE-16 a day is a fixed 24-hour window: after 19 the window passes and counting restarts, 20 wrong ones in the new window are needed to block', async () => {
  const email = 'be16-window@example.com'
  await wrongTimes(email, 19)
  clock.advance(24 * 3600 * 1000)
  await wrongTimes(email, 19)
  clock.advance(61 * 1000)
  const s = await start(email)
  assert.equal(s.status, 202, 'at 19 in the new window, not blocked')
  assert.equal(
    tag(await verify(s.body.challenge_id, wrongOf(lastEmailCode(email)))),
    '401 invalid_code',
    'the 20th in the new window',
  )
  clock.advance(3600 * 1000) // move past the 5-sends-per-hour window so only the wrong-submission cap blocks
  const r = await start(email)
  assert.equal(tag(r), '429 rate_limited', 'a full 20 in the new window blocks')
  assert.equal(r.headers['retry-after'], String(24 * 3600 - 3600), '24 hours counted from the 20th wrong submission in the new window')
})

test('BE-16 a blocked e-mail can still log in with a password (email/login is unaffected)', async () => {
  const email = 'be16-login@example.com'
  await emailSignup(app, email)
  await wrongTimes(email, 20)
  clock.advance(3600 * 1000) // move past the 5-sends-per-hour window so only the wrong-submission cap blocks
  assert.equal(tag(await start(email)), '429 rate_limited', 'sending codes is already blocked')
  assert.equal(tag(await login(email, 'not-the-password-1')), '401 invalid_credentials', 'a wrong password is still 401, not 429')
  assert.equal((await login(email, TEST_PASSWORD)).status, 200, 'the right password logs in')
})

// Concurrency: one e-mail has at most 5 live codes at once (at most 5 sends per hour), at most 25 real wrong submissions.
// 4 codes each wrong 5 times, 20 submitted at once, exactly reaching 20; if a single count is lost (read then write), the block is missed. The 5th code is kept to see whether the block held.
test('BE-16 concurrency: 4 codes for one e-mail submitted wrong 20 times at once, no count lost, blocked when done; the 5th code does not work even if right', async () => {
  const email = 'be16-race@example.com'
  const codes = []
  for (let i = 0; i < 4; i++) codes.push(await issue(email))
  const spare = await issue(email)
  const results = await Promise.all(
    codes.flatMap((c) => Array.from({ length: 5 }, () => verify(c.id, wrongOf(c.code)))),
  )
  assert.deepEqual([...new Set(results.map(tag))], ['401 invalid_code'], 'all 20 are real wrong submissions')
  assert.equal(tag(await verify(spare.id, spare.code)), '410 expired', 'once blocked the 5th code does not work even if right')
  clock.advance(61 * 1000)
  assert.equal(tag(await start(email)), '429 rate_limited', 'once blocked sending a code is 429')
})

// ---------- concurrency crossing 20 ----------
// The count reaches 19, then in the next hour 5 codes are sent in a row (all still alive), then 25 requests are submitted at once (each from a different IP):
// 24 wrong submissions (the first 4 codes 5 times each, the 5th code 4 times) plus 1 right submission of the 5th code.
// By the rules only 1 more wrong entry is recorded (the 20th, which blocks at once); all the others come after the block and are always 410 expired.

const codeFailCount = async (email: string) => {
  const key = `codefail-email:${keyedHash(String(testEnv().DATA_KEY), email)}`
  const [row] = await dbQuery<{ count: number }>('SELECT count FROM rate_counters WHERE key = $1', [key])
  return { key, count: row?.count ?? 0 }
}
// Register an e-mail, submit wrong 19 times slowly, move to the next hour and send 5 codes in a row
const nineteenAndFive = async (email: string) => {
  await emailSignup(app, email)
  await wrongTimes(email, 19)
  clock.advance(3600 * 1000)
  const codes = []
  for (let i = 0; i < 5; i++) codes.push(await issue(email))
  assert.equal((await codeFailCount(email)).count, 19, 'first counted up to 19')
  return codes
}
const wrongRequests = (codes: { id: string; code: string }[]) =>
  codes.flatMap((c, i) => Array.from({ length: i === 4 ? 4 : 5 }, () => () => verify(c.id, wrongOf(c.code))))

test('BE-16 concurrency crossing 20: count 19 with 5 codes in hand, 24 wrong submissions queued first and then the right code: only 1 more wrong entry is recorded, the rest 410, the right code 410 too', async () => {
  const email = 'be16-over-lock@example.com'
  const codes = await nineteenAndFive(email)
  const { key } = await codeFailCount(email)
  // The test first locks this e-mail\'s counter row, so the wrong submissions are all stuck in the DB, and submits the right code only once some request is waiting on the lock.
  // The real reason the right code queues behind is that the connection pool has only 10 connections (max: 10 in src/db.ts): 24 wrong submissions fill the pool first,
  // the right code cannot get a connection and only gets in after the wrong ones finish one by one, so it is always after the 20th wrong submission.
  // So this cannot tell whether the right-code path locks the counter row first (the right code never enters the DB at the same time as the wrong ones); it guards "after the block the right code is always 410".
  const lock = new pg.Client({ connectionString: testEnv().DATABASE_URL })
  await lock.connect()
  let wrongs: Res[]
  let right: Res
  try {
    await lock.query('BEGIN')
    await lock.query('SELECT 1 FROM rate_counters WHERE key = $1 FOR UPDATE', [key])
    const pendingWrongs = Promise.all(wrongRequests(codes).map((f) => f()))
    let waiting = 0
    for (let i = 0; i < 300 && waiting < 10; i++) {
      await lock.query('SELECT pg_stat_clear_snapshot()')
      const r = await lock.query(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()",
      )
      waiting = r.rows[0].n
      if (waiting < 10) await new Promise((res) => setTimeout(res, 10))
    }
    assert.ok(waiting >= 1, 'the wrong submissions are not stuck in the DB')
    const pendingRight = verify(codes[4].id, codes[4].code)
    await lock.query('COMMIT')
    ;[wrongs, right] = await Promise.all([pendingWrongs, pendingRight])
  } finally {
    await lock.end()
  }
  const { count } = await codeFailCount(email)
  assert.equal(count, 20, `the count reached ${count}, expected exactly 20`)
  assert.equal(wrongs.filter((r) => tag(r) === '401 invalid_code').length, 1, 'only the 20th wrong submission returns 401')
  assert.deepEqual(
    wrongs.map(tag).filter((t) => t !== '401 invalid_code' && t !== '410 expired'),
    [],
    'the other wrong submissions can only be 410',
  )
  assert.equal(wrongs.filter((r) => tag(r) === '410 expired').length, 23)
  assert.equal(tag(right), '410 expired', 'after the block the right code cannot be used either')
  const [ch] = await dbQuery<{ consumed: boolean }>('SELECT consumed FROM email_challenges WHERE id = $1', [
    codes[4].id,
  ])
  assert.equal(ch.consumed, false, 'the right code was not used up (the password was not changed)')
})

// The same scenario without locking, 25 sent at once. The count and the number of 401s are deterministic;
// if the right code lands before the 20th wrong one it was submitted before the block and 200 is also correct (the password was then changed before the block), so the right code is only required to be 200 or 410.
// "After the block the right code is always 410" is tested deterministically by the previous test.
test('BE-16 concurrency crossing 20: count 19 with 5 codes in hand, 25 requests at once: the count is exactly 20, only 1 is 401, the other wrong submissions 410', async () => {
  const email = 'be16-over-race@example.com'
  const codes = await nineteenAndFive(email)
  const all = await Promise.all([...wrongRequests(codes).map((f) => f()), verify(codes[4].id, codes[4].code)])
  const right = all.pop() as Res
  const { count } = await codeFailCount(email)
  assert.equal(count, 20, `the count reached ${count}, expected exactly 20`)
  assert.ok(['200', '410 expired'].includes(tag(right)), `right code is ${tag(right)}`)
  // The first 20 are wrong submissions for the first 4 codes, the last 4 for the 5th code
  const first4 = all.slice(0, 20).map(tag)
  const fifth = all.slice(20).map(tag)
  if (right.status === 410) {
    const [ch] = await dbQuery<{ consumed: boolean }>('SELECT consumed FROM email_challenges WHERE id = $1', [
      codes[4].id,
    ])
    assert.equal(ch.consumed, false)
    const tags = [...first4, ...fifth]
    assert.equal(tags.filter((t) => t === '401 invalid_code').length, 1, 'only the 20th wrong submission returns 401')
    assert.equal(tags.filter((t) => t === '410 expired').length, 23, 'all the other wrong submissions are 410')
  } else {
    // The right code used up the 5th code before the block: wrong submissions after that for the 5th code return 401 "challenge already used" and are not counted
    assert.deepEqual(
      fifth.filter((t) => !['401 invalid_code', '401 unauthenticated', '410 expired'].includes(t)),
      [],
    )
    assert.equal(
      first4.filter((t) => t === '401 invalid_code').length + fifth.filter((t) => t === '401 invalid_code').length >= 1,
      true,
    )
    assert.deepEqual(
      first4.filter((t) => t !== '401 invalid_code' && t !== '410 expired'),
      [],
      'wrong submissions of the first 4 codes can only be 401 or 410',
    )
    assert.ok(first4.filter((t) => t === '401 invalid_code').length <= 1, 'at most 1 of the first 4 codes is recorded')
  }
})
