// Access requests, which computers can be used, login notices (pairing protocol v3).
//   Computer (device signature): GET/POST /v1/access-requests, /allow, /deny, /pc-nonce.
//   Phone (session or device signature): GET /v1/access; phone (device signature): /commit, /reveal.
//   Any device (device signature) or phone session: GET /v1/notices.

import { createHash } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { recordUserEvent } from '../audit/user-events.ts'
import { requireDeviceActor } from '../auth/actor.ts'
import { requireSession } from '../auth/routes.ts'
import type { Ctx } from '../context.ts'
import { DEVICE_ID, exactB64, str } from '../context.ts'
import { one, q, rateHit } from '../db.ts'
import { loadDevice } from '../devices/routes.ts'
import { ApiError, bad, conflict, expired, forbidden, notFound, unauth } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { longPoll } from '../longpoll.ts'
import { devicesInAccount, IN_ACCOUNT, linkPair } from '../pairings/service.ts'
import { canonical, safeEqual, verifyEd25519 } from '../security/crypto.ts'
import { commitMessage, pcallowMessage } from '../security/messages.ts'
import { accessBetween, createRequest, isOnline, iso, lastSeenIso, loadRequest, noticesFor } from './service.ts'

const REQUEST_ID = /^ar_[a-f0-9]{24}$/
const REOPEN_PER_HOUR = 30
export const REOPEN_WINDOW_MS = 3600 * 1000

const COMMIT_BYTES = 32
const NONCE_BYTES = 16
const VERSION = /^[a-f0-9]{16}$/

// Long polling: if fetch returns empty, query again every 250 ms until there is a result or time runs out (real time, not the test clock).
// While waiting it takes one slot of this device (BE-26, longpoll.ts).
async function poll<T>(
  ctx: Ctx,
  req: FastifyRequest,
  reply: FastifyReply,
  deviceId: string,
  fetch: () => Promise<T[]>,
): Promise<T[]> {
  return longPoll(ctx, req, reply, deviceId, await fetch(), fetch, (rows) => rows.length > 0)
}

// Response version: a hash of the content (16 hex characters). Next time the client passes ?since=it; if the content is unchanged the request waits, and returns as soon as it changes.
// So that when a request is already waiting, the computer can also long-poll for the phone to commit and reveal; the phone long-polls for the computer's nonce.
const versionOf = (body: unknown) => createHash('sha256').update(canonical(body)).digest('hex').slice(0, 16)
function sinceOf(req: FastifyRequest): string | undefined {
  const s = (req.query as any)?.since
  if (s === undefined) return undefined
  if (typeof s !== 'string' || !VERSION.test(s)) throw bad('Invalid since')
  return s
}
// Long polling with since: recompute every 250 ms and return when the version differs from since or time runs out. While waiting it takes a slot (BE-26).
async function pollChanged<T>(
  ctx: Ctx,
  req: FastifyRequest,
  reply: FastifyReply,
  deviceId: string,
  since: string,
  build: () => Promise<T>,
): Promise<{ body: T; version: string }> {
  const body = await longPoll(ctx, req, reply, deviceId, await build(), build, (b) => versionOf(b) !== since)
  return { body, version: versionOf(body) }
}

// This phone: for a device signature it is the signing one; for a login session it is the one this session registered (POST /v1/phones).
export async function phoneOfRequest(ctx: Ctx, req: FastifyRequest): Promise<any> {
  if (req.headers.authorization) {
    const s = await requireSession(ctx, req)
    const phone = await sessionPhone(ctx, s.account_id, s.family_id)
    if (!phone) throw notFound('This sign-in has not registered a phone yet')
    return phone
  }
  const actor = await requireDeviceActor(ctx, req)
  if (actor.device.kind !== 'phone') throw forbidden('Only a phone can view this')
  return actor.device
}

export async function sessionPhone(ctx: Ctx, accountId: string, familyId: string): Promise<any | undefined> {
  return one(
    ctx.db,
    `SELECT * FROM devices WHERE account_id = $1 AND kind = 'phone' AND session_family = $2 AND status IN ${IN_ACCOUNT} ORDER BY created_at_ms DESC LIMIT 1`,
    [accountId, familyId],
  )
}

async function requirePc(ctx: Ctx, req: FastifyRequest) {
  const actor = await requireDeviceActor(ctx, req)
  if (actor.device.kind !== 'pc') throw forbidden('Only a computer can handle access requests')
  return actor
}

const requestView = (r: any) => ({
  request_id: r.id,
  origin: r.origin,
  phone_device_id: r.phone_device_id,
  phone_label: r.label,
  phone_platform: r.platform,
  phone_sign_public_key: r.sign_public_key,
  phone_agree_public_key: r.agree_public_key,
  login_method: r.login_method ?? null,
  requested_at: iso(r.requested_at_ms),
  phone_commit: r.phone_commit ?? null,
  pc_nonce: r.pc_nonce ?? null,
  phone_nonce: r.phone_nonce ?? null,
})

// Response of the three check-number steps: which step this request has reached now
const safetyView = (r: any) => ({
  request_id: r.id,
  phone_commit: r.phone_commit ?? null,
  pc_nonce: r.pc_nonce ?? null,
  phone_nonce: r.phone_nonce ?? null,
})

async function requirePhoneDevice(ctx: Ctx, req: FastifyRequest) {
  const actor = await requireDeviceActor(ctx, req)
  if (actor.device.kind !== 'phone') throw forbidden('Only a phone can submit the commitment and nonce')
  return actor
}

// The request in the path, and it must belong to this device (a computer is checked against pc_device_id, a phone against phone_device_id); otherwise 404
async function ownRequest(
  ctx: Ctx,
  req: FastifyRequest,
  field: 'pc_device_id' | 'phone_device_id',
  deviceId: string,
): Promise<any> {
  const { id } = req.params as { id: string }
  const r = REQUEST_ID.test(id) ? await loadRequest(ctx, id) : undefined
  if (!r || r[field] !== deviceId) throw notFound()
  return r
}

// A check-number step was not written: read again and say which kind of 409 it is (the other side changed it first under concurrency)
async function stepConflict(
  ctx: Ctx,
  id: string,
  field: 'phone_commit' | 'pc_nonce' | 'phone_nonce',
  before?: 'phone_commit' | 'pc_nonce',
): Promise<never> {
  const r = await loadRequest(ctx, id)
  if (!r || r.status !== 'pending') throw conflict('This request has already been handled')
  if (r[field]) throw conflict(`${field} has already been submitted`)
  if (before && !r[before]) throw conflict(`${before} is missing, wrong order`)
  throw conflict('State does not allow it')
}

export function registerAccessRoutes(app: FastifyInstance, ctx: Ctx): void {
  // ---------- Computer: pending requests (only pending ones are listed, first come first shown) ----------
  // Without since: return at once if something is pending, otherwise wait until there is (the original behaviour).
  // With since (the version from the last response): if the content is the same as then, wait; return when it changed (new request, phone committed, phone revealed, switch).
  app.get('/v1/access-requests', async (req, reply) => {
    const actor = await requirePc(ctx, req)
    checkInput(req)
    const since = sinceOf(req)
    const fetchRows = () =>
      q<any>(
        ctx.db,
        `SELECT r.*, d.label, d.platform, d.sign_public_key, d.agree_public_key
         FROM access_requests r JOIN devices d ON d.id = r.phone_device_id
         WHERE r.pc_device_id = $1 AND r.status = 'pending' AND d.status IN ${IN_ACCOUNT}
         ORDER BY r.requested_at_ms, r.seq`,
        [actor.device_id],
      )
    // The switch may have been changed by this computer itself during long polling: read it again every time
    const build = async (rows?: any[]) => {
      const list = rows ?? (await fetchRows())
      const pc = await loadDevice(ctx, actor.device_id)
      return { requests: list.map(requestView), require_approval: !!pc.require_approval }
    }
    if (since) {
      const { body, version } = await pollChanged(ctx, req, reply, actor.device_id, since, () => build())
      return reply.code(200).send({ ...body, version })
    }
    const body = await build(await poll(ctx, req, reply, actor.device_id, fetchRows))
    return reply.code(200).send({ ...body, version: versionOf(body) })
  })

  // ---------- Check number: phone commits -> computer provides a nonce -> phone reveals, each step only once ----------
  app.post('/v1/access-requests/:id/commit', async (req, reply) => {
    const actor = await requirePhoneDevice(ctx, req)
    checkInput(req)
    const commit = exactB64(req.body, 'phone_commit', COMMIT_BYTES)
    const r = await ownRequest(ctx, req, 'phone_device_id', actor.device_id)
    const done = await q<any>(
      ctx.db,
      "UPDATE access_requests SET phone_commit = $2 WHERE id = $1 AND status = 'pending' AND phone_commit IS NULL RETURNING *",
      [r.id, commit],
    )
    if (done.length !== 1) await stepConflict(ctx, r.id, 'phone_commit')
    return reply.code(200).send(safetyView(done[0]))
  })

  app.post('/v1/access-requests/:id/pc-nonce', async (req, reply) => {
    const actor = await requirePc(ctx, req)
    checkInput(req)
    const nonce = exactB64(req.body, 'pc_nonce', NONCE_BYTES)
    const r = await ownRequest(ctx, req, 'pc_device_id', actor.device_id)
    const done = await q<any>(
      ctx.db,
      "UPDATE access_requests SET pc_nonce = $2 WHERE id = $1 AND status = 'pending' AND phone_commit IS NOT NULL AND pc_nonce IS NULL RETURNING *",
      [r.id, nonce],
    )
    if (done.length !== 1) await stepConflict(ctx, r.id, 'pc_nonce', 'phone_commit')
    return reply.code(200).send(safetyView(done[0]))
  })

  app.post('/v1/access-requests/:id/reveal', async (req, reply) => {
    const actor = await requirePhoneDevice(ctx, req)
    checkInput(req)
    const nonce = exactB64(req.body, 'phone_nonce', NONCE_BYTES)
    const r = await ownRequest(ctx, req, 'phone_device_id', actor.device_id)
    if (r.status !== 'pending' || r.phone_nonce || !r.pc_nonce) await stepConflict(ctx, r.id, 'phone_nonce', 'pc_nonce')
    // Recompute the commitment with the public key registered by this phone (the same one as the phone public key in the request the computer received)
    const expected = createHash('sha256')
      .update(commitMessage(r.id, actor.device.sign_public_key, actor.device.agree_public_key, nonce))
      .digest('base64')
    if (!safeEqual(expected, r.phone_commit)) throw bad('Nonce does not match the commitment')
    const done = await q<any>(
      ctx.db,
      "UPDATE access_requests SET phone_nonce = $2 WHERE id = $1 AND status = 'pending' AND pc_nonce IS NOT NULL AND phone_nonce IS NULL RETURNING *",
      [r.id, nonce],
    )
    if (done.length !== 1) await stepConflict(ctx, r.id, 'phone_nonce', 'pc_nonce')
    return reply.code(200).send(safetyView(done[0]))
  })

  // ---------- Computer: re-initiate for a phone (S17), then continue by calling allow ----------
  app.post('/v1/access-requests', async (req, reply) => {
    const actor = await requirePc(ctx, req)
    checkInput(req)
    const phoneId = str(req.body, 'phone_device_id', { max: 40, pattern: DEVICE_ID })
    const phone = await loadDevice(ctx, phoneId)
    if (
      !phone ||
      phone.kind !== 'phone' ||
      phone.account_id !== actor.account_id ||
      !['active', 'disabled'].includes(phone.status)
    )
      throw notFound('This phone is not in the account')
    const limit = await rateHit(ctx.db, `pc-reopen:${actor.device_id}`, REOPEN_PER_HOUR, REOPEN_WINDOW_MS, ctx.now())
    if (!limit.allowed) throw new ApiError(429, 'rate_limited', 'Too many re-initiations', limit.resetSec)
    const view = await accessBetween(ctx, actor.device, phoneId)
    if (view.paired) throw new ApiError(409, 'already_linked', 'This phone can already use this computer')
    // If one is already pending (e.g. phone_join): do not create another, return that one, and the computer signs it as usual (at most one pending per pair at a time)
    const existed = view.state === 'waiting' || view.state === 'waiting_pc_online'
    const r = await createRequest(ctx, actor.account_id, actor.device_id, phoneId, 'reopen', null)
    return reply.code(existed ? 200 : 201).send(
      requestView({
        ...r,
        label: phone.label,
        platform: phone.platform,
        sign_public_key: phone.sign_public_key,
        agree_public_key: phone.agree_public_key,
      }),
    )
  })

  // ---------- Computer: allow (sign pp-pcallow-v1) ----------
  app.post('/v1/access-requests/:id/allow', async (req, reply) => {
    const actor = await requirePc(ctx, req)
    checkInput(req)
    const { id } = req.params as { id: string }
    const signature = str(req.body, 'signature', { max: 128 })
    const r = REQUEST_ID.test(id) ? await loadRequest(ctx, id) : undefined
    if (!r || r.pc_device_id !== actor.device_id) throw notFound()
    const phone = await loadDevice(ctx, r.phone_device_id)
    if (r.status === 'cancelled' || !phone || phone.status === 'revoked') throw expired('This phone has been removed from the account')
    if (r.status !== 'pending') throw conflict('This request has already been handled')
    const message = pcallowMessage(r.id, actor.device_id, phone.id, phone.sign_public_key, phone.agree_public_key)
    if (!verifyEd25519(actor.device.sign_public_key, message, signature)) throw unauth('Invalid signature for allow')
    // Allow and removing a phone are serialized: in one transaction first take a shared lock on the account and phone rows (only a phone still in the account counts), then change the request, create the pairing and ACL, then commit.
    //   If removal (revokeDevice, including the password change transaction) changed the phone row first (or the password change transaction locked the account first): wait for its commit here, see it is removed, answer 410, and create no pairing.
    //   If this gets the lock first: removal waits for this commit when it changes the phone row (when the password change transaction locks the account), and then revokes the pairing (revokeDevice changes the row first, revokes pairings after), so the new pair is revoked too.
    // Earlier, changing the request and creating the pairing were two steps without locking the phone, so a pairing could be written after removal had checked pairings, leaving an active pairing and ACL.
    const client = await ctx.db.connect()
    let paired = false
    try {
      await client.query('BEGIN')
      // Lock order is the same as elsewhere: account -> device. First take a shared lock on the account row: when a password change or reset transaction holds the account lock, this queues behind it;
      // without locking the account first, the foreign key check when creating the pairing also needs the account row lock, and would deadlock against the password change transaction (holding the account lock, waiting for the phone row).
      await client.query('SELECT id FROM accounts WHERE id = $1 FOR SHARE', [actor.account_id])
      const still = await client.query(
        "SELECT id FROM devices WHERE id = $1 AND status IN ('active', 'disabled') FOR SHARE",
        [phone.id],
      )
      if (still.rowCount !== 1) throw expired('This phone has been removed from the account')
      const decided = await client.query(
        "UPDATE access_requests SET status = 'allowed', pc_signature = $2, decided_at_ms = $3 WHERE id = $1 AND status = 'pending' RETURNING id",
        [r.id, signature, ctx.now()],
      )
      if (decided.rowCount !== 1) throw conflict('This request has already been handled')
      paired = true
      await linkPair(ctx, actor.account_id, actor.device_id, phone.id, client)
      await recordUserEvent(client, actor.account_id, 'user.access_allowed', ctx.now())
      await client.query('COMMIT')
    } catch (err) {
      // If the broker already added the ACL for this pair, revoke it (the database rolled back; do not leave permissions wider than the database)
      if (paired) await ctx.broker.removePair(actor.device_id, phone.id).catch(() => {})
      await client.query('ROLLBACK').catch(() => {})
      throw err
    } finally {
      client.release()
    }
    return reply.code(200).send({ request_id: r.id, status: 'allowed', phone_device_id: phone.id })
  })

  // ---------- Computer: deny ----------
  app.post('/v1/access-requests/:id/deny', async (req, reply) => {
    const actor = await requirePc(ctx, req)
    checkInput(req)
    const { id } = req.params as { id: string }
    const r = REQUEST_ID.test(id) ? await loadRequest(ctx, id) : undefined
    if (!r || r.pc_device_id !== actor.device_id) throw notFound()
    const phone = await loadDevice(ctx, r.phone_device_id)
    if (r.status === 'cancelled' || !phone || phone.status === 'revoked') throw expired('This phone has been removed from the account')
    if (r.status !== 'pending') throw conflict('This request has already been handled')
    const decided = await q(
      ctx.db,
      "UPDATE access_requests SET status = 'denied', decided_at_ms = $2 WHERE id = $1 AND status = 'pending' RETURNING id",
      [r.id, ctx.now()],
    )
    if (decided.length !== 1) throw conflict('This request has already been handled')
    await recordUserEvent(ctx.db, actor.account_id, 'user.access_denied', ctx.now())
    return reply.code(200).send({ request_id: r.id, status: 'denied' })
  })

  // ---------- Phone: the situation on each computer ----------
  // With ?since=last version&wait=seconds: if the content is unchanged wait (for the computer to provide a nonce, for allow), return when it changes. Without since return at once.
  app.get('/v1/access', async (req, reply) => {
    const phone = await phoneOfRequest(ctx, req)
    checkInput(req)
    const since = sinceOf(req)
    const build = async () => {
      const pcs = await devicesInAccount(ctx, phone.account_id, 'pc')
      const out = []
      for (const pc of pcs) {
        const v = await accessBetween(ctx, pc, phone.id)
        // The check number looks only at the pending request (when active, request is the one already allowed, and is not given)
        const pending = v.request?.status === 'pending' ? v.request : null
        out.push({
          pc_device_id: pc.id,
          label: pc.label,
          online: isOnline(ctx, pc),
          last_seen_at: lastSeenIso(pc.last_seen_ms),
          require_approval: !!pc.require_approval,
          state: v.state,
          request_id: v.request?.id ?? null,
          pc_sign_public_key: pc.sign_public_key,
          pc_agree_public_key: pc.agree_public_key,
          pc_signature: v.pc_signature,
          // Where the pending request came from: for phone_join (when the switch is on) and reopen (regardless of the switch) the phone goes through the three check steps; pc_join is not checked and is ticked on the computer
          origin: pending?.origin ?? null,
          committed: !!pending?.phone_commit,
          pc_nonce: pending?.pc_nonce ?? null,
        })
      }
      return { pcs: out }
    }
    if (since) {
      const { body, version } = await pollChanged(ctx, req, reply, phone.id, since, build)
      // While waiting, this phone may have been removed (password change, password reset, device removal): check again before returning the result,
      // and if it is no longer in the account (a device signature needs active; a login session needs the session still there and the phone in the account) answer 403 and give no computer list.
      const now = await loadDevice(ctx, phone.id)
      const viaSession = !!req.headers.authorization
      const inAccount =
        now &&
        now.account_id === phone.account_id &&
        (viaSession ? ['active', 'disabled'].includes(now.status) : now.status === 'active')
      // device_removed is carried only when really removed (revoked, changed account, gone); a device-signature credential that has just expired (disabled) still gets a plain 403 without it, and a new challenge is enough
      if (!inAccount) {
        const removed = !now || now.status === 'revoked' || now.account_id !== phone.account_id
        throw forbidden('This device has been removed from the account', removed ? 'device_removed' : undefined)
      }
      if (viaSession) await requireSession(ctx, req)
      return reply.code(200).send({ ...body, version })
    }
    const body = await build()
    return reply.code(200).send({ ...body, version: versionOf(body) })
  })

  // ---------- Login notices (cursor + optional long polling) ----------
  app.get('/v1/notices', async (req, reply) => {
    // Authenticate before validating parameters (BE-43): without signing in, bad parameters also get 401
    let device: any
    if (req.headers.authorization) {
      device = await phoneOfRequest(ctx, req)
    } else {
      device = (await requireDeviceActor(ctx, req)).device
    }
    checkInput(req)
    const query = (req.query ?? {}) as any
    const afterRaw = query.after ?? '0'
    if (typeof afterRaw !== 'string' || !/^\d{1,18}$/.test(afterRaw)) throw bad('Invalid after')
    const after = Number(afterRaw)
    const rows = await poll(ctx, req, reply, device.id, () => noticesFor(ctx, device.id, after))
    return reply.code(200).send({
      notices: rows.map((n) => ({
        notice_id: n.id,
        kind: 'login',
        phone_device_id: n.phone_device_id,
        phone_label: n.label,
        phone_platform: n.platform,
        login_method: n.login_method ?? null,
        at: iso(n.created_at_ms),
      })),
      next: rows.length ? String(rows[rows.length - 1].seq) : String(after),
    })
  })
}
