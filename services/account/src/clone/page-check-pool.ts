// Run page checks in a worker thread (clone and contacts S6b): the check is one synchronous computation, and on the main thread it would block every other request meanwhile.
// One page at a time, the rest queue; past 2 seconds or over the memory limit the worker is terminated and the page counts as failed (too_tangled); the next page gets a fresh worker.
import { Worker } from 'node:worker_threads'
import { ApiError } from '../errors.ts'
import { type PageProblem, tooTangled } from './page-check.ts'

export const CHECK_TIMEOUT_MS = 2000
export const CHECK_MEMORY_MB = 96
/** How long a worker may take to start */
export const START_TIMEOUT_MS = 20_000
/** Maximum pages waiting in the queue; beyond that clients are asked to wait and resubmit */
export const CHECK_QUEUE_MAX = 16

export interface CheckOptions {
  /** No environment variables; only tests override these: which file the worker runs, the time limit, the memory limit */
  entry?: URL
  timeoutMs?: number
  memoryMb?: number
}

export class PageChecker {
  private worker: Worker | null = null
  private tail: Promise<unknown> = Promise.resolve()
  private waiting = 0
  private readonly o: CheckOptions
  constructor(o: CheckOptions = {}) {
    this.o = o
  }

  check(title: string, html: string, name = ''): Promise<PageProblem[]> {
    if (this.waiting >= CHECK_QUEUE_MAX) return Promise.reject(new ApiError(429, 'rate_limited', 'Too many pages being submitted, try again shortly', 5))
    this.waiting++
    const turn = this.tail.then(() => this.run(title, html, name)).finally(() => {
      this.waiting--
    })
    this.tail = turn.catch(() => {})
    return turn
  }

  private start(): Worker {
    return new Worker(this.o.entry ?? new URL('page-check-worker.ts', import.meta.url), {
      resourceLimits: { maxOldGenerationSizeMb: this.o.memoryMb ?? CHECK_MEMORY_MB, maxYoungGenerationSizeMb: 32 },
      env: {}, // no passwords or keys are passed to it
    })
  }

  private run(title: string, html: string, name: string): Promise<PageProblem[]> {
    const fresh = this.worker === null
    const w = (this.worker ??= this.start())
    w.ref()
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout
      let up = !fresh
      const end = (broken: boolean, then: () => void) => {
        clearTimeout(timer)
        w.off('message', heard).off('error', fail).off('exit', fail)
        if (broken) {
          this.worker = null
          w.on('error', () => {}) // errors can still surface after termination; unhandled, they would bring down the whole server
          void w.terminate()
        } else w.unref()
        then()
      }
      // Broke before it was ready: our fault, not this page's
      const fail = () => end(true, () => (up ? resolve(tooTangled()) : reject(new ApiError(503, 'internal', 'Page checking is unavailable, try again shortly'))))
      const go = () => {
        clearTimeout(timer)
        timer = setTimeout(fail, this.o.timeoutMs ?? CHECK_TIMEOUT_MS)
        w.postMessage({ title, html, name })
      }
      const heard = (m: 'ready' | PageProblem[]) => {
        if (m !== 'ready') return end(false, () => resolve(m))
        up = true
        go()
      }
      w.on('message', heard).on('error', fail).on('exit', fail)
      if (fresh) timer = setTimeout(fail, START_TIMEOUT_MS)
      else go()
    })
  }

  async close(): Promise<void> {
    const w = this.worker
    this.worker = null
    await w?.terminate()
  }
}
