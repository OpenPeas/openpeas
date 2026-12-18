// Master switches for the clone (architecture-people 14.4): "clone replies directly" auto_reply and "builds things on the spot" build. Only the operator can flip them (deploy/aws/clone-policy.sh writes server_flags),
// if unset the env vars CLONE_AUTO_REPLY (default on) and CLONE_BUILD (default off) apply. Takes effect within seconds: each process caches for at most 3 seconds.
// When the database cannot be read the last value read is used; if it was never read, the conservative setting applies (owner must approve, nothing is built).
import type { Ctx } from '../context.ts'
import { q } from '../db.ts'
import { madePagesProblem } from '../security/startup-guard.ts'
import type { CloneBuild } from '../web/config.ts'

export interface ClonePolicy {
  auto_reply: boolean
  build: CloneBuild
}
export const POLICY_CACHE_MS = 3000
const SAFE: ClonePolicy = { auto_reply: false, build: 'off' }
const cache = new WeakMap<Ctx, { at: number; value: ClonePolicy }>()

/** Built pages have somewhere to live and a URL on a different site from the main one. Otherwise "builds things on the spot" is treated as off no matter how the switch is set (S6b) */
export const madePagesReady = (ctx: Ctx): boolean => ctx.config.clone?.pages !== undefined && madePagesProblem(ctx.config) === null

export async function readPolicy(ctx: Ctx): Promise<ClonePolicy> {
  const rows = await q<{ name: string; value: string }>(ctx.db, 'SELECT name, value FROM server_flags')
  const flag = (n: string) => rows.find((r) => r.name === n)?.value
  const auto = flag('clone_auto_reply')
  return {
    auto_reply: auto === undefined ? (ctx.config.clone?.autoReply ?? true) : auto === 'true',
    build: madePagesReady(ctx) ? ((flag('clone_build') as CloneBuild | undefined) ?? ctx.config.clone?.build ?? 'off') : 'off',
  }
}

/** fresh: skip the cached copy (used where it really blocks, and by the scheduled check) */
export async function clonePolicy(ctx: Ctx, fresh = false): Promise<ClonePolicy> {
  const hit = cache.get(ctx)
  // Cache duration uses real time, not the test clock
  if (!fresh && hit && Date.now() - hit.at < POLICY_CACHE_MS) return hit.value
  try {
    const value = await readPolicy(ctx)
    cache.set(ctx, { at: Date.now(), value })
    return value
  } catch {
    return hit?.value ?? SAFE
  }
}
