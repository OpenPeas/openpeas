// Contact endpoints. All require a device signature; processing order: auth -> check fields -> has the new protocol version been accepted (428) -> do the work.
// Delete, block, unblock and the block list do not check the protocol version (so people who have not accepted the new version can still get away from harassment).
import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { Ctx } from '../context.ts'
import type { Db } from '../db.ts'
import { bad, notFound } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { idSettings } from '../ids/settings.ts'
import { remoteByName, remoteByPerson } from '../peer/lookup.ts'
import { forwardRemove } from '../peer/forward.ts'
import { isHome } from '../clone/settings.ts'
import { canonicalB64, looksLikeJpeg } from '../profiles/store.ts'
import { webSeal, webSealJson } from '../web/vault.ts'
import {
  REQUESTS_PER_DAY_DEFAULT,
  REQUESTS_PER_HOUR_DEFAULT,
  REQUEST_MIN_MS_DEFAULT,
  accountByEmail,
  hitDailyHourly,
  padTo,
  peopleActor,
  peopleOf,
  requireTerms,
} from '../people/common.ts'
import { PERSON_CAP, personSpeaker } from '../people/ids.ts'
import { NOTIFY_VALUES, PEOPLE_CAP, type Notify, block, deleteContact, listBlocks, listContacts, setNotify, unblock } from './blocks.ts'
import { accountByCode, currentCode, rotateCode } from './codes.ts'
import {
  acceptRequest,
  type ContactEvent,
  createRequest,
  declineRequest,
  fireContactEvent,
  incomingRequests,
  type Via,
} from './requests.ts'

/** Maximum size of the small avatar on a request card (CC-400); the registered field limit is its length encoded as base64 */
export const CARD_AVATAR_MAX_BYTES = 8 * 1024

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/

/**
  * Public name -> account (clone address): the lookup installed by S6a (accountByPublicName in clone/names.ts, compared after removing . _ -,
  * placeholders of deleted accounts and deactivated ones do not count); when not installed, nothing is ever found.
 */
let resolvePublicName: (db: Db | pg.PoolClient, name: string) => Promise<string | null> = async () => null
export function setPublicNameResolver(fn: (db: Db | pg.PoolClient, name: string) => Promise<string | null>): void {
  resolvePublicName = fn
}

export function registerContactRoutes(app: FastifyInstance, ctx: Ctx): void {
  // Add: always 202 {ok:true}, whether or not the person exists. Only 429 when the caller's own count for today is used up.
  app.post('/v1/contacts/requests', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const body = req.body as { by: string; email?: string; code?: string; name?: string; server?: string; person?: string; note?: string; card_name?: string; card_avatar_b64?: string }
    const given = ['email', 'code', 'name'].filter((k) => (body as Record<string, unknown>)[k] !== undefined)
    const want = body.by === 'email' ? 'email' : body.by === 'code' ? 'code' : body.by === 'public_name' ? 'name' : null
    if (!want) throw bad('by must be email, code or public_name')
    if (given.length !== 1 || given[0] !== want) throw bad(`When by is ${body.by}, send only ${want}`)
    if (body.server !== undefined && want === 'email') throw bad('server is not sent with email')
    if (body.person !== undefined && (want !== 'code' || body.server === undefined)) throw bad('person is only sent when by is code and server is given')
    if (want === 'email' && !EMAIL.test(body.email as string)) throw bad('Invalid email format')
    // The sender's own name and small avatar (CC-400): a bad format is an immediate 400, independent of whether the recipient exists
    const face = body.card_avatar_b64
    if (face !== undefined) {
      if (!body.card_name?.trim()) throw bad('card_name is required with card_avatar_b64')
      if (!canonicalB64(face) || !looksLikeJpeg(face) || Buffer.from(face, 'base64').length > CARD_AVATAR_MAX_BYTES)
        throw bad('card_avatar_b64 must be a JPEG image of at most 8 KB')
    }
    await requireTerms(ctx, actor.account_id)
    const cfg = peopleOf(ctx)
    await hitDailyHourly(ctx, {
      prefix: 'contact-req-',
      accountId: actor.account_id,
      perDay: cfg.requestsPerDay ?? REQUESTS_PER_DAY_DEFAULT,
      perHour: cfg.requestsPerHour ?? REQUESTS_PER_HOUR_DEFAULT,
      code: 'own_daily_limit',
      message: 'Too many contacts added today, try again tomorrow',
    })
    const started = Date.now()
    let target: string | null = null
    let via: Via = 'email'
    if (want === 'email') target = await accountByEmail(ctx, (body.email as string).toLowerCase())
    else if (want === 'code') {
      target = await accountByCode(ctx.db, body.code as string)
      via = 'code'
      // Code of a person on another server (the code carries their server and person id): fetch the identity record from that server and accept the stand-in; whether the code is right is checked by their server
      if (!target && body.server && body.person) target = await remoteByPerson(ctx, body.server, body.person).catch(() => null)
    } else {
      target = await resolvePublicName(ctx.db, (body.name as string).toLowerCase())
      via = 'public_name'
      // Not on this server: may be on another server (unified ID). Errors are treated as not found, answer 202
      if (!target) target = await remoteByName(ctx, (body.name as string).toLowerCase(), body.server).catch(() => null)
      // They turned off "anyone who knows my ID can request me": not delivered, still 202 (does not reveal). Only the scan-in-person path can still add them
      if (target && !(await idSettings(ctx.db, target)).add_by_id) target = null
    }
    // Purpose (protocol-people 8.4, all three kinds can carry it, at most 200 characters): stored encrypted, only decrypted on the recipient's request card
    const note = body.note?.trim() || null
    const noteEnc = note ? webSeal(ctx, note) : null
    const cardName = body.card_name?.trim()
    const cardEnc = cardName ? webSealJson(ctx, { name: cardName, ...(face ? { avatar_jpeg_b64: face } : {}) }) : null
    let event: ContactEvent | null = null
    if (target && target !== actor.account_id) {
      // Catch database errors too and still answer 202: if 500 differed from 202 it would tell them "this person exists"
      try {
        event = (await createRequest(ctx, actor.account_id, target, via, noteEnc, via === 'code' ? (body.code as string).toLowerCase() : null, cardEnc)).event
      } catch {
        ctx.warn?.('Creating add-contact request failed (still answering 202)')
      }
    }
    // Whether created or not, wait the same time before answering (so timing cannot reveal who is registered)
    await padTo(started, cfg.requestMinMs ?? REQUEST_MIN_MS_DEFAULT)
    reply.code(202).send({ ok: true })
    // The notification to S2 goes after responding (slow pushes do not drag out the response timing)
    if (event) void fireContactEvent(ctx, event)
    return reply
  })

  app.get('/v1/contacts/requests', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    await requireTerms(ctx, actor.account_id)
    return reply.code(200).send({ items: await incomingRequests(ctx, actor.account_id) })
  })

  app.post('/v1/contacts/requests/:id/accept', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    await requireTerms(ctx, actor.account_id)
    const { id } = req.params as { id: string }
    const out = await acceptRequest(ctx, actor.account_id, id)
    if (!out) throw notFound()
    return reply.code(200).send(out)
  })

  app.post('/v1/contacts/requests/:id/decline', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    await requireTerms(ctx, actor.account_id)
    const { id } = req.params as { id: string }
    if (!(await declineRequest(ctx, actor.account_id, id))) throw notFound()
    return reply.code(204).send()
  })

  app.get('/v1/contacts', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    await requireTerms(ctx, actor.account_id)
    return reply.code(200).send({ items: await listContacts(ctx, actor.account_id, actor.device.kind === 'pc', personSpeaker(req) ? PERSON_CAP : PEOPLE_CAP) })
  })

  app.patch('/v1/contacts/:account_id', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const { notify, by_owner } = req.body as { notify: string; by_owner?: boolean }
    if (!(NOTIFY_VALUES as readonly string[]).includes(notify)) throw bad('notify must be all, decisions or muted')
    await requireTerms(ctx, actor.account_id)
    const { account_id } = req.params as { account_id: string }
    // by_owner: changed by hand by the owner on the clone's home PC (Mac "people it remembers"), counts the same as a change on the phone; absent = the clone adjusted it itself
    const byClone = by_owner !== true && actor.device.kind === 'pc' && (await isHome(ctx.db, actor.account_id, actor.device_id))
    const now = await setNotify(ctx, actor.account_id, account_id, notify as Notify, byClone)
    if (!now) throw notFound()
    return reply.code(200).send({ account_id, notify: now })
  })

  app.delete('/v1/contacts/:account_id', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const { account_id } = req.params as { account_id: string }
    if (!(await deleteContact(ctx, actor.account_id, account_id))) throw notFound()
    // The other side is on another server: tell that server (unified ID)
    void forwardRemove(ctx, actor.account_id, account_id).catch(() => {})
    return reply.code(204).send()
  })

  app.get('/v1/contacts/code', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    await requireTerms(ctx, actor.account_id)
    return reply.code(200).send(await currentCode(ctx.db, actor.account_id, ctx.now()))
  })

  app.post('/v1/contacts/code/rotate', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    await requireTerms(ctx, actor.account_id)
    return reply.code(200).send(await rotateCode(ctx.db, actor.account_id, ctx.now()))
  })

  app.get('/v1/blocks', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    return reply.code(200).send({ items: await listBlocks(ctx, actor.account_id) })
  })

  app.post('/v1/blocks', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const { account_id } = req.body as { account_id: string }
    if (account_id === actor.account_id) throw bad('Cannot block yourself')
    await block(ctx, actor.account_id, account_id)
    void forwardRemove(ctx, actor.account_id, account_id).catch(() => {})
    return reply.code(204).send()
  })

  app.delete('/v1/blocks/:account_id', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const { account_id } = req.params as { account_id: string }
    if (!(await unblock(ctx, actor.account_id, account_id))) throw notFound()
    return reply.code(204).send()
  })
}
