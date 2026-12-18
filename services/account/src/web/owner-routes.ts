// Owner-side endpoints of web conversations (/v1/web/*, S6a; api-account.md 2.15).
// All require a device signature (phone or PC in the owner's account); other people's conversations are always 404. Things the clone says, files sent to visitors, and the reply to "forget them" are only accepted from the clone's home PC.
import type { FastifyInstance } from 'fastify'
import { isHome } from '../clone/settings.ts'
import { setWebChatOpener } from '../contacts/requests.ts'
import type { Ctx } from '../context.ts'
import { rateHit } from '../db.ts'
import { ApiError, bad } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { DAY_MS, peopleActor, rateKey, requireTerms, utcDay } from '../people/common.ts'
import { requireWebOn } from './auth.ts'
import { avatarUrl } from './avatar.ts'
import { REPLIES_PER_DAY_DEFAULT, REPLIES_PER_MINUTE_DEFAULT, webOf } from './config.ts'
import { declaredSize, fileForOwner, headerFileName, OUT_FILE_MAX, rawBody, receiveFile, sendFile } from './files.ts'
import {
  approveReply,
  type Card,
  cardStatus,
  deleteByOwner,
  dropReply,
  forgotten,
  listForOwner,
  openOnContact,
  ownThread,
  reply as sendReply,
} from './threads.ts'

/** Reply: 8000 Chinese characters are already 24 KB; with the card, relaxed to 64 KB */
export const REPLY_BODY_LIMIT = 64 * 1024

export function registerOwnerWebRoutes(app: FastifyInstance, ctx: Ctx): void {
  setWebChatOpener(openOnContact)
  /** Number of replies and file uploads to the web, per account */
  const hitReplies = async (account: string) => {
    const w = webOf(ctx)
    const now = ctx.now()
    const min = await rateHit(ctx.db, rateKey(ctx, 'web-rep-m:', account), w.repliesPerMinute ?? REPLIES_PER_MINUTE_DEFAULT, 60_000, now)
    if (!min.allowed) throw new ApiError(429, 'rate', 'Sending too fast, wait a moment', min.resetSec)
    const key = rateKey(ctx, 'web-rep-d:', account, `:${utcDay(now)}`)
    const day = await rateHit(ctx.db, key, w.repliesPerDay ?? REPLIES_PER_DAY_DEFAULT, DAY_MS, now)
    if (!day.allowed) throw new ApiError(429, 'rate_limited', 'Too much sent to the web today, try again tomorrow', day.resetSec)
  }
  const idOf = (req: { params: unknown }) => (req.params as { id: string }).id

  app.get('/v1/web/threads', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    return reply.code(200).send({ items: await listForOwner(ctx, actor.account_id, (a) => avatarUrl(ctx, a)) })
  })

  app.post('/v1/web/threads/:id/replies', { bodyLimit: REPLY_BODY_LIMIT }, async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    requireWebOn(ctx)
    await requireTerms(ctx, actor.account_id)
    const b = req.body as {
      text?: string
      by: string
      actions?: Card
      files?: string[]
      sources?: string[]
      broadcast?: boolean
      client_id?: string
    }
    if (b.by !== 'clone' && b.by !== 'owner') throw bad('by must be clone or owner')
    await hitReplies(actor.account_id)
    const r = await sendReply(ctx, actor, idOf(req), { ...b, by: b.by })
    return reply.code(200).send(r)
  })

  app.post('/v1/web/replies/:id/approve', { bodyLimit: REPLY_BODY_LIMIT }, async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    return reply.code(200).send(await approveReply(ctx, actor.account_id, idOf(req), (req.body as { text?: string } | undefined)?.text))
  })
  app.delete('/v1/web/replies/:id', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    await dropReply(ctx, actor.account_id, idOf(req))
    return reply.code(204).send()
  })

  // Files the clone sends to a visitor: raw bytes, written the same way as a visitor's file upload. Authentication, conversation lookup and quota are all before reading the body (files.ts)
  app.post('/v1/web/threads/:id/files', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    requireWebOn(ctx)
    const t = await ownThread(ctx.db, actor.account_id, idOf(req))
    if (!(await isHome(ctx.db, actor.account_id, actor.device_id))) throw new ApiError(409, 'not_home', 'The clone does not live on this PC')
    const body = rawBody(req)
    const size = declaredSize(req, OUT_FILE_MAX)
    const name = headerFileName(req)
    await hitReplies(actor.account_id)
    const f = await receiveFile(ctx, body, {
      owner: actor.account_id,
      account: actor.account_id,
      thread: t.id,
      direction: 'to_visitor',
      name,
      size,
    })
    return reply.code(200).send(f)
  })

  app.get('/v1/web/files/:id', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    return sendFile(ctx, reply, actor.account_id, await fileForOwner(ctx, actor.account_id, idOf(req)))
  })

  app.post('/v1/web/threads/:id/cards/:card_id/status', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const { status, note } = req.body as { status: string; note?: string }
    if (status !== 'accepted' && status !== 'declined') throw bad('status must be accepted or declined')
    const { card_id } = req.params as { card_id: string }
    await cardStatus(ctx, actor.account_id, idOf(req), card_id, status, note)
    return reply.code(200).send({ status })
  })

  app.post('/v1/web/threads/:id/forgotten', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    await forgotten(ctx, actor.account_id, actor.device_id, idOf(req))
    return reply.code(204).send()
  })

  app.delete('/v1/web/threads/:id', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    await deleteByOwner(ctx, actor.account_id, idOf(req))
    return reply.code(204).send()
  })
}
