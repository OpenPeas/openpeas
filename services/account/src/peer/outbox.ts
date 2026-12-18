// What must be delivered to other servers (unified ID, architecture-identity 7.2 "undeliverable"):
// first stored in peer_outbox and tried at once; if it cannot be delivered it is queued for retry: starting at 1 minute and doubling, at most once per 6 hours, given up after 7 days.
// A 2xx reply counts as delivered and the row is deleted; a 4xx (except 429) means this item itself is wrong (the other side does not know this person, signature mismatch), so retrying is useless: delete it and log a line;
// anything else (cannot connect, 5xx, 429) stays queued. This runs in each scheduled cleanup round and every time something new is queued.
import type pg from 'pg'
import type { Ctx } from '../context.ts'
import { type Db, q } from '../db.ts'
import { randomId } from '../security/crypto.ts'
import { peerPost } from './servers.ts'

export const RETRY_FIRST_MS = 60_000
export const RETRY_MAX_MS = 6 * 3600_000
export const GIVE_UP_MS = 7 * 24 * 3600_000

export async function enqueue(
  db: Db | pg.PoolClient,
  o: { to: string; path: '/v1/peer/requests' | '/v1/peer/deliver' | '/v1/peer/moved'; body: unknown; from?: string | null; msgId?: string; now: number },
): Promise<string> {
  const id = randomId('po')
  await db.query(
    'INSERT INTO peer_outbox (id, to_server, path, body, from_account, msg_id, next_ms, created_ms) VALUES ($1, $2, $3, $4, $5, $6, $7, $7)',
    [id, o.to, o.path, JSON.stringify(o.body), o.from ?? null, o.msgId ?? null, o.now],
  )
  return id
}

/** Only one pass runs at a time per server (per ctx); if another arrives while one is running, one more pass runs afterwards (so nothing queued meanwhile is missed) */
const running = new WeakMap<Ctx, { p: Promise<number>; again: boolean }>()
/** Delivers what is due. Returns how many were delivered */
export function flushOutbox(ctx: Ctx): Promise<number> {
  const cur = running.get(ctx)
  if (cur) {
    cur.again = true
    return cur.p
  }
  const st = { p: Promise.resolve(0), again: false }
  st.p = (async () => {
    let n = 0
    do {
      st.again = false
      n += await flush(ctx)
    } while (st.again)
    return n
  })().finally(() => running.delete(ctx))
  running.set(ctx, st)
  return st.p
}

async function flush(ctx: Ctx): Promise<number> {
  let total = 0
  // Servers that failed in this pass: later rounds leave them alone (so their order is not disturbed and a slow one is not retried repeatedly)
  const down = new Set<string>()
  // At most one item per server per round: if it was delivered, run another round, up to 20 rounds
  for (let round = 0; round < 20; round++) {
    const n = await flushRound(ctx, down)
    total += n
    if (n === 0) break
  }
  return total
}

async function flushRound(ctx: Ctx, down: Set<string>): Promise<number> {
  const now = ctx.now()
  // Give up on items not delivered after 7 days (they stay on the sender's device, which shows "not delivered")
  const gone = await q(ctx.db, 'DELETE FROM peer_outbox WHERE created_ms <= $1 RETURNING 1 AS x', [now - GIVE_UP_MS])
  if (gone.length > 0) ctx.warn?.(`${gone.length} item(s) for other servers were not delivered after 7 days and were dropped`)
  const due = await q<{ id: string; to_server: string; path: string; body: string; tries: number }>(
    ctx.db,
    'SELECT id, to_server, path, body, tries FROM peer_outbox WHERE next_ms <= $1 ORDER BY created_ms, id LIMIT 500',
    [now],
  )
  let sent = 0
  // Each server tries only its earliest item this round, several servers in parallel (at most 8): a slow one does not hold up the others (security review)
  const first = new Map<string, (typeof due)[number]>()
  for (const r of due) if (!down.has(r.to_server) && !first.has(r.to_server)) first.set(r.to_server, r)
  const rows = [...first.values()]
  const one = async (r: (typeof due)[number]) => {
    let status = 0
    let why = ''
    try {
      status = (await peerPost(ctx, r.to_server, r.path, JSON.parse(r.body))).status
    } catch (e) {
      why = (e as Error).message
    }
    if (status >= 200 && status < 300) {
      await q(ctx.db, 'DELETE FROM peer_outbox WHERE id = $1', [r.id])
      sent++
      return true
    }
    if (status >= 400 && status < 500 && status !== 429 && status !== 413) {
      await q(ctx.db, 'DELETE FROM peer_outbox WHERE id = $1', [r.id])
      ctx.warn?.(`delivery to another server was rejected (${status}), not retrying`)
      return true
    }
    down.add(r.to_server)
    const wait = Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** r.tries)
    await q(ctx.db, 'UPDATE peer_outbox SET tries = tries + 1, next_ms = $2, last_error = $3 WHERE id = $1', [r.id, ctx.now() + wait, (why || String(status)).slice(0, 60)])
    return false
  }
  for (let i = 0; i < rows.length; i += 8) await Promise.all(rows.slice(i, i + 8).map(one))
  // For servers that delivered, the items queued behind continue (the next round starts at once)
  return sent
}
