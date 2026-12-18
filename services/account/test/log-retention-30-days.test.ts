// Server logs are deleted within 30 days (privacy policy "Server logs ... Deleted within 30 days"). See src/logs/daily-files.ts:
// with LOG_DIR set, logs are written per day (UTC) to account-YYYY-MM-DD.log, kept for LOG_RETENTION_DAYS days (default 30), and a whole file is deleted when due.
// Tested here with a fake clock: a file of a given day is deleted on the due day, deletion happens even when nothing is logged, only its own files are deleted, a wrong config refuses to start, and with a really started service request logs go to the file and not to stdout.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { configFromEnv } from '../src/config.ts'
import { LOG_RETENTION_DAYS_DEFAULT, openDailyLogFiles } from '../src/logs/daily-files.ts'
import { Clock, call, makeApp, testEnv } from './helpers.ts'

const DAY = 24 * 3600 * 1000
const dirs: string[] = []
const tmp = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'pp-logs-'))
  dirs.push(d)
  return d
}
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})
const files = (dir: string) => readdirSync(dir).sort()

test('log retention: the file of day D is kept until the end of day D+29 and deleted as soon as day D+30 begins (default 30 days)', () => {
  assert.equal(LOG_RETENTION_DAYS_DEFAULT, 30)
  const dir = tmp()
  let t = Date.parse('2026-11-01T00:00:00Z')
  const logs = openDailyLogFiles({ dir, retentionDays: 30, now: () => t })
  logs.write('first line of day one\n')
  t = Date.parse('2026-11-01T23:59:59Z')
  logs.write('last line of day one\n')
  assert.deepEqual(files(dir), ['account-2026-11-01.log'])
  assert.equal(readFileSync(path.join(dir, 'account-2026-11-01.log'), 'utf8'), 'first line of day one\nlast line of day one\n')
  // The last moment of day 30 (11-30 23:59:59): the oldest line in the 11-01 file is not yet 30 days old, so it is still there
  t = Date.parse('2026-11-30T23:59:59Z')
  logs.write('day 30\n')
  assert.deepEqual(logs.prune(), [])
  assert.deepEqual(files(dir), ['account-2026-11-01.log', 'account-2026-11-30.log'])
  // The start of day 31 (12-01): the oldest line in the 11-01 file has just reached 30 days, so it is deleted
  t = Date.parse('2026-12-01T00:00:00Z')
  logs.write('day 31\n')
  assert.deepEqual(files(dir), ['account-2026-11-30.log', 'account-2026-12-01.log'])
  logs.close()
})

test('log retention: even if no log arrives, files are still deleted when due (the hourly cleanup relies on prune)', () => {
  const dir = tmp()
  let t = Date.parse('2026-01-10T12:00:00Z')
  const logs = openDailyLogFiles({ dir, retentionDays: 30, now: () => t })
  logs.write('only this one line\n')
  t += 29 * DAY + 11 * 3600 * 1000 + 59 * 60 * 1000 // 02-08 23:59
  assert.deepEqual(logs.prune(), [])
  t += 60 * 1000 // 02-09 00:00
  assert.deepEqual(logs.prune(), ['account-2026-01-10.log'])
  assert.deepEqual(files(dir), [])
  logs.close()
})

test('log retention: after a restart, files already expired are removed at startup; only account-DATE.log is deleted, other files in the directory are untouched', () => {
  const dir = tmp()
  for (const name of [
    'account-2026-01-01.log',
    'account-2026-02-14.log',
    'account-2026-02-15.log',
    'notes.txt',
    'account-latest.log',
  ])
    writeFileSync(path.join(dir, name), 'x\n')
  const t = Date.parse('2026-03-16T08:00:00Z') // keep 30 days: those from 02-15 on stay, earlier ones are deleted
  const logs = openDailyLogFiles({ dir, retentionDays: 30, now: () => t })
  assert.deepEqual(files(dir), ['account-2026-02-15.log', 'account-2026-03-16.log', 'account-latest.log', 'notes.txt'])
  logs.close()
})

test('log retention: the number of days can be changed (with LOG_RETENTION_DAYS=7 day 8 deletes day 1)', () => {
  const dir = tmp()
  let t = Date.parse('2026-05-01T10:00:00Z')
  const logs = openDailyLogFiles({ dir, retentionDays: 7, now: () => t })
  logs.write('a\n')
  t = Date.parse('2026-05-07T23:00:00Z')
  assert.deepEqual(logs.prune(), [])
  t = Date.parse('2026-05-08T00:00:00Z')
  assert.deepEqual(logs.prune(), ['account-2026-05-01.log'])
  logs.close()
})

test('log retention: deployment config LOG_DIR, LOG_RETENTION_DAYS (30 days if unset; a wrong value refuses to start, the error names only the variable and the range)', () => {
  const base = { ...testEnv(), APP_ENV: 'test', RELAY_PUBLIC_URL: 'wss://relay.couchship.test/mqtt' }
  const c = configFromEnv(base)
  assert.equal(c.logDir, undefined)
  assert.equal(c.logRetentionDays, 30)
  const d = configFromEnv({ ...base, LOG_DIR: '/app/var/log', LOG_RETENTION_DAYS: '14' })
  assert.equal(d.logDir, '/app/var/log')
  assert.equal(d.logRetentionDays, 14)
  for (const bad of ['0', '366', '-1', '30d', '1.5'])
    assert.throws(() => configFromEnv({ ...base, LOG_RETENTION_DAYS: bad }), /LOG_RETENTION_DAYS must be an integer from 1 to 365/)
})

test('log retention: with LOG_DIR set the service starts, request logs (with the IP) go to the file of the day and not to stdout; after 30 days that file is deleted', async () => {
  const dir = tmp()
  const clock = new Clock()
  const out: string[] = []
  const realWrite = process.stdout.write.bind(process.stdout)
  // Stdout is recorded only during this stretch (the output of node:test itself takes another path and is unaffected)
  ;(process.stdout as any).write = (chunk: any, ...rest: any[]) => {
    out.push(String(chunk))
    return realWrite(chunk, ...rest)
  }
  let app: Awaited<ReturnType<typeof makeApp>> | undefined
  try {
    app = await makeApp(clock, { logDir: dir, logRetentionDays: 30 })
    const r = await call(app, 'GET', '/v1/server-config', { headers: { 'x-forwarded-for': '203.0.113.77' } })
    assert.equal(r.status, 200, r.raw)
    const day = new Date(clock.now()).toISOString().slice(0, 10)
    const first = path.join(dir, `account-${day}.log`)
    const text = readFileSync(first, 'utf8')
    assert.match(text, /"url":"\/v1\/server-config"/, 'the request log was written to the file of the day')
    assert.ok(!out.some((l) => l.includes('/v1/server-config')), 'the request log is not written to stdout')
    // Another request after 30 days: when a new day starts a new file, the expired one is deleted
    clock.advance(30 * DAY)
    assert.equal((await call(app, 'GET', '/v1/server-config')).status, 200)
    assert.equal(existsSync(first), false, 'the file from 30 days ago was deleted')
    assert.equal(files(dir).length, 1)
  } finally {
    ;(process.stdout as any).write = realWrite
    await app?.close()
  }
})
