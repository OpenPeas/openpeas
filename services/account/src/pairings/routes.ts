// Pairing routes (app version v3).
//   Computer (not signed in): offer a code, check the code's status (device signature).
//   Phone (login session): connect by scanning.
//   The computer allowing a phone's access request is in ../access/routes.ts.

import type { FastifyInstance } from 'fastify'
import type { PoolClient } from 'pg'
import { createRequest } from '../access/service.ts'
import { verifyDeviceRequest } from '../auth/actor.ts'
import { requireSession } from '../auth/routes.ts'
import type { Ctx } from '../context.ts'
import { DEVICE_ID, keyB64, optStr, str } from '../context.ts'
import { one, q, rateHit } from '../db.ts'
import { loadDevice } from '../devices/routes.ts'
import { ApiError, conflict, expired, forbidden, notFound, unauth } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { longPoll } from '../longpoll.ts'
import { randomId, randomToken } from '../security/crypto.ts'
import {
  accountEmail,
  accountLimits,
  countInAccount,
  IN_ACCOUNT,
  linkPair,
  OFFER_TTL_MS,
  offerStatus,
} from './service.ts'

const iso = (ms: number | string) => new Date(Number(ms)).toISOString()

import { lastSeenIso } from '../access/service.ts'
import { recordUserEvent } from '../audit/user-events.ts'

// Offering a code needs no sign-in: 30 per hour per IP.
export const OFFERS_PER_IP_HOUR = 30
export const OFFER_IP_WINDOW_MS = 3600 * 1000

async function loadOffer(ctx: Ctx, id: string): Promise<any | undefined> {
  return one(ctx.db, 'SELECT * FROM pc_offers WHERE id = $1', [id])
}

export function registerPairingRoutes(app: FastifyInstance, ctx: Ctx): void {
  // ---------- Computer: offer a code (not signed in) ----------
  app.post('/v1/pc-offers', async (req, reply) => {
    checkInput(req)
    const body: any = req.body
    const pcId = str(body, 'pc_device_id', { max: 40, pattern: DEVICE_ID })
    const signPub = keyB64(body, 'sign_public_key')
    const agreePub = keyB64(body, 'agree_public_key')
    const label = str(body, 'label', { min: 1, max: 40 })
    const platform = optStr(body, 'platform', 20) ?? null

    const ip = ctx.clientIp(req)
    const limit = await rateHit(ctx.db, `ip-offer:${ip}`, OFFERS_PER_IP_HOUR, OFFER_IP_WINDOW_MS, ctx.now())
    if (!limit.allowed) throw new ApiError(429, 'rate_limited', 'Too many code offers', limit.resetSec)

    const now = ctx.now()
    const id = randomId('o')
    const expires = now + OFFER_TTL_MS
    // Replacing the code: all earlier unscanned codes of this computer are voided, then a new one is created.
    const putOffer = async (db: Pick<PoolClient, 'query'>) => {
      await db.query("UPDATE pc_offers SET status = 'cancelled' WHERE pc_device_id = $1 AND status = 'open'", [pcId])
      await db.query(
        `INSERT INTO pc_offers (id, pc_device_id, status, expires_at_ms, created_at_ms) VALUES ($1,$2,'open',$3,$4)`,
        [id, pcId, expires, now],
      )
    }
    // This computer already exists: in one transaction first lock the device row (FOR KEY SHARE), then create the code. When the scheduled cleanup deletes unbound computers that have not offered a code for a long time
    // it takes this row with FOR UPDATE SKIP LOCKED (BE-47, sweep.ts), so the two do not collide: if cleanup gets it first, this waits for the deletion, reads nothing and builds it as a new computer;
    // if this gets it first, cleanup skips this computer.
    const client = await ctx.db.connect()
    let done = false
    try {
      await client.query('BEGIN')
      const dev = (await client.query('SELECT * FROM devices WHERE id = $1 FOR KEY SHARE', [pcId])).rows[0]
      if (dev) {
        if (dev.kind !== 'pc' || dev.sign_public_key !== signPub || dev.agree_public_key !== agreePub)
          throw conflict('This computer id has already been used, use a new id')
        if (dev.status === 'revoked') throw conflict('This computer has been removed from the account, offer a code again with a new computer id')
        // Time of the latest code offer: the scheduled cleanup uses it to judge whether an unbound computer offered a code in the last 7 days (BE-47, sweep.ts)
        await client.query('UPDATE devices SET last_offer_ms = $2 WHERE id = $1', [pcId, now])
        await putOffer(client)
        done = true
      }
      await client.query('COMMIT')
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      throw err
    } finally {
      client.release()
    }
    // New computer: only the device record is created, with no identity on the broker (BE-47). An unbound computer cannot get a relay credential (403); the identity is created when the scan joins the account (claim below).
    if (!done) {
      await q(
        ctx.db,
        `INSERT INTO devices (id, account_id, kind, label, platform, sign_public_key, agree_public_key, status, created_at_ms, last_offer_ms)
         VALUES ($1,NULL,'pc',$2,$3,$4,$5,'unbound',$6,$6)`,
        [pcId, label, platform, signPub, agreePub, now],
      )
      await putOffer(ctx.db)
    }
    return reply.code(201).send({ offer_id: id, expires_at: iso(expires) })
  })

  // ---------- Computer: look at its own code (device signature, long polling possible) ----------
  app.get('/v1/pc-offers/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const device = await verifyDeviceRequest(ctx, req)
    checkInput(req)
    const first = await loadOffer(ctx, id)
    if (!first || first.pc_device_id !== device.id) throw notFound()
    // If the code has not been scanned yet, wait (up to 25 seconds), taking one of this computer's long-poll slots (BE-26, longpoll.ts)
    // While waiting the code may be deleted (on account deletion, BE-13): if it cannot be read treat it as ended and answer 404
    const offer = await longPoll(
      ctx,
      req,
      reply,
      device.id,
      first,
      () => loadOffer(ctx, id),
      (o) => !o || offerStatus(o, ctx.now()) !== 'open',
    )
    if (!offer) throw notFound()
    const status = offerStatus(offer, ctx.now())
    const view: any = { offer_id: offer.id, status, expires_at: iso(offer.expires_at_ms), claimed: null }
    if (status === 'claimed' && offer.claimed_phone_id) {
      const phone = await loadDevice(ctx, offer.claimed_phone_id)
      // Other phones in the account: when scanning, a pc_join request is created for each, and the computer ticks them on the "connected" screen (S3). Only pending ones are listed.
      const others = await q<any>(
        ctx.db,
        `SELECT r.id AS request_id, d.id, d.label, d.platform, d.sign_public_key, d.agree_public_key, d.last_seen_ms
         FROM access_requests r JOIN devices d ON d.id = r.phone_device_id
         WHERE r.pc_device_id = $1 AND r.origin = 'pc_join' AND r.status = 'pending' AND d.status IN ('active', 'disabled')
         ORDER BY r.seq`,
        [device.id],
      )
      // At the start of long polling the computer was not yet attached to an account (unbound) and was scanned while waiting: read again, or account_email would be null
      const accountId = (await loadDevice(ctx, device.id))?.account_id ?? null
      view.claimed = {
        phone_device_id: phone.id,
        phone_label: phone.label,
        phone_sign_public_key: phone.sign_public_key,
        phone_agree_public_key: phone.agree_public_key,
        account_email: accountId ? await accountEmail(ctx, accountId) : null,
        other_phones: others.map((o) => ({
          request_id: o.request_id,
          phone_device_id: o.id,
          phone_label: o.label,
          phone_platform: o.platform,
          phone_sign_public_key: o.sign_public_key,
          phone_agree_public_key: o.agree_public_key,
          last_seen_at: lastSeenIso(o.last_seen_ms),
        })),
      }
    }
    return reply.code(200).send(view)
  })

  // ---------- Phone: connect by scanning (login session) ----------
  app.post('/v1/pc-offers/:id/claim', async (req, reply) => {
    const s = await requireSession(ctx, req)
    checkInput(req)
    const { id } = req.params as { id: string }
    const body: any = req.body
    const phoneId = str(body, 'phone_device_id', { max: 40, pattern: DEVICE_ID })

    const offer = await loadOffer(ctx, id)
    if (!offer) throw notFound('Code does not exist')
    const now = ctx.now()
    if (offer.status === 'claimed') throw conflict('This code has already been scanned')
    if (offerStatus(offer, now) !== 'open') throw expired('The code has expired, scan the one the computer shows now')

    const pc = await loadDevice(ctx, offer.pc_device_id)
    if (!pc || pc.status === 'revoked') throw conflict('This computer has been removed from the account, offer a new code on the computer')
    if (pc.account_id === s.account_id) throw new ApiError(409, 'already_linked', 'This computer is already in your account')
    if (pc.account_id) throw new ApiError(409, 'other_account', 'This computer is in another account')

    const phone = await loadDevice(ctx, phoneId)
    if (!phone || phone.account_id !== s.account_id) throw notFound('Phone does not exist')
    if (phone.status !== 'active') throw forbidden('This phone is not in the account')
    // The limit is the account's own (an admin can change it, BE-55); 5 if not changed
    const maxPcs0 = (await accountLimits(ctx.db, s.account_id)).pcs
    if ((await countInAccount(ctx, s.account_id, 'pc')) >= maxPcs0)
      throw new ApiError(422, 'limit_reached', `An account can have at most ${maxPcs0} computers`)

    // Entering the account is one transaction: first lock the computer row (FOR KEY SHARE, so the scheduled cleanup cannot get it and will not delete it or its broker identity meanwhile, BE-47),
    // then create its identity on the broker (reusing an existing one: left over from an earlier code offer, from a scan that did not succeed, or from a cleanup that deleted the broker side but not the database),
    // and finally mark the code and update the computer. If the broker fails everything rolls back: the code stays open and the computer stays unbound, and scanning again is enough.
    const client = await ctx.db.connect()
    let paired = false
    try {
      await client.query('BEGIN')
      // Lock the account row first, then count computers (the earlier count outside the transaction could exceed 5 when several codes are scanned at once).
      // Lock order is the same as phone registration: account -> device.
      // First check that the computer is still unbound, then count (fixed order: "already scanned" 409 comes before "computer limit reached" 422):
      // when the same code is scanned twice at once and the account had 4 computers, the later one must get 409, not 422 because the earlier one just made the count 5.
      await client.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [s.account_id])
      // After getting the lock, check the session and the scanning phone again (as in phone registration): while queued, a password change or reset may have revoked this session
      // and removed this phone from the account. Session revoked: 401; phone no longer in the account: 403.
      const alive = await client.query(
        'SELECT 1 FROM sessions WHERE family_id = $1 AND revoked_at_ms IS NULL LIMIT 1',
        [s.family_id],
      )
      if (alive.rowCount !== 1) throw unauth()
      // Take a row lock (as in allow): removing this phone alone (revokeDevice changes this row first) queues behind this commit, then revokes pairings, so the newly created pair is revoked too
      const stillPhone = await client.query(
        "SELECT 1 FROM devices WHERE id = $1 AND account_id = $2 AND status = 'active' FOR SHARE",
        [phoneId, s.account_id],
      )
      if (stillPhone.rowCount !== 1) throw forbidden('This phone is not in the account')
      const locked = await client.query(
        "SELECT id FROM devices WHERE id = $1 AND status = 'unbound' AND account_id IS NULL FOR KEY SHARE",
        [pc.id],
      )
      if (locked.rowCount !== 1) throw conflict('This code has already been scanned')
      const pcCount = await client.query(
        `SELECT count(*)::int AS n FROM devices WHERE account_id = $1 AND kind = 'pc' AND status IN ${IN_ACCOUNT}`,
        [s.account_id],
      )
      const maxPcs = (await accountLimits(client, s.account_id)).pcs
      if (pcCount.rows[0].n >= maxPcs) throw new ApiError(422, 'limit_reached', `An account can have at most ${maxPcs} computers`)
      await ctx.broker.ensureDevice(pc.id, randomToken(32))
      // Atomically mark the code as scanned: a concurrent second scan fails here.
      const claimed = await client.query(
        "UPDATE pc_offers SET status = 'claimed', claimed_phone_id = $2, claimed_at_ms = $3 WHERE id = $1 AND status = 'open' RETURNING id",
        [id, phoneId, now],
      )
      if (claimed.rowCount !== 1) throw conflict('This code has already been scanned')
      // created_at_ms becomes the time of entering the account: the record created at code offer belongs to no account yet, and the device list's "joined the account" comes from here.
      // Only unbound ones are changed: the FOR KEY SHARE above is a shared lock, which two accounts scanning two codes of this computer at once both get;
      // this statement queues, and the later one sees it is already bound, updates 0 rows, rolls everything back and answers 409 (the code is not used up).
      const bound = await client.query(
        "UPDATE devices SET account_id = $2, status = 'active', created_at_ms = $3 WHERE id = $1 AND status = 'unbound' AND account_id IS NULL",
        [pc.id, s.account_id, now],
      )
      if (bound.rowCount !== 1) throw conflict('This computer was just scanned into an account by another phone')
      // Pairing and creating requests for other phones also happen in this transaction, holding the account lock: it used to be done after the commit,
      // and a phone removed by a password change in between would get an active pairing and ACL created again.
      // The scanning phone: scanned = allowed, so pair directly; the public key comes from the QR code.
      paired = true
      await linkPair(ctx, s.account_id, pc.id, phoneId, client)
      // Other phones in the account: one pc_join request each, not paired yet, waiting for the computer to tick them on the "connected" screen (S3).
      const others = await client.query(
        `SELECT id FROM devices WHERE account_id = $1 AND kind = 'phone' AND status IN ${IN_ACCOUNT} AND id <> $2 ORDER BY created_at_ms`,
        [s.account_id, phoneId],
      )
      for (const other of others.rows) await createRequest(ctx, s.account_id, pc.id, other.id, 'pc_join', null, client)
      await recordUserEvent(client, s.account_id, 'user.device_added', now)
      await client.query('COMMIT')
    } catch (err) {
      // If the broker already added the ACL for this pair, revoke it (the database rolled back; do not leave permissions wider than the database)
      if (paired) await ctx.broker.removePair(pc.id, phoneId).catch(() => {})
      await client.query('ROLLBACK').catch(() => {})
      throw err
    } finally {
      client.release()
    }
    const row = await loadDevice(ctx, pc.id)
    return reply.code(200).send({
      status: 'claimed',
      pc: { id: row.id, kind: row.kind, label: row.label, platform: row.platform, status: row.status },
    })
  })
}
