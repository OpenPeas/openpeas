// BE-62: actual behavior of the scheduled backup loop (deploy/postgres/pp-backup-loop.sh). No docker: a fake pgbackrest
// (records how it was called and keeps a fake backup list), a fake clock (a file) and a fake sleep (advances the clock);
// the loop really runs dozens of rounds.
// Test points (the worst-case "how long until data disappears from backups" reasoning depends on these, see deploy/postgres/pp-retention-check.sh):
//   1. Every round runs expire first (before the full backup), and once more after a full backup.
//   2. A full backup triggers every F hours (the round at least F hours after the last full backup started); with no full backup the first round makes one; right after a restore (pp-restored) it also makes one immediately.
//   3. Each round sleeps C seconds; a round that errored sleeps 300 seconds.
//   4. The status file records the last successful full backup and expire times (the account service derives metrics and alerts from it); while full backups keep failing the last successful full backup stays unchanged.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const LOOP = path.resolve(ROOT, '../../deploy/postgres/pp-backup-loop.sh')
const T0 = 1_000_000

const FAKE_PGBACKREST = `#!/bin/sh
T=$(dirname "$0")
now=$(cat "$T/clock")
case "$*" in
  *"--output=json info"*)
    printf '[{"backup":['
    first=1
    while read -r s e; do [ $first = 1 ] || printf ','; first=0; printf '{"type":"full","timestamp":{"start":%s,"stop":%s}}' "$s" "$e"; done < "$T/backups"
    printf ']}]\\n' ;;
  *"--type=full backup"*)
    if [ -f "$T/fail-full" ]; then echo "full-failed $now" >> "$T/log"; exit 1; fi
    echo "full $now" >> "$T/log"; echo "$now $now" >> "$T/backups" ;;
  *expire*)
    if [ -f "$T/fail-expire" ]; then echo "expire-failed $now" >> "$T/log"; exit 1; fi
    echo "expire $now" >> "$T/log" ;;
  *stanza-create*) echo "stanza $now" >> "$T/log" ;;
esac
`
const FAKE_SLEEP = `#!/bin/sh
T=$(dirname "$0")
echo "sleep $1" >> "$T/log"
echo $(( $(cat "$T/clock") + $1 )) > "$T/clock"
`

// Remove the temp directory when done
const made: string[] = []
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true })
})

function setup(opts: { failFull?: boolean; failExpire?: boolean; restored?: boolean; existingFullAt?: number } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pp-backup-loop-'))
  made.push(dir)
  writeFileSync(path.join(dir, 'pgbackrest'), FAKE_PGBACKREST)
  writeFileSync(path.join(dir, 'fake-sleep'), FAKE_SLEEP)
  chmodSync(path.join(dir, 'pgbackrest'), 0o755)
  chmodSync(path.join(dir, 'fake-sleep'), 0o755)
  writeFileSync(path.join(dir, 'clock'), String(T0))
  writeFileSync(path.join(dir, 'log'), '')
  writeFileSync(path.join(dir, 'backups'), opts.existingFullAt ? `${opts.existingFullAt} ${opts.existingFullAt}\n` : '')
  mkdirSync(path.join(dir, 'status'))
  mkdirSync(path.join(dir, 'pgdata'))
  if (opts.failFull) writeFileSync(path.join(dir, 'fail-full'), '')
  if (opts.failExpire) writeFileSync(path.join(dir, 'fail-expire'), '')
  if (opts.restored) writeFileSync(path.join(dir, 'pgdata', 'pp-restored'), '')
  return dir
}

function run(dir: string, env: { F: number; C: number; rounds: number }) {
  const r = spawnSync('sh', [LOOP], {
    env: {
      PATH: process.env.PATH,
      PP_PGBACKREST: path.join(dir, 'pgbackrest'),
      PP_CLOCK_CMD: `cat ${path.join(dir, 'clock')}`,
      PP_SLEEP_CMD: path.join(dir, 'fake-sleep'),
      PP_LOOP_ROUNDS: String(env.rounds),
      PP_SKIP_READY: '1',
      PP_BACKUP_STATUS_FILE: path.join(dir, 'status', 'status.json'),
      PP_BACKUP_FULL_EVERY_HOURS: String(env.F),
      PP_BACKUP_CHECK_SEC: String(env.C),
      PGDATA: path.join(dir, 'pgdata'),
    },
    encoding: 'utf8',
    timeout: 60_000,
  })
  assert.equal(r.status, 0, r.stderr)
  // Split by sleep into rounds: each round is the calls before a sleep
  const lines = readFileSync(path.join(dir, 'log'), 'utf8').trim().split('\n')
  assert.equal(lines.shift()?.split(' ')[0], 'stanza', 'stanza is created first')
  const rounds: { events: string[]; at: number[]; sleep: number }[] = []
  let cur: { events: string[]; at: number[] } = { events: [], at: [] }
  for (const l of lines) {
    const [what, n] = l.split(' ')
    if (what === 'sleep') {
      rounds.push({ ...cur, sleep: Number(n) })
      cur = { events: [], at: [] }
    } else {
      cur.events.push(what)
      cur.at.push(Number(n))
    }
  }
  const status = JSON.parse(readFileSync(path.join(dir, 'status', 'status.json'), 'utf8'))
  return { rounds, status }
}

test('BE-62 scheduled backup loop: expire first each round, full backup every F hours, expire again after a full backup, sleep C seconds each round', () => {
  if (spawnSync('jq', ['--version']).status !== 0) assert.fail('jq is required (the loop uses it to read pgbackrest JSON)')
  const dir = setup()
  const { rounds, status } = run(dir, { F: 19, C: 3600, rounds: 45 })
  assert.equal(rounds.length, 45)
  const fullRounds: number[] = []
  rounds.forEach((r, i) => {
    assert.equal(r.events[0], 'expire', `round ${i + 1} must expire first`)
    if (r.events.includes('full')) {
      fullRounds.push(i + 1)
      assert.deepEqual(r.events, ['expire', 'full', 'expire'], `round ${i + 1}: expire, then full, then expire`)
    } else {
      assert.deepEqual(r.events, ['expire'], `round ${i + 1} only expires`)
    }
    assert.equal(r.sleep, 3600, `round ${i + 1} sleeps C seconds`)
  })
  // Round 1 makes a full backup since none exists; after that, the round at least 19 hours after the last full backup starts makes one: rounds 20 and 39
  assert.deepEqual(fullRounds, [1, 20, 39])
  assert.equal(status.last_full_ok, T0 + 38 * 3600, 'the status file records the last successful full backup')
  assert.equal(status.last_expire_ok, T0 + 44 * 3600, 'the status file records the last expire')
})

test('BE-62 scheduled backup loop: with a 30-minute check interval, full backups still trigger every 19 hours and each round sleeps 1800 seconds', () => {
  const dir = setup()
  const { rounds } = run(dir, { F: 19, C: 1800, rounds: 80 })
  const fullRounds = rounds.flatMap((r, i) => (r.events.includes('full') ? [i + 1] : []))
  assert.deepEqual(fullRounds, [1, 39, 77], '19 hours = 38 half-hours')
  for (const r of rounds) {
    assert.equal(r.sleep, 1800)
    assert.equal(r.events[0], 'expire')
  }
})

test('BE-62 scheduled backup loop: right after a restore (pp-restored) a full backup runs immediately and the marker is removed afterwards', () => {
  const dir = setup({ restored: true, existingFullAt: T0 - 60 })
  const { rounds } = run(dir, { F: 19, C: 3600, rounds: 3 })
  assert.deepEqual(rounds[0].events, ['expire', 'full', 'expire'], 'even though a full backup ran 1 minute ago, one must run right after a restore')
  assert.deepEqual(rounds[1].events, ['expire'])
  assert.ok(!existsSync(path.join(dir, 'pgdata', 'pp-restored')), 'the marker is removed afterwards')
})

test('BE-62 scheduled backup loop: while full backups keep failing, each round still expires and retries after 5 minutes; the last successful full backup in the status file is unchanged (alerts rely on it)', () => {
  const dir = setup({ failFull: true, existingFullAt: T0 - 20 * 3600 })
  const { rounds, status } = run(dir, { F: 19, C: 3600, rounds: 4 })
  for (const r of rounds) {
    assert.deepEqual(r.events, ['expire', 'full-failed', 'expire'])
    assert.equal(r.sleep, 300, 'a round that errored retries after 5 minutes')
  }
  assert.equal(status.last_full_ok, T0 - 20 * 3600, 'the last successful full backup is still the earlier one')
  assert.ok(status.last_expire_ok > T0)
})

test('BE-62 scheduled backup loop: while expire keeps failing, the last successful expire in the status file is unchanged (so BackupExpireStale fires) and each round retries after 5 minutes', () => {
  const dir = setup({ failExpire: true, existingFullAt: T0 - 60 })
  const { rounds, status } = run(dir, { F: 19, C: 3600, rounds: 4 })
  for (const r of rounds) {
    assert.deepEqual(r.events, ['expire-failed'], 'not time for a full backup: only one (failed) expire')
    assert.equal(r.sleep, 300, 'a round whose expire failed retries after 5 minutes')
  }
  assert.equal(status.last_expire_ok, 0, 'never succeeded: stays 0')
  assert.equal(status.last_full_ok, T0 - 60, 'the full backup entry is unaffected')
})
