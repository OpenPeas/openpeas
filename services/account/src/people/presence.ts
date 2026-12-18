// Whether a computer is online (clone and contacts S2, architecture-people 4.6, 9.1): a computer POSTs /v1/people/presence {hold_push?} every 60 seconds.
// Used for device_online in GET /v1/people/claims/:ask_ref (the phone shows "read it when the computer wakes"). Records not reported for a day are deleted by the schedule.
// hold_push (Contacts on Mac, architecture-people 11.5, 13.3): the computer says "a person is at the computer, do not push contact messages to the phone yet";
// old computers do not send it = false; when the value changes the computer reports one extra time. So the server roughly knows whether someone is at the computer (it was deliberately kept from knowing "whether anyone is using it",
// this was changed so the phone and computer do not both ring): only the latest value is stored (pc_presence.hold_push, overwriting the previous one), no history, nothing in logs.
// "Which computer was most recently in use" is still reported end to end between my own devices as self.pc.active; the server does not know which one.
// When false is reported, held pushes are sent at once (people/push-hold.ts); an error counts as not sent, and the scheduled check (within 30 seconds) sends them.
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../context.ts'
import { q } from '../db.ts'
import { forbidden } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { peopleActor } from './common.ts'
import { releaseHeld } from './push-hold.ts'

/** How often a computer reports */
export const PRESENCE_INTERVAL_MS = 60_000
/** How long without a report counts as offline (missing up to two reports still counts as online) */
export const PRESENCE_ONLINE_MS = 3 * PRESENCE_INTERVAL_MS

export function registerPresenceRoutes(app: FastifyInstance, ctx: Ctx): void {
  app.post('/v1/people/presence', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    if (actor.device.kind !== 'pc') throw forbidden('Only a computer reports presence')
    checkInput(req)
    const hold = (req.body as { hold_push?: boolean | null } | undefined)?.hold_push === true
    await q(
      ctx.db,
      `INSERT INTO pc_presence (device_id, account_id, last_seen_ms, hold_push) VALUES ($1, $2, $3, $4)
       ON CONFLICT (device_id) DO UPDATE SET last_seen_ms = EXCLUDED.last_seen_ms, hold_push = EXCLUDED.hold_push`,
      [actor.device_id, actor.account_id, ctx.now(), hold],
    )
    // No longer holding: held pushes are sent at once (not released if another computer is still holding; releaseHeld checks that itself)
    if (!hold) await releaseHeld(ctx, actor.account_id).catch(() => undefined)
    return reply.code(204).send()
  })
}
