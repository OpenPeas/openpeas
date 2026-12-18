// Device routes: phone registration (POST /v1/phones), credential challenge and token, list, rename, remove (revoke), disabling on credential expiry.
// Computers are not registered here: for a computer offering a code see pairings/routes.ts.

import { randomInt } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import { accessBetween, createRequest, isOnline, pushLoginNotices, recordLoginNotices } from '../access/service.ts'
import { assertAccountActive } from '../admin/disabled.ts'
import { recordUserEvent } from '../audit/user-events.ts'
import { requireActor } from '../auth/actor.ts'
import { requireSession } from '../auth/routes.ts'
import type { Ctx } from '../context.ts'
import { DEVICE_ID, keyB64, optStr, str } from '../context.ts'
import { type Db, one, q, rateHit } from '../db.ts'
import { ApiError, bad, forbidden, notFound, unauth } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { idempotent } from '../idempotency.ts'
import { accountLimits, IN_ACCOUNT, revokeDevice } from '../pairings/service.ts'
import { randomToken, verifyEd25519 } from '../security/crypto.ts'
import { challengeMessage } from '../security/messages.ts'

export const SWITCH_AUDIT_PER_HOUR = 30
export const SWITCH_AUDIT_WINDOW_MS = 3600_000

const HOUR = 3600 * 1000
export const CHALLENGE_TTL_MS = 60 * 1000
// Device challenges need no sign-in: at most 600 per minute per IP (BE-47). Quota is reserved first, then the device is looked up and the challenge created; devices not found count too.
export const CHALLENGES_PER_IP_MIN = 600
export const CHALLENGE_IP_WINDOW_MS = 60 * 1000
const CREDENTIAL_TTL_MS = 24 * HOUR

export const publicDevice = (r: any) => ({
  id: r.id,
  kind: r.kind,
  label: r.label,
  platform: r.platform,
  status: r.status,
  last_seen_at: r.last_seen_ms ? new Date(Math.floor(Number(r.last_seen_ms) / HOUR) * HOUR).toISOString() : null,
  // When it entered the account (the phone's "joined the account"): for a phone, at registration; for a computer, when scanned (created_at_ms is rewritten at scan time).
  joined_at: r.account_id && r.created_at_ms ? new Date(Number(r.created_at_ms)).toISOString() : null,
  // Computer's switch "a new phone needs my approval": only computers have it
  ...(r.kind === 'pc' ? { require_approval: !!r.require_approval } : {}),
})

export async function loadDevice(ctx: Ctx, id: string): Promise<any | undefined> {
  // A web sign-in has no keys, so it cannot be used to sign and needs a challenge
  return one(ctx.db, "SELECT * FROM devices WHERE id = $1 AND kind <> 'web'", [id])
}

// Issues a new MQTT credential: changes to a new password (the old one is invalid at once) and makes sure the client is enabled on the broker.
// Serialized with device removal: in one transaction first update the device row (only those still in the account: active, disabled),
// holding this row's lock go to the broker to change the password and enable, and finally commit.
//   Removal (revokeDevice, including the password change transaction) changed this row first: wait here for its commit, then see revoked, update 0 rows, answer 403, and leave the broker alone.
//   If this gets the row lock first: removal waits for this commit, then disables on the broker (revokeDevice changes the row first, disables after), so enabling is never later than disabling.
// It used to enable on the broker first and then unconditionally set back to active, which queued behind the password change transaction could turn revoked back to active.
export async function issueCredential(
  ctx: Ctx,
  device: any,
): Promise<{ mqtt_username: string; mqtt_password: string; expires_at: string; refresh_after: string }> {
  const password = randomToken(32)
  const now = ctx.now()
  const expires = now + CREDENTIAL_TTL_MS
  // Refresh at a random time between 2 and 6 hours before expiry, so all devices do not refresh at once.
  const lead = randomInt(2 * HOUR, 6 * HOUR)
  const client = await ctx.db.connect()
  try {
    await client.query('BEGIN')
    const marked = await client.query(
      "UPDATE devices SET status = 'active', cred_expires_ms = $2, last_seen_ms = $3 WHERE id = $1 AND status IN ('active', 'disabled')",
      [device.id, expires, now],
    )
    if (marked.rowCount !== 1) throw forbidden('This device has been removed from the account', 'device_removed')
    await ctx.broker.setPassword(device.id, password)
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
  return {
    mqtt_username: device.id,
    mqtt_password: password,
    expires_at: new Date(expires).toISOString(),
    refresh_after: new Date(expires - lead).toISOString(),
  }
}

// Devices whose credential expired: disabled on the broker; the device must challenge again to recover.
// Each one in a transaction first updates the device row, then disables on the broker (same as issueCredential):
// only those still active whose credential is expired; ones queued behind a removal (set to revoked) or a credential renewal update 0 rows, are skipped, and the broker is left alone.
// It used to disable first and then unconditionally set to disabled, which would turn a just-removed phone back to disabled (counted as "in the account"), and then it could get a credential and become active again.
export async function sweepExpiredCredentials(ctx: Ctx): Promise<number> {
  const rows = await q<any>(ctx.db, "SELECT id FROM devices WHERE status = 'active' AND cred_expires_ms < $1", [
    ctx.now(),
  ])
  let done = 0
  for (const r of rows) {
    const client = await ctx.db.connect()
    try {
      await client.query('BEGIN')
      const marked = await client.query(
        "UPDATE devices SET status = 'disabled' WHERE id = $1 AND status = 'active' AND cred_expires_ms < $2",
        [r.id, ctx.now()],
      )
      if (marked.rowCount === 1) {
        await ctx.broker.disable(r.id)
        done++
      }
      await client.query('COMMIT')
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      throw err
    } finally {
      client.release()
    }
  }
  return done
}

// Challenge: a one-time nonce valid for 60 seconds. Shared by credentials and device-signature requests.
export async function newChallenge(ctx: Ctx, deviceId: string): Promise<{ nonce: string; expires_at: string }> {
  const nonce = randomToken(24)
  const exp = ctx.now() + CHALLENGE_TTL_MS
  await q(ctx.db, 'INSERT INTO device_challenges (nonce, device_id, expires_at_ms, used) VALUES ($1,$2,$3,false)', [
    nonce,
    deviceId,
    exp,
  ])
  return { nonce, expires_at: new Date(exp).toISOString() }
}

// Consume a challenge (marked used whether or not the signature is right, to stop online guessing). Returns whether it was a valid challenge.
export async function consumeChallenge(ctx: Ctx, deviceId: string, nonce: string): Promise<boolean> {
  const rows = await q(
    ctx.db,
    'UPDATE device_challenges SET used = true WHERE nonce = $1 AND device_id = $2 AND used = false AND expires_at_ms > $3 RETURNING nonce',
    [nonce, deviceId, ctx.now()],
  )
  return rows.length === 1
}

// Phone registration (POST /v1/phones): signing in enters the account, directly active.
//   A phone already in this account (signed out and in again): 200, no notice, no request, and earlier requests and pairings stay as they were (S13).
//   A new device: at 5 devices 422 with the phones list (S16); otherwise create the device, create a phone_join request for each computer, and send a login notice to the other devices. 201.
function registerPhoneRoutes(app: FastifyInstance, ctx: Ctx): void {
  app.post('/v1/phones', async (req, reply) => {
    const s = await requireSession(ctx, req)
    checkInput(req)
    const body: any = req.body
    const id = str(body, 'device_id', { max: 40, pattern: DEVICE_ID })
    const signPub = keyB64(body, 'sign_public_key')
    const agreePub = keyB64(body, 'agree_public_key')
    const label = str(body, 'label', { min: 1, max: 40 })
    const platform = optStr(body, 'platform', 20) ?? null
    // Which method was used to sign in this time (shown in the login notice and the allow dialog on the computer): the server takes it from the session and never uses the login_method the client reports (to stop a thief claiming the method the user commonly uses)
    const loginMethod = s.provider

    // One session (session_family) has at most one phone in the account (active, disabled) at a time: the "current phone" kept when the password is changed
    // is the only phone of this session. If this session already has a phone in the account and it is not this id: 409. A phone already removed (revoked) does not count and a new id may register.
    // Checked only while holding the account lock (registration, password change and scan all lock this row), so concurrency cannot bypass it.
    const familyTaken = async (db: pg.PoolClient) => {
      const other = await db.query(
        `SELECT 1 FROM devices WHERE session_family = $1 AND kind = 'phone' AND status IN ${IN_ACCOUNT} AND id <> $2 LIMIT 1`,
        [s.family_id, id],
      )
      if ((other.rowCount ?? 0) > 0) throw new ApiError(409, 'session_has_phone', 'This sign-in has already registered another phone')
    }
    // This id already has a device: if it is this phone of this account answer 200 new:false (S13), otherwise 409. Checked only inside the transaction after taking the account lock.
    const already = async (existing: any, db: pg.PoolClient) => {
      if (
        existing.account_id !== s.account_id ||
        existing.kind !== 'phone' ||
        existing.sign_public_key !== signPub ||
        existing.agree_public_key !== agreePub
      ) {
        throw new ApiError(409, 'device_id_taken', 'This phone id has already been used')
      }
      // A phone that was removed must come back with a new device id (S14)
      if (existing.status === 'revoked')
        throw new ApiError(409, 'device_revoked', 'This phone has been removed from the account, sign in again with a new device id')
      // Re-attaching to this session: "register again" compares only the public key and does not prove possession of the private key (the computer can see the public key, and so can a thief).
      // If this device's original session still has a live (not revoked, not expired) session that is not this one: 409 device_id_taken, no re-attaching. Otherwise a thief could re-attach the victim's phone to their own session
      // (when the victim changes the password it would be treated as another phone and removed), or attach their own phone to the victim's session (when the password changes it would be treated as "the current phone" and kept).
      // After a normal sign-out (session revoked), a password change or reset (all other sessions revoked), or session expiry, the original session has nothing alive, and re-attaching goes ahead as usual.
      // Use device_id_taken, not session_has_phone: on receiving it the phone clears its local identity and re-enters the account with a new id, so there is a way forward;
      // with session_has_phone the phone just shows an error, and if the original session stays alive (e.g. after a reinstall the keychain identity is still there and the token lost) it can never get in.
      if (existing.session_family && existing.session_family !== s.family_id) {
        // "Alive" = not revoked and the refresh token not expired: a phone whose session expired naturally after 30 days without opening the app signs in again with the original id and gets 200 as usual (S13)
        const live = await db.query(
          'SELECT 1 FROM sessions WHERE family_id = $1 AND revoked_at_ms IS NULL AND refresh_expires_ms > $2 LIMIT 1',
          [existing.session_family, ctx.now()],
        )
        if ((live.rowCount ?? 0) > 0)
          throw new ApiError(409, 'device_id_taken', 'This phone is signed in under another sign-in, use a new device id')
      }
      await familyTaken(db)
      await q(db, 'UPDATE devices SET session_family = $2 WHERE id = $1', [id, s.family_id])
      return { status: 200, body: { device: publicDevice(existing), new: false } }
    }
    const out = await idempotent(ctx, req, s.account_id, 'POST /v1/phones', async () => {
      // It used to look up the id once outside the transaction and go straight to "already exists" if present: that changed session_family outside the account lock and the "one session, one phone" check could be bypassed concurrently, so it was removed
      const now = ctx.now()
      // Entering the account happens in one transaction:
      //   1. Lock the account row; registrations for the same account queue (account already deleted: 401).
      //      Check the id inside the lock first: when the same phone registers simultaneously (tapping sign-in repeatedly), the later one waits for the earlier to commit and takes the "already exists" path, 200 new:false,
      //      not 409 (the phone clears its local identity on 409). Then count the phones; at the limit 422 (concurrency cannot bypass 5 devices).
      //   2. Create the device; if the id is taken by another account at the same time (primary key conflict) answer 409.
      //   3. Create a phone_join request for each computer and record login notices for the other devices (committed or rolled back together with creating the device; a retry fills them in).
      //   4. Finally create the identity on the broker: first reclaim an old identity of the same name (the database has no such device, so one with the same name can only be left over), then create.
      // If any step fails everything rolls back; if the broker was touched, reclaim once more (a command that ran halfway, or ran but whose reply was lost, leaves nothing behind).
      // The reclaim happens before ROLLBACK, while the account lock is still held: after releasing it a queued retry for the same account may already have created an identity of the same name, and a late reclaim would delete it. Pushes happen after the commit.
      const client = await ctx.db.connect()
      let touchedBroker = false
      try {
        await client.query('BEGIN')
        const locked = await client.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [s.account_id])
        if (locked.rowCount !== 1) throw unauth()
        // While queued for the lock this session may have been revoked (password change or reset revokes sessions under the same lock, removing other phones, BE-07):
        // check again after getting the lock, and answer 401 if revoked, so it cannot register a phone after removal.
        const alive = await client.query(
          'SELECT 1 FROM sessions WHERE family_id = $1 AND revoked_at_ms IS NULL LIMIT 1',
          [s.family_id],
        )
        if (alive.rowCount !== 1) throw unauth()
        const mine = await one<any>(client, 'SELECT * FROM devices WHERE id = $1', [id])
        if (mine) {
          const r = await already(mine, client)
          await client.query('COMMIT')
          return r
        }
        await familyTaken(client)
        const phones = await q<any>(
          client,
          `SELECT * FROM devices WHERE account_id = $1 AND kind = 'phone' AND status IN ${IN_ACCOUNT} ORDER BY created_at_ms`,
          [s.account_id],
        )
        // The limit is the account's own (an admin can change it, BE-55); 5 if not changed
        const maxPhones = (await accountLimits(client, s.account_id)).phones
        if (phones.length >= maxPhones) {
          // Ones offline for the longest come first (APN5); this result is not cached: after removing one, a retry with the same Idempotency-Key must succeed
          const list = phones
            .map((p) => ({
              id: p.id,
              label: p.label,
              last_seen_at: publicDevice(p).last_seen_at,
              _t: Number(p.last_seen_ms ?? 0),
            }))
            .sort((a, b) => a._t - b._t)
            .map(({ _t, ...p }) => p)
          throw new ApiError(422, 'limit_reached', `An account can have at most ${maxPhones} phones, remove one first`, undefined, {
            phones: list,
          })
        }
        const inserted = await client.query(
          `INSERT INTO devices (id, account_id, kind, label, platform, sign_public_key, agree_public_key, status, created_at_ms, session_family)
           VALUES ($1,$2,'phone',$3,$4,$5,$6,'active',$7,$8) ON CONFLICT (id) DO NOTHING`,
          [id, s.account_id, label, platform, signPub, agreePub, now, s.family_id],
        )
        if (inserted.rowCount !== 1) throw new ApiError(409, 'device_id_taken', 'This phone id has already been used')
        const pcs = await q<any>(
          client,
          `SELECT id FROM devices WHERE account_id = $1 AND kind = 'pc' AND status IN ${IN_ACCOUNT} ORDER BY created_at_ms`,
          [s.account_id],
        )
        for (const pc of pcs) await createRequest(ctx, s.account_id, pc.id, id, 'phone_join', loginMethod, client)
        await recordLoginNotices(ctx, s.account_id, id, loginMethod, client)
        await recordUserEvent(client, s.account_id, 'user.device_added', now)
        touchedBroker = true
        await ctx.broker.purgeDevice(id)
        await ctx.broker.createDevice(id, randomToken(32))
        await client.query('COMMIT')
      } catch (err) {
        if (touchedBroker) await ctx.broker.purgeDevice(id).catch(() => {})
        await client.query('ROLLBACK').catch(() => {})
        throw err
      } finally {
        client.release()
      }
      pushLoginNotices(ctx, s.account_id, id, (msg) => req.log.warn(msg))
      const row = await loadDevice(ctx, id)
      return { status: 201, body: { device: publicDevice(row), new: true } }
    })
    return reply.code(out.status).send(out.body)
  })
}

export function registerDeviceRoutes(app: FastifyInstance, ctx: Ctx): void {
  registerPhoneRoutes(app, ctx)

  app.get('/v1/devices', async (req, reply) => {
    const actor = await requireActor(ctx, req)
    checkInput(req)
    // Web sign-ins are not listed: old apps do not know the web kind, and it has nothing that can be removed or renamed
    const rows = await q<any>(
      ctx.db,
      "SELECT * FROM devices WHERE account_id = $1 AND kind <> 'web' ORDER BY created_at_ms",
      [actor.account_id],
    )
    const devices = []
    for (const r of rows) {
      const d: any = publicDevice(r)
      // Online: same definition as GET /v1/access (called with a device signature in the last 90 seconds)
      d.online = isOnline(ctx, r)
      // When the caller is a computer: whether each phone can use this computer (APDM2). active | waiting | denied | none
      if (actor.device?.kind === 'pc' && r.kind === 'phone') {
        if (!['active', 'disabled'].includes(r.status)) d.access = 'none'
        else {
          const v = await accessBetween(ctx, actor.device, r.id)
          d.access =
            v.state === 'active' ? 'active' : v.state === 'denied' ? (v.request ? 'denied' : 'none') : 'waiting'
        }
      }
      devices.push(d)
    }
    return reply.code(200).send({ devices })
  })

  // Rename: any device can rename any device. The require_approval switch: only a computer changes its own (device signature), and existing pairings are untouched (S11).
  app.patch('/v1/devices/:id', async (req, reply) => {
    const actor = await requireActor(ctx, req)
    checkInput(req)
    const { id } = req.params as { id: string }
    const body: any = req.body ?? {}
    const hasLabel = body.label !== undefined
    const hasSwitch = body.require_approval !== undefined
    if (!hasLabel && !hasSwitch) throw bad('Provide label or require_approval')
    const label = hasLabel ? str(body, 'label', { min: 1, max: 40 }) : undefined
    if (hasSwitch && typeof body.require_approval !== 'boolean') throw bad('require_approval must be true or false')
    const row = await loadDevice(ctx, id)
    if (!row || row.account_id !== actor.account_id) throw notFound()
    if (hasSwitch && (actor.device_id !== id || row.kind !== 'pc')) throw forbidden('Only that computer can change the switch')
    if (hasLabel) await q(ctx.db, 'UPDATE devices SET label = $2 WHERE id = $1', [id, label])
    if (hasSwitch) {
      const changed = await q(
        ctx.db,
        'UPDATE devices SET require_approval = $2 WHERE id = $1 AND require_approval IS DISTINCT FROM $2 RETURNING id',
        [id, body.require_approval],
      )
      // Recorded only when it really changed; each computer records at most SWITCH_AUDIT_PER_HOUR entries per hour (flipping back and forth could flood the action log); beyond that the change is made but not recorded
      if (
        changed.length === 1 &&
        (await rateHit(ctx.db, `audit-switch:${id}`, SWITCH_AUDIT_PER_HOUR, SWITCH_AUDIT_WINDOW_MS, ctx.now())).allowed
      )
        await recordUserEvent(ctx.db, actor.account_id, 'user.approval_switch_changed', ctx.now())
    }
    return reply.code(200).send(publicDevice(await loadDevice(ctx, id)))
  })

  // Remove (revoke): any device can remove any device in the account. A computer's "not me, disconnect" also goes through here.
  app.delete('/v1/devices/:id', async (req, reply) => {
    const actor = await requireActor(ctx, req)
    checkInput(req)
    const { id } = req.params as { id: string }
    const row = await loadDevice(ctx, id)
    if (!row || row.account_id !== actor.account_id) throw notFound()
    if (row.status !== 'revoked') {
      await revokeDevice(ctx, row)
      await recordUserEvent(ctx.db, actor.account_id, 'user.device_removed', ctx.now())
    }
    return reply.code(204).send()
  })

  app.post('/v1/devices/:id/challenge', async (req, reply) => {
    checkInput(req)
    const { id } = req.params as { id: string }
    const limit = await rateHit(
      ctx.db,
      `ip-challenge:${ctx.clientIp(req)}`,
      CHALLENGES_PER_IP_MIN,
      CHALLENGE_IP_WINDOW_MS,
      ctx.now(),
    )
    reply
      .header('RateLimit-Limit', String(limit.limit))
      .header('RateLimit-Remaining', String(limit.remaining))
      .header('RateLimit-Reset', String(limit.resetSec))
    if (!limit.allowed) throw new ApiError(429, 'rate_limited', 'Too many requests', limit.resetSec)
    const row = await loadDevice(ctx, id)
    if (!row) throw notFound()
    if (row.status === 'revoked') throw forbidden('This device has been removed from the account', 'device_removed')
    return reply.code(200).send(await newChallenge(ctx, id))
  })

  app.post('/v1/devices/:id/token', async (req, reply) => {
    checkInput(req)
    const { id } = req.params as { id: string }
    const body: any = req.body
    const nonce = str(body, 'nonce', { max: 64 })
    const signature = str(body, 'signature', { max: 128 })
    const row = await loadDevice(ctx, id)
    // A uniform 401: it does not say whether the challenge, the signature or the device was the problem.
    if (!row) throw unauth()
    const fresh = await consumeChallenge(ctx, id, nonce)
    if (!fresh) throw unauth()
    if (!verifyEd25519(row.sign_public_key, challengeMessage(id, nonce), signature)) throw unauth()
    if (row.status === 'revoked') throw forbidden('This device has been removed from the account', 'device_removed')
    if (row.status === 'unbound') throw forbidden('This computer has not connected to the account yet')
    await assertAccountActive(ctx.db, row.account_id)
    const cred = await issueCredential(ctx, row)
    // Check again after sending (when it coincides with an admin disabling): if disabled is seen, disable again on the broker and void the credential
    try {
      await assertAccountActive(ctx.db, row.account_id)
    } catch (e) {
      await ctx.broker.disable(row.id)
      throw e
    }
    return reply.code(200).send(cred)
  })
}
