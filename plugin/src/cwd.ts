// The window's working folder, for the core (C22). The desktop app starts a session in a spare
// folder and then moves it to the one picked, so the folder `session.start` gives is not the one
// to trust. The plugin looks again on `classic.CwdChanged` and at each turn's start
// (`$.session.root()`: "where it started, or where /cd, a host's directory change or a worktree
// move took it", Claude Code 2.1.322 types) and reports a `cwd` event once per change.

import type { Event } from './link.ts'

const norm = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p)

export class CwdWatch {
  private last: string
  constructor(start: string) {
    this.last = norm(start)
  }
  /** A folder seen now: a `cwd` event when it differs from the last one reported, else null. */
  seen(cwd: unknown): Event | null {
    if (typeof cwd !== 'string' || !cwd.startsWith('/')) return null
    const c = norm(cwd)
    if (c === this.last) return null
    this.last = c
    return { kind: 'cwd', cwd: c }
  }
}
