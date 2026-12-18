// Server logs are written to daily files and deleted whole when they expire (privacy policy: "Server logs … Deleted within 30 days").
// Request logs hold IPs and URLs with device ids, so deletion on schedule must be guaranteed. Docker's own logs can only rotate by size, not delete by day,
// and self-hosted and the official hosting must run the same setup, so the account service manages it itself:
//   - with LOG_DIR set: one file per day (UTC), account-YYYY-MM-DD.log, written to the file only, no longer to stdout;
//   - keep LOG_RETENTION_DAYS days (default 30): the file for day D is deleted at the start of day D+N, so the oldest remaining line is under N days old;
//   - cleaned once at startup, once at each day change and once every hour (deleted even if there are no requests and the day never changes).
// Only files with this naming are deleted; anything else in the directory is left alone.
import { closeSync, mkdirSync, openSync, readdirSync, unlinkSync, writeSync } from 'node:fs'
import path from 'node:path'

export const LOG_RETENTION_DAYS_DEFAULT = 30
const DAY_MS = 24 * 3600 * 1000
const FILE = /^account-(\d{4}-\d{2}-\d{2})\.log$/

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10)

export interface DailyLogFiles {
  write(line: string): void
  /** Deletes expired files and returns which ones (file names). */
  prune(): string[]
  close(): void
}

export function openDailyLogFiles(opts: { dir: string; retentionDays: number; now?: () => number }): DailyLogFiles {
  const { dir, retentionDays } = opts
  const now = opts.now ?? Date.now
  if (!Number.isInteger(retentionDays) || retentionDays < 1) throw new Error('log retention days must be a positive integer')
  mkdirSync(dir, { recursive: true, mode: 0o750 })
  let day = ''
  let fd: number | null = null

  const prune = (): string[] => {
    // The file for day D is kept until the end of day D+N-1: delete everything dated earlier than "today minus N-1 days"
    const keepFrom = dayOf(now() - (retentionDays - 1) * DAY_MS)
    const removed: string[] = []
    for (const name of readdirSync(dir)) {
      const m = FILE.exec(name)
      if (!m || m[1] >= keepFrom) continue
      try {
        unlinkSync(path.join(dir, name))
        removed.push(name)
      } catch {
        // Already deleted by someone else, etc.; handle it next round
      }
    }
    return removed
  }

  const ensure = () => {
    const today = dayOf(now())
    if (today === day && fd !== null) return fd
    if (fd !== null) closeSync(fd)
    day = today
    fd = openSync(path.join(dir, `account-${today}.log`), 'a', 0o640)
    prune()
    return fd
  }

  ensure()
  return {
    write(line: string) {
      writeSync(ensure(), line)
    },
    prune,
    close() {
      if (fd !== null) closeSync(fd)
      fd = null
    },
  }
}
