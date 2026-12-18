// The relay's periodic cleanup really deletes expired rows (the retention periods stated in the privacy policy).
//   alerts_sent: sent-alert records, deleted after 8 days (daily counts and alerts are kept about a week, src/app.ts sweep);
//   rate_counters: counters of registrations per IP and network, deleted once the window start is more than a day plus an hour old (per-IP registration counts are kept about a day).
// For both, create a "just expired" row and an "almost due" row: the expired one is deleted, the one not yet due stays.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { REGISTER_DAY_WINDOW_MS, type RelayApp } from '../src/app.ts'
import { Clock, dbQuery, makeRelay, resetDb } from './helpers.ts'

const HOUR = 3600 * 1000
const DAY = 24 * HOUR
const clock = new Clock(Date.UTC(2026, 10, 12, 9, 0, 0))
let app: RelayApp

before(async () => {
  await resetDb()
  app = await makeRelay(clock, { logSink: () => {} })
})
after(async () => {
  await app?.close()
})

test('LT1-RR1 periodic cleanup: alerts_sent deleted after 8 days, kept 1 minute short of 8 days; rate_counters deleted when the window is over 25 hours old, kept 1 minute short', async () => {
  const t = clock.now()
  await dbQuery('INSERT INTO alerts_sent (key, sent_at_ms) VALUES ($1, $2), ($3, $4)', [
    'lt1-alert-old',
    t - 8 * DAY - 60_000,
    'lt1-alert-new',
    t - 8 * DAY + 60_000,
  ])
  const keep = REGISTER_DAY_WINDOW_MS + HOUR
  await dbQuery('INSERT INTO rate_counters (key, window_start_ms, count) VALUES ($1, $2, 3), ($3, $4, 3)', [
    'ip-register:198.51.100.7',
    t - keep - 60_000,
    'net-register:198.51.100.0/24',
    t - keep + 60_000,
  ])
  await app.sweep()
  const alerts = (
    await dbQuery<{ key: string }>("SELECT key FROM alerts_sent WHERE key LIKE 'lt1-alert-%' ORDER BY key")
  ).map((r) => r.key)
  assert.deepEqual(alerts, ['lt1-alert-new'], 'alert records older than 8 days are deleted, newer ones kept')
  const counters = (
    await dbQuery<{ key: string }>(
      "SELECT key FROM rate_counters WHERE key IN ('ip-register:198.51.100.7', 'net-register:198.51.100.0/24')",
    )
  ).map((r) => r.key)
  assert.deepEqual(counters, ['net-register:198.51.100.0/24'], 'registration counters older than a day plus an hour are deleted, newer ones kept')
  // After another 2 minutes the remaining two rows are due as well
  clock.advance(2 * 60_000)
  await app.sweep()
  assert.equal((await dbQuery("SELECT 1 FROM alerts_sent WHERE key LIKE 'lt1-alert-%'")).length, 0)
  assert.equal((await dbQuery("SELECT 1 FROM rate_counters WHERE key = 'net-register:198.51.100.0/24'")).length, 0)
})
