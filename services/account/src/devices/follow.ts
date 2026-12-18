// Computers follow a move (unified ID block 4, docs/architecture-identity.md 8.1, api-account.md 2.22). Three endpoints:
//   PUT  /v1/devices/follow-tickets   the phone (device signature) hands over the "follow tickets" it signed with the account key, one per computer, naming the computer's id and pairing key
//   POST /v1/devices/follow/challenge the computer (not signed in) takes a one-time nonce, 60 seconds
//   POST /v1/devices/follow           the computer signs the nonce with its pairing signing key and claims: only if the ticket is valid, not yet used, still signed by the account's current key,
//                                     and the identity records hold no reset, is it registered into the account (id and keys unchanged) and paired with the phones in the ticket
// The way to add a device: only a computer named by the phone, with its original key; if the ticket, the signature or the account is wrong, the same 401 is returned without saying which.
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type pg from 'pg'
import { recordUserEvent } from '../audit/user-events.ts'
import type { Ctx } from '../context.ts'
import { one, q, rateHit } from '../db.ts'
import { ApiError, bad, unauth } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { accountLimits, IN_ACCOUNT, linkPair } from '../pairings/service.ts'
import { selfOrigin } from '../peer/servers.ts'
import { peopleActor, rateKey } from '../people/common.ts'
import { identityOf } from '../people/identity.ts'
import { verifyIdentity } from '../people/identity-format.ts'
import { inTx } from '../people/tx.ts'
import { pushToAccount } from '../push/push.ts'
import { canonical, randomToken, verifyEd25519 } from '../security/crypto.ts'

export const FOLLOW_TICKETS_MAX = 5
export const FOLLOW_TTL_MAX_MS = 30 * 24 * 3600_000
/** A ticket may be signed at most this far ahead of the server's time (a slightly fast phone clock is accepted) */
const SKEW_MS = 10 * 60_000
export const FOLLOW_CHALLENGE_TTL_MS = 60_000
/** Handing over tickets: per account per hour */
export const FOLLOW_PUT_PER_HOUR = 20
/** Taking a nonce and claiming: per network address per minute (counted together) */
export const FOLLOW_IP_PER_MIN = 30
/** How long a used ticket is kept (so it can be seen that it followed over); expired unused ones are deleted when due */
export const FOLLOW_KEEP_USED_MS = 30 * 24 * 3600_000

const D_ID = /^d_[a-f0-9]{24}$/
const KEY32 = /^[A-Za-z0-9+/]{43}=$/

export interface FollowTicket {
  type: 'device.follow'
  schema: 1
  person_id: string
  server: string
  account_id: string
  device_id: string
  sign_pub: string
  agree_pub: string
  phones: string[]
  issued_at: string
  expires_at: string
  sig: string
}

/** The part the computer signs (identical, character for character, to follow_message in the computer's crates/core/src/pairing/follow.rs) */
export const followMessage = (o: {
  server: string
  device_id: string
  account_id: string
  person_id: string
  nonce: string
}): string => `pp-follow-v1\n${o.server}\n${o.device_id}\n${o.account_id}\n${o.person_id}\n${o.nonce}`

/**
 * Whether the ticket was signed by this account's current account key and the identity records hold no reset. null means not accepted (the reason is not disclosed).
 * deposit: when handing over, also check that the expiry is within 30 days and phones has no duplicates.
 */
export async function ticketOk(
  db: pg.PoolClient | Ctx['db'],
  ctx: Ctx,
  accountId: string,
  t: FollowTicket,
  now: number,
  deposit: boolean,
): Promise<boolean> {
  if (t?.type !== 'device.follow' || t.schema !== 1 || typeof t.sig !== 'string') return false
  const mine = selfOrigin(ctx)
  if (!mine || t.server !== mine || t.account_id !== accountId) return false
  if (!D_ID.test(t.device_id) || !KEY32.test(t.sign_pub) || !KEY32.test(t.agree_pub)) return false
  if (
    !Array.isArray(t.phones) ||
    t.phones.length === 0 ||
    t.phones.length > FOLLOW_TICKETS_MAX ||
    t.phones.some((p) => typeof p !== 'string' || !D_ID.test(p))
  )
    return false
  if (new Set(t.phones).size !== t.phones.length) return false
  const issued = Date.parse(t.issued_at)
  const expires = Date.parse(t.expires_at)
  if (!Number.isFinite(issued) || !Number.isFinite(expires) || issued > now + SKEW_MS || expires <= now) return false
  if (deposit && expires - issued > FOLLOW_TTL_MAX_MS) return false
  const id = await identityOf(db, accountId)
  if (!id || id.person_id !== t.person_id) return false
  const chain = verifyIdentity(id.records)
  // The identity records hold a reset signed by the server: never follow (anyone with the email can make the server sign one, and following would hand over the devices that can work on their computer)
  if (!chain || chain.resets.length > 0) return false
  const key = await one<{ sign_pub: string | null }>(
    db,
    'SELECT sign_pub FROM people_account_keys WHERE account_id = $1',
    [accountId],
  )
  const now_key = chain.keys[chain.keys.length - 1]
  if (!key?.sign_pub || key.sign_pub !== now_key) return false
  const { sig, ...unsigned } = t
  return verifyEd25519(now_key, canonical(unsigned), sig)
}

const netKey = (ctx: Ctx, req: FastifyRequest) => rateKey(ctx, 'follow-ip:', ctx.clientIp(req))

async function ipHit(ctx: Ctx, req: FastifyRequest): Promise<void> {
  const hit = await rateHit(ctx.db, netKey(ctx, req), FOLLOW_IP_PER_MIN, 60_000, ctx.now())
  if (!hit.allowed) throw new ApiError(429, 'rate_limited', 'Too fast, try again later', hit.resetSec)
}

export function registerFollowRoutes(app: FastifyInstance, ctx: Ctx): void {
  // ---------- Phone: hand over follow tickets ----------
  app.put('/v1/devices/follow-tickets', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    // Only phones are accepted: the computers it names are the phone's own local trust list
    if (actor.device.kind !== 'phone') throw unauth()
    const now = ctx.now()
    const hit = await rateHit(ctx.db, rateKey(ctx, 'follow-put:', actor.account_id), FOLLOW_PUT_PER_HOUR, 3600_000, now)
    if (!hit.allowed) throw new ApiError(429, 'rate_limited', 'Too fast, try again later', hit.resetSec)
    const { tickets } = req.body as { tickets: FollowTicket[] }
    if (new Set(tickets.map((t) => t.device_id)).size !== tickets.length) throw bad('tickets contains duplicate computers')
    const taken = await inTx(ctx, async (c) => {
      await c.query('SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', [actor.account_id])
      const phones = new Set(
        (
          await c.query<{ id: string }>(
            `SELECT id FROM devices WHERE account_id = $1 AND kind = 'phone' AND status IN ${IN_ACCOUNT}`,
            [actor.account_id],
          )
        ).rows.map((r) => r.id),
      )
      for (const t of tickets) {
        // Wrong signature, key or identity records: the whole batch is 400 (it is the caller's own account's data, so saying which ticket is wrong is fine)
        if (!(await ticketOk(c, ctx, actor.account_id, t, now, true))) throw bad(`The ticket for ${t.device_id} does not match`)
        if (t.phones.some((p) => !phones.has(p))) throw bad(`The ticket for ${t.device_id} lists a phone that is not in the account`)
        // This computer already belongs to this account (followed over, or connected by scanning): no need to accept it again
        if (t.phones.includes(t.device_id)) throw bad('The computer and the phone have the same id')
      }
      let n = 0
      for (const t of tickets) {
        const r = await c.query(
          `INSERT INTO device_follow_tickets (account_id, device_id, body, expires_ms, used_ms, created_ms) VALUES ($1, $2, $3, $4, NULL, $5)
           ON CONFLICT (account_id, device_id) DO UPDATE SET body = $3, expires_ms = $4, created_ms = $5 WHERE device_follow_tickets.used_ms IS NULL`,
          [actor.account_id, t.device_id, canonical(t), Date.parse(t.expires_at), now],
        )
        n += r.rowCount ?? 0
      }
      if (n > 0)
        await c.query('INSERT INTO audit_events (account_id, event, at_ms) VALUES ($1, $2, $3)', [
          actor.account_id,
          'device.follow_tickets',
          now,
        ])
      return n
    })
    return reply.code(200).send({ taken })
  })

  // ---------- Computer: take a nonce (not signed in). It is issued whether or not this computer exists or has a ticket, so nothing can be told ----------
  app.post('/v1/devices/follow/challenge', async (req, reply) => {
    checkInput(req)
    await ipHit(ctx, req)
    const { device_id } = req.body as { device_id: string }
    if (!D_ID.test(device_id)) throw bad('Invalid device_id')
    const nonce = randomToken(24)
    const exp = ctx.now() + FOLLOW_CHALLENGE_TTL_MS
    await q(
      ctx.db,
      'INSERT INTO device_follow_challenges (nonce, device_id, expires_ms, used) VALUES ($1, $2, $3, false)',
      [nonce, device_id, exp],
    )
    return reply.code(200).send({ nonce, expires_at: new Date(exp).toISOString() })
  })

  // ---------- Computer: claim ----------
  app.post('/v1/devices/follow', async (req, reply) => {
    checkInput(req)
    await ipHit(ctx, req)
    const b = req.body as {
      device_id: string
      account_id: string
      person_id: string
      nonce: string
      signature: string
      label: string
      platform?: string | null
    }
    // Not rate-limited by computer id: contacts can see the id, and anyone could use it to burn the quota and stop the computer from following (security review item 2); the signature cannot be guessed, so limiting by network address is enough
    const now = ctx.now()
    // Use up the nonce first (it counts as used whether or not the signature is right, to stop guessing online)
    const fresh = await q(
      ctx.db,
      'UPDATE device_follow_challenges SET used = true WHERE nonce = $1 AND device_id = $2 AND used = false AND expires_ms > $3 RETURNING nonce',
      [b.nonce, b.device_id, now],
    )
    if (fresh.length !== 1) throw unauth()
    const server = selfOrigin(ctx)
    if (!server) throw unauth()
    const paired: string[] = []
    let out: { added: boolean } | null
    try {
      out = await inTx(ctx, async (c) => {
        // Lock order is the same as connecting by scanning: account -> device
        // A stand-in (they moved away again, home_server is not empty) does not accept devices (security review item 1)
        const acct = await one<{ status: string }>(
          c,
          'SELECT status FROM accounts WHERE id = $1 AND home_server IS NULL FOR UPDATE',
          [b.account_id],
        )
        if (acct?.status !== 'active') return null
        // Used tickets are also fetched: if the last claim succeeded and the computer did not get the reply, asking again returns the same (below this counts only if it is already in the account)
        const row = await one<{ body: string; used_ms: string | null }>(
          c,
          'SELECT body, used_ms FROM device_follow_tickets WHERE account_id = $1 AND device_id = $2 AND expires_ms > $3 FOR UPDATE',
          [b.account_id, b.device_id, now],
        )
        if (!row) return null
        const t = JSON.parse(row.body) as FollowTicket
        // Verified at handover; verify again now: the key may have changed or been reset by email in the meantime
        if (t.person_id !== b.person_id || !(await ticketOk(c, ctx, b.account_id, t, now, false))) return null
        if (
          !verifyEd25519(
            t.sign_pub,
            followMessage({
              server,
              device_id: b.device_id,
              account_id: b.account_id,
              person_id: b.person_id,
              nonce: b.nonce,
            }),
            b.signature,
          )
        )
          return null
        const ex = await one<{
          account_id: string | null
          kind: string
          status: string
          sign_public_key: string
          agree_public_key: string
        }>(
          c,
          'SELECT account_id, kind, status, sign_public_key, agree_public_key FROM devices WHERE id = $1 FOR UPDATE',
          [b.device_id],
        )
        const sameKeys = ex && ex.sign_public_key === t.sign_pub && ex.agree_public_key === t.agree_pub
        if (
          ex &&
          ex.account_id === b.account_id &&
          ex.kind === 'pc' &&
          sameKeys &&
          (ex.status === 'active' || ex.status === 'disabled')
        ) {
          // Already in the account (the last claim succeeded and the reply was not received, or it connected by scanning): the ticket is used up and the same reply is returned
          await c.query(
            'UPDATE device_follow_tickets SET used_ms = coalesce(used_ms, $3) WHERE account_id = $1 AND device_id = $2',
            [b.account_id, b.device_id, now],
          )
          return { added: false }
        }
        // The ticket is used but the computer is not in the account (it succeeded and was removed later): it cannot come in with it again
        if (row.used_ms !== null) return null
        // The id is taken (in another account, removed before, not a computer): it cannot follow. Only an unbound offer record that never entered an account is swapped to this key per the ticket
        if (ex && !(ex.status === 'unbound' && ex.account_id === null && ex.kind === 'pc')) return null
        const maxPcs = (await accountLimits(c, b.account_id)).pcs
        const n = (
          await c.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM devices WHERE account_id = $1 AND kind = 'pc' AND status IN ${IN_ACCOUNT}`,
            [b.account_id],
          )
        ).rows[0].n
        if (n >= maxPcs) throw new ApiError(422, 'limit_reached', `An account can have at most ${maxPcs} computers`)
        if (ex) {
          await c.query("UPDATE pc_offers SET status = 'cancelled' WHERE pc_device_id = $1 AND status = 'open'", [
            b.device_id,
          ])
          await c.query(
            `UPDATE devices SET account_id = $2, status = 'active', sign_public_key = $3, agree_public_key = $4, label = $5, platform = $6, created_at_ms = $7
             WHERE id = $1 AND status = 'unbound' AND account_id IS NULL`,
            [b.device_id, b.account_id, t.sign_pub, t.agree_pub, b.label, b.platform ?? null, now],
          )
        } else {
          await c.query(
            `INSERT INTO devices (id, account_id, kind, label, platform, sign_public_key, agree_public_key, status, created_at_ms)
             VALUES ($1, $2, 'pc', $3, $4, $5, $6, 'active', $7)`,
            [b.device_id, b.account_id, b.label, b.platform ?? null, t.sign_pub, t.agree_pub, now],
          )
        }
        await ctx.broker.ensureDevice(b.device_id, randomToken(32))
        // Phones in the ticket: only those still in the account are paired
        const phones = (
          await c.query<{ id: string }>(
            `SELECT id FROM devices WHERE id = ANY ($1) AND account_id = $2 AND kind = 'phone' AND status IN ${IN_ACCOUNT} FOR SHARE`,
            [t.phones, b.account_id],
          )
        ).rows.map((r) => r.id)
        for (const p of phones) {
          paired.push(p)
          await linkPair(ctx, b.account_id, b.device_id, p, c)
        }
        await c.query('UPDATE device_follow_tickets SET used_ms = $3 WHERE account_id = $1 AND device_id = $2', [
          b.account_id,
          b.device_id,
          now,
        ])
        await c.query('INSERT INTO audit_events (account_id, event, at_ms) VALUES ($1, $2, $3)', [
          b.account_id,
          'device.followed',
          now,
        ])
        await recordUserEvent(c, b.account_id, 'user.device_added', now)
        return { added: true }
      })
    } catch (e) {
      // The database rolled back: revoke the pair added on the broker, leaving no permissions wider than the database
      for (const p of paired) await ctx.broker.removePair(b.device_id, p).catch(() => {})
      throw e
    }
    if (!out) throw unauth()
    if (out.added) {
      ctx.warn?.('A computer followed a move to this server')
      // Other devices in the account: borrow a login notice, as when the list gains a device
      await pushToAccount(ctx, b.account_id, b.device_id, { kind: 'login_notice', args: {}, data: {} }).catch(() => {})
    }
    const d = await one<{ id: string; kind: string; label: string; platform: string | null; status: string }>(
      ctx.db,
      'SELECT id, kind, label, platform, status FROM devices WHERE id = $1',
      [b.device_id],
    )
    return reply.code(200).send({ device: d, account_id: b.account_id })
  })
}

/** Scheduled cleanup: expired nonces, expired unused tickets, tickets used 30 days ago */
export async function sweepFollow(ctx: Ctx): Promise<void> {
  const now = ctx.now()
  await q(ctx.db, 'DELETE FROM device_follow_challenges WHERE expires_ms <= $1', [now])
  await q(ctx.db, 'DELETE FROM device_follow_tickets WHERE (used_ms IS NULL AND expires_ms <= $1) OR used_ms <= $2', [
    now,
    now - FOLLOW_KEEP_USED_MS,
  ])
}
