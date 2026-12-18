// Long polling (BE-26):
//   each connection hangs for at most 25 seconds (a larger wait is treated as 25);
//   each device may have at most config.longPollMaxPerDevice hanging at once (default 4), counted across the four endpoints with wait, over the limit gives 429 rate_limited;
//   only requests that really have to wait take a slot (query once first; if a result exists or wait=0, return at once); the slot is returned when it finishes or the client disconnects.
// Counts live in this process's memory (one machine in the first version); on restart they reset, so no slot can hang forever.
import type { FastifyReply, FastifyRequest } from 'fastify'
import { LONGPOLL_MAX_PER_DEVICE_DEFAULT } from './config.ts'
import type { Ctx } from './context.ts'
import { ApiError } from './errors.ts'

export const LONG_POLL_MAX_WAIT_MS = 25_000
export const LONG_POLL_RETRY_AFTER_SEC = 5
// Re-check interval (real time, not the test clock): every 250 ms for the first second, then doubling each time up to 2 seconds.
// It used to be 250 ms throughout; a thousand computers long-polling means 4000 queries per second, the connection pool (10) cannot keep up, and challenges and long polls all return 500
// (BE-24 load test). Changes are most common right after hanging (scan the code, tap allow), so the start stays fast; a long hang notices a change at most 2 seconds late.
const STEP_MS = 250
const STEP_MAX_MS = 2000
const FAST_FOR_MS = 1000

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export class LongPollSlots {
  private held = new Map<string, number>()
  private readonly max: number
  constructor(max = LONGPOLL_MAX_PER_DEVICE_DEFAULT) {
    this.max = max
  }
  /** Takes a slot and returns a function that gives it back (calling it several times gives it back once); throws 429 when full. */
  take(deviceId: string): () => void {
    const n = this.held.get(deviceId) ?? 0
    if (n >= this.max)
      throw new ApiError(429, 'rate_limited', 'Too many long polls hanging on this device', LONG_POLL_RETRY_AFTER_SEC)
    this.held.set(deviceId, n + 1)
    let done = false
    return () => {
      if (done) return
      done = true
      const left = (this.held.get(deviceId) ?? 1) - 1
      if (left > 0) this.held.set(deviceId, left)
      else this.held.delete(deviceId)
    }
  }
}

/** How long this request may hang at most (milliseconds): ?wait=seconds, over the limit is capped, absent or 0 means no hanging. */
export function waitMsOf(ctx: Ctx, req: FastifyRequest): number {
  const sec = Number((req.query as { wait?: unknown } | undefined)?.wait ?? 0) || 0
  return Math.min(ctx.config.longPollMaxWaitMs ?? LONG_POLL_MAX_WAIT_MS, Math.max(0, sec * 1000))
}

/**
 * Long poll: first is the result already queried; if it is not ready (ready is false) and waiting is wanted, take one slot of deviceId, re-query with load every 250 ms for the first second then slowing to every 2 seconds,
 * and return the last result when ready, timed out or the client disconnects. The slot is released in finally.
 */
export async function longPoll<T>(
  ctx: Ctx,
  req: FastifyRequest,
  reply: FastifyReply,
  deviceId: string,
  first: T,
  load: () => Promise<T>,
  ready: (v: T) => boolean,
): Promise<T> {
  const waitMs = waitMsOf(ctx, req)
  if (waitMs === 0 || ready(first)) return first
  const release = ctx.longPolls.take(deviceId)
  let closed = false
  const onClose = () => {
    closed = true
  }
  // Response not yet sent but the connection closed (client disconnected): stop waiting and give the slot back at once
  reply.raw.once('close', onClose)
  try {
    const start = Date.now()
    const deadline = start + waitMs
    let v = first
    let step = STEP_MS
    while (!closed && !ready(v)) {
      const left = deadline - Date.now()
      if (left <= 0) break
      await sleep(Math.min(step, left))
      if (Date.now() - start >= FAST_FOR_MS) step = Math.min(step * 2, STEP_MAX_MS)
      if (closed) break
      v = await load()
    }
    return v
  } finally {
    reply.raw.removeListener('close', onClose)
    release()
  }
}
