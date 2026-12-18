// Work the window left running when its turn ended (a window was at work, yet
// gone from the home page). Claude Code's classic `Stop` hook lists "in-flight background work"
// (`background_tasks`: background commands, subagents, monitors, workflows) so hooks can tell "the
// session is done" from "the session is paused waiting for background work to wake it". When that
// work ends, Claude Code wakes the window with a new turn. The core keeps the task "at work" while
// the list is not empty.
// Scheduled wakeups (`session_crons`) are left out: a loop would keep a task "at work" for good.

/**
 * One piece of work: Claude Code's own id (what `TaskStop` takes: stopped one by one
 * from the phone or the Mac), its kind (`shell`, `subagent`, `monitor`, `workflow`, …) and what it is.
 */
export type BackgroundItem = { id?: string; type: string; what: string }

export type BackgroundEvent = { kind: 'background'; n: number; tasks: BackgroundItem[] }

/** The most items sent; `n` counts them all. */
const MAX_ITEMS = 5
/** Each item's line, at most. */
const MAX_WHAT = 200

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

/** One line: a command's first line, a clipped marker taken off. */
function line(v: string): string {
  const first =
    v
      .split('\n')[0]
      ?.replace(/\.\.\. \[\+\d+ chars\]$/, '')
      .trim() ?? ''
  return first.length > MAX_WHAT ? `${first.slice(0, MAX_WHAT - 1)}…` : first
}

/**
 * The main loop's `Stop` hook input as a `background` event; none from a Claude Code that does not
 * send the list (an older one), so the core keeps what it had. An empty list is sent: nothing is
 * left running.
 */
export function backgroundEvent(e: unknown): BackgroundEvent | undefined {
  if (!isObj(e) || !Array.isArray(e.background_tasks)) return undefined
  const items: BackgroundItem[] = []
  let n = 0
  for (const t of e.background_tasks) {
    if (!isObj(t)) continue
    const status = text(t.status)
    if (['completed', 'failed', 'killed', 'stopped'].includes(status)) continue
    n += 1
    if (items.length >= MAX_ITEMS) continue
    // The window's own plain sentence first (Bash's `description`, what a subagent was sent to do): a
    // command's text means nothing on a phone (commands stay off screen)
    const what = line(text(t.description) || text(t.command) || text(t.agent_type))
    const id = text(t.id) || text(t.task_id)
    items.push({ ...(id ? { id } : {}), type: text(t.type) || 'task', what })
  }
  return { kind: 'background', n, tasks: items }
}

/** The same list with one piece taken off: stopped from the phone or the Mac. */
export function withoutTask(e: BackgroundEvent, id: string): BackgroundEvent {
  const had = e.tasks.some((t) => t.id === id)
  const tasks = e.tasks.filter((t) => t.id !== id)
  return { kind: 'background', n: Math.max(0, had ? e.n - 1 : e.n), tasks }
}

/** Nothing left running: after the phone's stop ended it all (the next `Stop` may not come). */
export const NOTHING_BEHIND: BackgroundEvent = { kind: 'background', n: 0, tasks: [] }

/** A helper's report kept up to this many characters (the core keeps the same). */
export const MAX_REPORT = 8000
/** What a helper was sent to do, kept up to this many characters. */
export const MAX_BRIEF = 4000

/**
 * A helper's report as it reaches the window (`agent.report`): the page that
 * tells the work left running shows it. None without an id.
 */
export function helperReport(e: { agentId?: unknown; status?: unknown; text?: unknown }) {
  const agent = text(e.agentId)
  if (!agent) return undefined
  return { kind: 'helper_report', agent, status: text(e.status), text: text(e.text).slice(0, MAX_REPORT) }
}

/** What Claude sent a helper to do, whole (its `prompt`), cut: none for any other tool. */
export function helperBrief(tool: string, fields: Record<string, unknown>): string | undefined {
  if (tool !== 'Agent' && tool !== 'Task') return undefined
  const p = text(fields.prompt)
  return p ? p.slice(0, MAX_BRIEF) : undefined
}
