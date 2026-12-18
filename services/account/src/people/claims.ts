// A task belongs to exactly one computer (clone and contacts S2, architecture-people 4.6):
//   POST /v1/people/claims            claim {ask_ref, reason: sent | received, for_device?}: a computer claims for itself; a phone claims on behalf of one of the computers in its own account
//                                     (for_device is required, 4.6 "phone claims for the most recently used online computer"). Winning gives 201, already that computer's gives 200, taken by another gives 409 with the current owner
//   GET  /v1/people/claims/:ask_ref   which computer owns this task (any device of the account may query; includes whether that computer is online)
//   POST /v1/people/claims/transfer   the computer that currently owns it hands it to another computer in the account {ask_ref, to_device}: the transfer completes only when the other computer claims again
// ask_ref = first 16 bytes of HMAC-SHA256(claim key, ask_id); the claim key exists only on my own devices, so the server cannot tell which task it is.
// The first version has no manual reassignment; when that computer is removed the server releases it automatically (peopleDeviceRemoved in mailbox.ts), and an online computer claims it again.
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../context.ts'
import { PEOPLE_CAP } from '../contacts/blocks.ts'
import { one } from '../db.ts'
import { ApiError, bad, forbidden, notFound } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { peopleActor } from './common.ts'
import { PRESENCE_ONLINE_MS } from './presence.ts'

type ClaimRow = { device_id: string; claimed_ms: string; reason: string; transfer_to: string | null }
const view = (askRef: string, r: ClaimRow) => ({
  ask_ref: askRef,
  device_id: r.device_id,
  claimed_ms: Number(r.claimed_ms),
  reason: r.reason,
  transfer_to: r.transfer_to,
})

async function pcActor(ctx: Ctx, req: Parameters<typeof peopleActor>[1]) {
  const actor = await peopleActor(ctx, req)
  if (actor.device.kind !== 'pc') throw forbidden('Only a computer can claim')
  return actor
}

/** Computers in this account (including those disabled by the scheduled job for expired credentials) that registered the contacts capability */
async function peoplePc(ctx: Ctx, accountId: string, deviceId: string): Promise<boolean> {
  const row = await one(
    ctx.db,
    `SELECT 1 AS x FROM devices d JOIN people_devices pd ON pd.device_id = d.id AND pd.account_id = d.account_id
     WHERE d.id = $1 AND d.account_id = $2 AND d.kind = 'pc' AND d.status IN ('active', 'disabled') AND $3 = ANY (pd.caps)`,
    [deviceId, accountId, PEOPLE_CAP],
  )
  return row !== undefined
}

export function registerClaimRoutes(app: FastifyInstance, ctx: Ctx): void {
  app.post('/v1/people/claims', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const { ask_ref, reason, for_device } = req.body as { ask_ref: string; reason: string; for_device?: string }
    if (reason !== 'sent' && reason !== 'received') throw bad('reason must be sent or received')
    const me = actor.account_id
    const now = ctx.now()
    // Which computer it is claimed for: a computer may only claim for itself (not for other devices); a phone must name one of its own account's computers that can use contacts
    let target: string
    if (actor.device.kind === 'pc') {
      if (for_device !== undefined && for_device !== actor.device_id) throw forbidden('A computer can only claim for itself')
      target = actor.device_id
    } else {
      if (for_device === undefined) throw bad('A phone claim needs for_device (which computer it is claimed for)')
      if (!(await peoplePc(ctx, me, for_device))) throw bad('for_device is not a computer in your account that can use contacts')
      target = for_device
    }
    // Another computer handed it to me and waits for me to take over: take it (reason recorded as transfer). Only the receiving computer claiming by itself counts as taking over;
    // a phone claim does not complete the transfer for the computer (it only goes "new claim / already that computer's 200 / already another's 409")
    if (actor.device.kind === 'pc' && target === actor.device_id) {
      const taken = await one<ClaimRow>(
        ctx.db,
        `UPDATE ask_claims SET device_id = $3, claimed_ms = $4, reason = 'transfer', transfer_to = NULL
         WHERE account_id = $1 AND ask_ref = $2 AND transfer_to = $3
         RETURNING device_id, claimed_ms, reason, transfer_to`,
        [me, ask_ref, target, now],
      )
      if (taken) return reply.code(201).send(view(ask_ref, taken))
    }
    const row = await one<ClaimRow>(
      ctx.db,
      `INSERT INTO ask_claims (account_id, ask_ref, device_id, claimed_ms, reason) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (account_id, ask_ref) DO NOTHING RETURNING device_id, claimed_ms, reason, transfer_to`,
      [me, ask_ref, target, now, reason],
    )
    if (row) return reply.code(201).send(view(ask_ref, row))
    const cur = await one<ClaimRow>(
      ctx.db,
      'SELECT device_id, claimed_ms, reason, transfer_to FROM ask_claims WHERE account_id = $1 AND ask_ref = $2',
      [me, ask_ref],
    )
    // Just released (that computer was removed): another attempt is left for the next round; answer here as "taken"
    if (!cur) throw new ApiError(409, 'conflict', 'Ownership of this task just changed, try again')
    if (cur.device_id === target) return reply.code(200).send(view(ask_ref, cur))
    throw new ApiError(409, 'conflict', 'This task already belongs to another computer', undefined, { claim: view(ask_ref, cur) })
  })

  app.get('/v1/people/claims/:ask_ref', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const { ask_ref } = req.params as { ask_ref: string }
    const cur = await one<ClaimRow & { last_seen_ms: string | null }>(
      ctx.db,
      `SELECT c.device_id, c.claimed_ms, c.reason, c.transfer_to, p.last_seen_ms FROM ask_claims c
       LEFT JOIN pc_presence p ON p.device_id = c.device_id
       WHERE c.account_id = $1 AND c.ask_ref = $2`,
      [actor.account_id, ask_ref],
    )
    if (!cur) throw notFound('This task is not claimed by any computer yet')
    const online = cur.last_seen_ms !== null && ctx.now() - Number(cur.last_seen_ms) <= PRESENCE_ONLINE_MS
    return reply.code(200).send({ ...view(ask_ref, cur), device_online: online })
  })

  app.post('/v1/people/claims/transfer', async (req, reply) => {
    const actor = await pcActor(ctx, req)
    checkInput(req)
    const { ask_ref, to_device } = req.body as { ask_ref: string; to_device: string }
    // First check whether the task belongs to this computer: nobody owns it gives 404, another computer owns it gives 409
    const cur = await one<ClaimRow>(
      ctx.db,
      'SELECT device_id, claimed_ms, reason, transfer_to FROM ask_claims WHERE account_id = $1 AND ask_ref = $2',
      [actor.account_id, ask_ref],
    )
    if (!cur) throw notFound('This task is not claimed by any computer yet')
    if (cur.device_id !== actor.device_id)
      throw new ApiError(409, 'conflict', 'This task does not belong to this computer, cannot transfer', undefined, { claim: view(ask_ref, cur) })
    if (to_device === actor.device_id) throw bad('to_device is this computer itself')
    // The receiving computer: one in this account, in use, that registered the contacts capability
    if (!(await peoplePc(ctx, actor.account_id, to_device))) throw bad('to_device is not a computer in your account that can use contacts')
    const row = await one<ClaimRow>(
      ctx.db,
      `UPDATE ask_claims SET transfer_to = $4 WHERE account_id = $1 AND ask_ref = $2 AND device_id = $3
       RETURNING device_id, claimed_ms, reason, transfer_to`,
      [actor.account_id, ask_ref, actor.device_id, to_device],
    )
    // Just released (this computer was removed): answer as "does not belong to this computer"
    if (!row) throw new ApiError(409, 'conflict', 'Ownership of this task just changed, try again')
    return reply.code(200).send(view(ask_ref, row))
  })
}
