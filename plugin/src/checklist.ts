// The window's own checklist (Claude's
// window listed 6 steps and was on the 2nd while CouchShip only said "thinking"). The main loop's
// checklist tool calls become one `checklist` event each; the core keeps the list and applies them.
//
// - The desktop app: `mcp__ccd_turn__update_plan` with `items` (the whole list), `advance`, or
//   `done` / `start` (places counted from 1). Its next-step box `mcp__ccd_turn__wrap_up` says
//   `wrap_up`: the core checks the list off only when no step is left not started; the rest is
//   checked off when the turn really ends with no subagent at work (`all_done`, from the turn's
//   end, see `allDoneAtTurnEnd`). Called mid-way, with helpers still at work, the box left the
//   desktop app's plan in progress while CouchShip said 9/9.
//   A turn that ends without the box (the usual case: Claude leaves the last step in progress and
//   the desktop app checks it off when the turn ends normally) says `turn_done`: the core checks
//   off the steps in progress and leaves the ones not started (the window
//   had answered, CouchShip still said "on step 1, 0/1").
// - A terminal window: `TaskCreate` (the new id is in the result), `TaskUpdate` (`taskId`,
//   `status`, `deleted` takes it off), `TaskList` (the whole list in the result), measured
//   2026-11-12 with `claude -p`; the older `TodoWrite` (the whole list in `todos`).
// A subagent's list is not the window's: left out.

export const PLAN_TOOL = 'mcp__ccd_turn__update_plan'
export const NEXT_STEP_BOX = 'mcp__ccd_turn__wrap_up'

export type ChecklistStep = { id?: string; text?: string; status?: string }

export type ChecklistEvent = {
  kind: 'checklist'
  items?: ChecklistStep[]
  add?: ChecklistStep
  update?: ChecklistStep
  done?: number[]
  start?: number
  advance?: boolean
  wrap_up?: boolean
  all_done?: boolean
  turn_done?: boolean
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const places = (v: unknown) =>
  (Array.isArray(v) ? v : typeof v === 'number' ? [v] : []).filter((n): n is number => Number.isInteger(n) && n > 0)

/** One step as the tools write it: `content` (plan, TodoWrite) or `subject` (TaskCreate, TaskList). */
function stepOf(v: unknown): ChecklistStep | undefined {
  if (!isObj(v)) return undefined
  const text = str(v.content) || str(v.subject) || str(v.text)
  if (!text.trim()) return undefined
  const s: ChecklistStep = { text }
  const id = str(v.id) || str(v.taskId)
  if (id) s.id = id
  if (str(v.status)) s.status = str(v.status)
  return s
}

const listOf = (v: unknown) =>
  Array.isArray(v) ? v.map(stepOf).filter((s): s is ChecklistStep => s !== undefined) : undefined

/** What the call returned, wherever the host put it. */
function resultOf(r: unknown): unknown {
  if (!isObj(r)) return undefined
  if (r.result !== undefined) return r.result
  if (typeof r.text === 'string') {
    try {
      return JSON.parse(r.text)
    } catch {
      return undefined
    }
  }
  return r
}

/** The event for a finished tool call, or none: only the main loop's checklist tools. */
export function checklistEvent(
  tool: string,
  fields: Record<string, unknown>,
  result: unknown,
  agent: string | undefined,
): ChecklistEvent | undefined {
  if (agent !== undefined) return undefined
  if (isObj(result) && result.isError === true) return undefined
  if (tool === PLAN_TOOL) {
    const e: ChecklistEvent = { kind: 'checklist' }
    const items = listOf(fields.items)
    if (items) e.items = items
    const done = places(fields.done)
    if (done.length > 0) e.done = done
    const start = places(fields.start)[0]
    if (start !== undefined) e.start = start
    if (fields.advance === true) e.advance = true
    return Object.keys(e).length > 1 ? e : undefined
  }
  if (tool === NEXT_STEP_BOX) return { kind: 'checklist', wrap_up: true }
  if (tool === 'TodoWrite') {
    const items = listOf(fields.todos)
    return items ? { kind: 'checklist', items } : undefined
  }
  const out = resultOf(result)
  if (tool === 'TaskCreate') {
    const made = isObj(out) && isObj(out.task) ? out.task : out
    const id = isObj(made) ? str(made.id) : ''
    const text = str(fields.subject) || (isObj(made) ? str(made.subject) : '')
    return id && text.trim() ? { kind: 'checklist', add: { id, text } } : undefined
  }
  if (tool === 'TaskUpdate') {
    const id = str(fields.taskId)
    if (!id) return undefined
    const change = isObj(out) && isObj(out.statusChange) ? str(out.statusChange.to) : ''
    const status = str(fields.status) || change
    const text = str(fields.subject)
    if (!status && !text) return undefined
    const update: ChecklistStep = { id }
    if (status) update.status = status
    if (text) update.text = text
    return { kind: 'checklist', update }
  }
  if (tool === 'TaskList') {
    const items = listOf(Array.isArray(out) ? out : isObj(out) ? out.tasks : undefined)
    return items ? { kind: 'checklist', items } : undefined
  }
  return undefined
}

/** Subagents still at work, as `$.agent.list()` gives their status. */
const AT_WORK = new Set(['pending', 'running', 'waiting'])

/**
 * At the end of a main-loop turn: the event that checks the list off, or none. Only when the turn
 * was not stopped and no subagent is still at work. A turn that called
 * the next-step box checks the whole list off (`all_done`); one that did not, with the list being
 * the desktop app's plan (`plan`), checks off the steps in progress as the desktop app does
 * (`turn_done`). A terminal window's list marks its own steps: left alone.
 */
export function allDoneAtTurnEnd(
  wrapped: boolean,
  aborted: boolean,
  agents: readonly { status: string }[],
  plan = false,
): ChecklistEvent | undefined {
  if (aborted || (!wrapped && !plan)) return undefined
  if (agents.some((a) => AT_WORK.has(a.status))) return undefined
  return wrapped ? { kind: 'checklist', all_done: true } : { kind: 'checklist', turn_done: true }
}
