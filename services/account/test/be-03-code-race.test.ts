// BE-03: the code attempt counter cannot be bypassed under concurrency.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import pg from 'pg'
import { Clock, call, dbQuery, lastEmailCode, makeApp, resetDb, TEST_PASSWORD, testEnv } from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  await resetDb()
  app = await makeApp(clock)
})
after(async () => {
  await app?.close()
})

test('BE-03 20 wrong codes at once: exactly 5 are 401 invalid_code, the rest 410 expired; afterwards even the right code is 410', async () => {
  const email = 'be03@example.com'
  const start = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  assert.equal(start.status, 202)
  const id = start.body.challenge_id
  const good = lastEmailCode(email)
  const wrong = good === '000000' ? '111111' : '000000'

  const results = await Promise.all(
    Array.from({ length: 20 }, () =>
      call(app, 'POST', '/v1/auth/email/verify', { body: { challenge_id: id, code: wrong, password: TEST_PASSWORD } }),
    ),
  )
  const invalid = results.filter((r) => r.status === 401 && r.body?.error?.code === 'invalid_code').length
  const expiredCount = results.filter((r) => r.status === 410 && r.body?.error?.code === 'expired').length
  const others = results.filter(
    (r) =>
      !(r.status === 401 && r.body?.error?.code === 'invalid_code') &&
      !(r.status === 410 && r.body?.error?.code === 'expired'),
  )
  assert.deepEqual(
    others.map((r) => `${r.status} ${r.body?.error?.code}`),
    [],
    'must be 401 invalid_code or 410 expired',
  )
  assert.equal(invalid, 5, `${invalid} were judged wrong, expected exactly 5`)
  assert.equal(expiredCount, 15)

  const [row] = await dbQuery<{ attempts: number }>('SELECT attempts FROM email_challenges WHERE id = $1', [id])
  assert.equal(row.attempts, 5, `the database recorded ${row.attempts} wrong attempts, expected exactly 5`)

  const right = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: id, code: good, password: TEST_PASSWORD },
  })
  assert.equal(right.status, 410)
  assert.equal(right.body.error.code, 'expired')
})

// 19 wrong codes plus 1 right code sent together, with the right code at a different position in each round.
// Right code succeeds: the challenge is used up and the wrong-attempt count in the DB must be below 5 (after 5 it can no longer succeed); later wrong codes are not counted.
// Right code fails: it can only be 410 expired, exactly 5 wrong codes are judged wrong, the attempt count is exactly 5, and the challenge is not used.
for (const pos of [0, 10, 19]) {
  test(`BE-03 19 wrong codes plus 1 right code at once (right code at position ${pos + 1}): cannot sign up after 5 attempts, wrong attempts never exceed 5`, async () => {
    const email = `be03-mix-${pos}@example.com`
    const start = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
    assert.equal(start.status, 202)
    const id = start.body.challenge_id
    const good = lastEmailCode(email)
    const wrong = good === '000000' ? '111111' : '000000'

    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        call(app, 'POST', '/v1/auth/email/verify', {
          body: { challenge_id: id, code: i === pos ? good : wrong, password: TEST_PASSWORD },
        }),
      ),
    )
    const right = results[pos]
    const wrongs = results.filter((_, i) => i !== pos)
    const tag = (r: (typeof results)[number]) => `${r.status} ${r.body?.error?.code ?? ''}`.trim()
    const invalid = wrongs.filter((r) => tag(r) === '401 invalid_code').length
    const [row] = await dbQuery<{ attempts: number; consumed: boolean }>(
      'SELECT attempts, consumed FROM email_challenges WHERE id = $1',
      [id],
    )

    if (right.status === 200) {
      assert.equal(row.consumed, true)
      assert.ok(row.attempts < 5, `the right code signed up, but the database recorded ${row.attempts} wrong attempts (it must not succeed after 5)`)
      // Wrong codes that arrive before the challenge is used get invalid_code per 3.3; ones read after it is used take the pre-existing "challenge already used" branch (the check at the top of routes.ts).
      const bad = wrongs.map(tag).filter((t) => t !== '401 invalid_code' && t !== '401 unauthenticated')
      assert.deepEqual(bad, [], 'wrong codes can only be 401 invalid_code (or 401 unauthenticated for an already-used challenge)')
      assert.ok(invalid >= row.attempts)
    } else {
      assert.equal(tag(right), '410 expired', `when the right code fails it can only be 410 expired, got ${tag(right)}`)
      assert.equal(row.consumed, false)
      assert.equal(row.attempts, 5, `the database recorded ${row.attempts} wrong attempts, expected exactly 5`)
      assert.equal(invalid, 5, `${invalid} were judged wrong, expected exactly 5`)
      const bad = wrongs.map(tag).filter((t) => t !== '401 invalid_code' && t !== '410 expired')
      assert.deepEqual(bad, [], 'wrong codes can only be 401 invalid_code or 410 expired')
    }
  })
}

// Deterministically reproduce "a wrong code and the right code submitted together, the right code uses the challenge first": the test locks the row first so the wrong-code request reads it and stops at the update step,
// then the test marks the challenge used and commits, and the wrong-code request continues. It is "code incorrect": 401 invalid_code, no other code.
test('BE-03 wrong-code request reads the challenge, then the right code uses it first: the wrong code still gets 401 invalid_code and is not counted', async () => {
  const email = 'be03-lost@example.com'
  const start = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  assert.equal(start.status, 202)
  const id = start.body.challenge_id
  const good = lastEmailCode(email)
  const wrong = good === '000000' ? '111111' : '000000'

  const lock = new pg.Client({ connectionString: testEnv().DATABASE_URL })
  await lock.connect()
  try {
    await lock.query('BEGIN')
    await lock.query('SELECT id FROM email_challenges WHERE id = $1 FOR UPDATE', [id])
    const pending = call(app, 'POST', '/v1/auth/email/verify', {
      body: { challenge_id: id, code: wrong, password: TEST_PASSWORD },
    })
    // Wait for the wrong-code request to block on the UPDATE (meaning it has read the row and saw an unused challenge)
    let waiting = false
    for (let i = 0; i < 200 && !waiting; i++) {
      // This connection is in a transaction and pg_stat_activity takes one snapshot per transaction; clear it before each poll so the latest state is visible
      await lock.query('SELECT pg_stat_clear_snapshot()')
      const r = await lock.query(
        "SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'UPDATE email_challenges SET attempts%'",
      )
      waiting = (r.rowCount ?? 0) > 0
      if (!waiting) await new Promise((res) => setTimeout(res, 10))
    }
    assert.ok(waiting, 'the wrong-code request did not stop at the update step')
    await lock.query('UPDATE email_challenges SET consumed = true WHERE id = $1', [id])
    await lock.query('COMMIT')
    const r = await pending
    assert.equal(`${r.status} ${r.body?.error?.code}`, '401 invalid_code')
  } finally {
    await lock.end()
  }
  const [row] = await dbQuery<{ attempts: number }>('SELECT attempts FROM email_challenges WHERE id = $1', [id])
  assert.equal(row.attempts, 0, 'a wrong code after the challenge is used must not be counted')
})
