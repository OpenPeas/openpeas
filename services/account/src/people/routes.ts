// Entry point for the clone and contacts (S1) API: app.ts calls only this one registerPeopleRoutes.
// Profiles (profiles/), contacts and blocks (contacts/), keys (people/keys.ts), reports (reports/), accepting the new terms afterwards (here).
// Later packages (S2 mailbox, S6a clone and web) add their own register calls here the same way.
import type { FastifyInstance } from 'fastify'
import { registerContactRoutes } from '../contacts/routes.ts'
import type { Ctx } from '../context.ts'
import { q } from '../db.ts'
import { ApiError } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { registerProfileRoutes } from '../profiles/routes.ts'
import { setContactEventHook } from '../contacts/requests.ts'
import { pushToDevices } from '../push/push.ts'
import { registerReportRoutes } from '../reports/routes.ts'
import { registerClaimRoutes } from './claims.ts'
import { peopleActor, termsCurrent } from './common.ts'
import { peopleDevicesOf, ring } from './doorbell.ts'
import { registerIdHooks } from './ids.ts'
import { registerIdentityRoutes } from './identity.ts'
import { registerPeopleKeyRoutes } from './keys.ts'
import { registerMailboxRoutes } from './mailbox.ts'
import { registerNotifyTokenRoutes } from './notify-token.ts'
import { registerPresenceRoutes } from './presence.ts'
import { registerPushSeenRoutes } from './push-hold.ts'
import { registerWebRoutes } from '../web/routes.ts'
import { registerIdRoutes } from '../ids/routes.ts'
import { registerRecoverRoutes } from '../ids/recover.ts'
import { forwardContactEvent } from '../peer/forward.ts'
import { registerPeerRoutes } from '../peer/routes.ts'

/**
 * An add-person request arrived, or the other side accepted (hook left by S1, fireContactEvent in contacts/requests.ts, called after the response is sent):
 * push contact_request to the other party's phones that registered the contacts capability ("someone wants to add you as a contact" / "the other side accepted"; the push does not say who),
 * and ring the doorbell {"t":"contacts"} once on each device of both sides that registered the capability, telling it to refetch requests and the contact list.
 */
async function onContactEvent(ctx: Ctx, accountId: string, from: string, accepted: boolean): Promise<void> {
  const devices = await peopleDevicesOf(ctx, accountId)
  await ring(
    ctx,
    accountId,
    { t: 'contacts' },
    devices.map((d) => d.device_id),
  )
  const phones = devices.filter((d) => d.kind === 'phone').map((d) => d.device_id)
  await pushToDevices(ctx, accountId, phones, {
    kind: 'contact_request',
    args: accepted ? { v: 'accepted' } : {},
    data: {},
  }, from)
}

export function registerPeopleRoutes(app: FastifyInstance, ctx: Ctx): void {
  // Install the id-conversion hook first (a hook affects only routes registered after it)
  registerIdHooks(app, ctx)
  registerProfileRoutes(app, ctx)
  registerContactRoutes(app, ctx)
  registerPeopleKeyRoutes(app, ctx)
  registerIdentityRoutes(app, ctx)
  registerReportRoutes(app, ctx)
  // Person-to-person mailbox, claims, presence, dedicated tokens for the notification extension (S2)
  registerMailboxRoutes(app, ctx)
  registerClaimRoutes(app, ctx)
  registerPresenceRoutes(app, ctx)
  registerPushSeenRoutes(app, ctx)
  registerNotifyTokenRoutes(app, ctx)
  // Public names, clone settings, web sign-in, visitor chat (S6a)
  registerWebRoutes(app, ctx)
  // Short ID (unified ID, architecture-identity sections 4, 5)
  registerIdRoutes(app, ctx)
  registerRecoverRoutes(app, ctx)
  // Servers talking to each other (unified ID)
  registerPeerRoutes(app, ctx)
  setContactEventHook(async (c, e) => {
    // The other party is on another server: forward to his server (unified ID). If forwarding fails, notifications here are unaffected
    await forwardContactEvent(c, e).catch(() => c.warn?.('add-person request to forward to another server was not queued'))
    if (e.kind === 'request') await onContactEvent(c, e.to, e.from, false)
    else if (e.kind === 'restored') {
      // Nobody needs to approve, no push; both sides refetch the list (the adder now has him; on his side, "cannot receive your messages" should clear)
      await ring(c, e.from, { t: 'contacts' })
      await ring(c, e.to, { t: 'contacts' })
    } else {
      // a accepted b's request: b receives "the other side accepted"; a's own devices only ring the doorbell (one more person in the list)
      await onContactEvent(c, e.b, e.a, true)
      await ring(c, e.a, { t: 'contacts' })
    }
  })

  // An old account accepting the new terms afterwards (architecture 13.5): only the current version is accepted (the client sends terms_version from server-config),
  // and a newer version already agreed to is not moved back.
  app.post('/v1/terms/accept', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const { terms_version } = req.body as { terms_version: number }
    const current = termsCurrent(ctx)
    if (terms_version !== current)
      throw new ApiError(409, 'conflict', `The current terms of use are version ${current}`, undefined, { terms_version: current })
    await q(
      ctx.db,
      `UPDATE accounts SET terms_version = $2, terms_accepted_at_ms = $3
       WHERE id = $1 AND (terms_version IS NULL OR terms_version < $2)`,
      [actor.account_id, terms_version, ctx.now()],
    )
    return reply.code(200).send({ terms_version: current })
  })
}
