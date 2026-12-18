// The phone's "stop": the turn, the command running in it, background commands and subagents
// (C12). Measured: ending the turn alone moves a running command to the background, where it keeps
// going, so the turn is ended first, then every background command and running subagent gets the
// official TaskStop.

export type StopOutcome = { outcome: 'stopped' | 'not_running' } | { outcome: 'failed'; message: string }

export interface StopDeps {
  abortTurn: (turnId: string) => Promise<void>
  sleep: (ms: number) => Promise<void>
  /** `$.agent.list()`: the window's subagents. */
  listAgents: () => Promise<{ id: string; status: string }[]>
  /** `$.tool.call({ tool: 'TaskStop', task_id })`. */
  taskStop: (id: string) => Promise<{ ok: boolean; error?: string }>
}

/** After ending the turn, time for the moved command's tool call to come back with its id. */
export const SETTLE_MS = 300
/** Subagents still at work. */
const ACTIVE = new Set(['pending', 'running', 'waiting'])
/** TaskStop's answer for a task that already ended: not a failure to stop. */
const GONE = /no (background )?task found|not found|not running|already (stopped|completed|finished)/i

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/** The background task id a tool call's result carries, if any (Bash's `backgroundTaskId`). */
export function backgroundIdOf(r: unknown): string | undefined {
  if (!isObj(r)) return undefined
  // A helper gone to the background (the Agent tool's `async_launched` record): its `agentId`, the id
  // the turn's background list and `TaskStop` know it by.
  if (
    isObj(r.result) &&
    r.result.status === 'async_launched' &&
    typeof r.result.agentId === 'string' &&
    r.result.agentId
  )
    return r.result.agentId
  for (const v of [isObj(r.result) ? r.result.backgroundTaskId : undefined, r.backgroundTaskId]) {
    if (typeof v === 'string' && v) return v
  }
  const text = typeof r.text === 'string' ? r.text : ''
  return text.match(/background with ID: (\w+)/)?.[1]
}

/**
 * Where a command gone to the background writes its output, as its result tells the model
 * (「Output is being written to: …」), for the page that tells the command. Only a
 * Claude Code task output file (`…/tasks/<id>.output`).
 */
export function backgroundOutputOf(r: unknown): string | undefined {
  if (!isObj(r)) return undefined
  const text = typeof r.text === 'string' ? r.text : ''
  const path = text.match(/Output is being written to: (\S+\/tasks\/[\w.-]+\.output)/)?.[1]
  return path?.startsWith('/') ? path : undefined
}

export class Stopper {
  private background = new Set<string>()
  private d: StopDeps

  constructor(d: StopDeps) {
    this.d = d
  }

  /** Every tool call's result: a background command is remembered until stopped. */
  noteToolResult(r: unknown) {
    const id = backgroundIdOf(r)
    if (id) this.background.add(id)
  }

  /** One piece of background work, by Claude Code's id: one already gone counts as stopped. */
  async stopOne(id: string): Promise<StopOutcome> {
    const r = await this.d.taskStop(id).catch((e: unknown) => ({ ok: false, error: String(e) }))
    if (r.ok || GONE.test(r.error ?? '')) {
      this.background.delete(id)
      return { outcome: 'stopped' }
    }
    return { outcome: 'failed', message: r.error ?? 'unknown' }
  }

  async stop(turnId: string | undefined): Promise<StopOutcome> {
    if (turnId) {
      await this.d.abortTurn(turnId)
      await this.d.sleep(SETTLE_MS)
    }
    const agents = await this.d.listAgents().catch(() => [])
    const ids = [...this.background, ...agents.filter((a) => ACTIVE.has(a.status)).map((a) => a.id)]
    this.background.clear()
    if (!turnId && ids.length === 0) return { outcome: 'not_running' }
    const failed: string[] = []
    for (const id of ids) {
      const r = await this.d.taskStop(id).catch((e: unknown) => ({ ok: false, error: String(e) }))
      if (!r.ok && !GONE.test(r.error ?? '')) failed.push(`${id} (${r.error ?? 'unknown'})`)
    }
    return failed.length
      ? { outcome: 'failed', message: `could not stop: ${failed.join(', ')}` }
      : { outcome: 'stopped' }
  }
}
