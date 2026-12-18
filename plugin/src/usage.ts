// Usage for the core (C17): each model request's tokens from `turn.step`'s
// result, the limits and the session's cost from `session.measure` (Claude Code 2.1.322 types).

import type { Event } from './link.ts'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/**
 * `turn.step`'s result → a `usage` event; null when the request reported none. A usage without a
 * model name still counts its tokens (model "", the usage page then leaves out "by model").
 */
export function usageEvent(result: unknown, agent: string | undefined): Event | null {
  const u = isObj(result) ? result.usage : null
  if (!isObj(u)) return null
  return {
    kind: 'usage',
    model: typeof u.model === 'string' ? u.model : '',
    input_tokens: n(u.input_tokens),
    output_tokens: n(u.output_tokens),
    cache_read_input_tokens: n(u.cache_read_input_tokens),
    cache_creation_input_tokens: n(u.cache_creation_input_tokens),
    ...(agent ? { agent } : {}),
  }
}

/**
 * `session.measure`'s input → a `measure` event. Every window Claude Code reports goes on under its own
 * `kind`, known here or not (`five_hour`, `seven_day`, a gateway's `spend_limit`; measured 2026-12-07: a
 * subscription reports the first two, on Fable too): what kinds there are is Claude Code's to say, so a
 * new one reaches the pages without a new plugin (`quota.more`).
 */
export function measureEvent(e: { rateLimits?: unknown; cost?: unknown }): Event {
  const limits = Array.isArray(e.rateLimits) ? e.rateLimits : []
  const rate_limits = limits.filter(isObj).map((l) => ({
    kind: String(l.kind),
    percent_used: n(l.percentUsed),
    ...(typeof l.resetsAt === 'string' ? { resets_at: l.resetsAt } : {}),
  }))
  const usd = isObj(e.cost) && typeof e.cost.usd === 'number' ? e.cost.usd : undefined
  return { kind: 'measure', rate_limits, ...(usd === undefined ? {} : { cost_usd: usd }) }
}
