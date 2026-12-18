// Account profile endpoints:
//   PUT /v1/profile/sealed、GET /v1/profile/sealed/:account_id、PUT /v1/profile/public、GET /v1/me/profile。
// All require a device signature (phone or PC). Name and avatar are only edited on the phone (the Mac only displays them); the server does not care which kind of device uploads.
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../context.ts'
import { ApiError, bad, notFound } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { one, rateHit } from '../db.ts'
import { accountEmail, peopleActor } from '../people/common.ts'
import { personsOf } from '../people/ids.ts'
import { peerGet } from '../peer/servers.ts'
import { canonicalB64, getPublic, getSealed, looksLikeJpeg, maySeeSealed, putPublic, putSealed } from './store.ts'
import { keyedHash } from '../security/crypto.ts'

/** Request body limits: 96 KB ciphertext, 128 KB public profile. */
export const SEALED_BODY_LIMIT = 96 * 1024
export const PUBLIC_BODY_LIMIT = 128 * 1024
/** Profiles of contacts on other servers: per account at most this many fetches per minute (the phone fetches once per contact on refresh) */
export const FAR_PROFILE_PER_MIN = 60

export function registerProfileRoutes(app: FastifyInstance, ctx: Ctx): void {
  app.put('/v1/profile/sealed', { bodyLimit: SEALED_BODY_LIMIT }, async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const body = req.body as { version: number; ciphertext: string }
    if (!canonicalB64(body.ciphertext)) throw bad('ciphertext must be canonical base64')
    // The ciphertext holds at least the 12-byte AES-GCM nonce and the 16-byte auth tag
    if (Buffer.from(body.ciphertext, 'base64').length < 29) throw bad('ciphertext too short')
    const ok = await putSealed(ctx.db, actor.account_id, body.version, body.ciphertext, ctx.now())
    if (!ok) {
      const cur = await getSealed(ctx.db, actor.account_id)
      throw new ApiError(409, 'conflict', 'Profile version must be greater than the current one', undefined, { version: cur?.version ?? 0 })
    }
    return reply.code(200).send({ version: body.version })
  })

  app.get('/v1/profile/sealed/:account_id', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const { account_id } = req.params as { account_id: string }
    // Not eligible and not existing return the same 404 (does not reveal whether the account exists)
    if (!(await maySeeSealed(ctx.db, actor.account_id, account_id))) throw notFound()
    // Person on another server (stand-in): their profile is on their server; this server signs a request to fetch it for me (their server checks again whether I am their contact), nothing is stored
    const far = await one<{ home_server: string | null; person: string }>(
      ctx.db,
      'SELECT a.home_server, i.person_id AS person FROM accounts a JOIN people_identities i ON i.account_id = a.id WHERE a.id = $1',
      [account_id],
    )
    if (far?.home_server) {
      // Each fetch needs a connection to another server: limit the count per account (otherwise one person could make this server hammer the other until it refuses)
      const hit = await rateHit(ctx.db, `profile-far:${keyedHash(ctx.config.dataKey, actor.account_id)}`, FAR_PROFILE_PER_MIN, 60_000, ctx.now())
      if (!hit.allowed) throw new ApiError(429, 'rate_limited', 'Fetching too often, try again later', hit.resetSec)
      const me = (await personsOf(ctx.db, [actor.account_id])).get(actor.account_id)
      if (!me) throw notFound()
      const r = await peerGet(ctx, far.home_server, `/v1/peer/profile/${far.person}/${me}`).catch(() => null)
      if (!r) throw new ApiError(503, 'unreachable', 'The other server is unreachable, try again later')
      const b = r.body as { version?: unknown; ciphertext?: unknown; updated_ms?: unknown } | null
      if (r.status !== 200 || !b || !Number.isSafeInteger(b.version) || typeof b.ciphertext !== 'string' || !canonicalB64(b.ciphertext) || b.ciphertext.length > 2 * SEALED_BODY_LIMIT) throw notFound()
      return reply.code(200).send({ account_id, version: b.version, ciphertext: b.ciphertext, ...(Number.isSafeInteger(b.updated_ms) ? { updated_ms: b.updated_ms } : {}) })
    }
    const p = await getSealed(ctx.db, account_id)
    if (!p) throw notFound()
    return reply.code(200).send({ account_id, ...p })
  })

  app.put('/v1/profile/public', { bodyLimit: PUBLIC_BODY_LIMIT }, async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const body = req.body as { display_name: string; one_liner?: string; avatar_jpeg_b64?: string }
    const name = body.display_name.trim()
    if (name === '') throw bad('display_name cannot be blank')
    const avatar = body.avatar_jpeg_b64 ?? null
    if (avatar !== null && (!canonicalB64(avatar) || !looksLikeJpeg(avatar))) throw bad('avatar_jpeg_b64 must be a JPEG image')
    // A missing tagline is left as it was: changing the name or avatar does not wipe it. A missing avatar = no avatar
    const oneLiner = body.one_liner === undefined ? ((await getPublic(ctx.db, actor.account_id))?.one_liner ?? null) : body.one_liner.trim()
    await putPublic(ctx.db, actor.account_id, { display_name: name, one_liner: oneLiner, avatar_jpeg_b64: avatar }, ctx.now())
    const saved = await getPublic(ctx.db, actor.account_id)
    return reply.code(200).send(saved)
  })

  // The Mac settings page shows the user's own email at the top: the existing GET /v1/me only accepts the phone's login session, so a read-only one is opened for device signatures
  app.get('/v1/me/profile', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const email = await accountEmail(ctx.db, ctx.config.dataKey, actor.account_id)
    const sealed = await getSealed(ctx.db, actor.account_id)
    return reply.code(200).send({
      account: { id: actor.account_id },
      email,
      sealed_profile_version: sealed?.version ?? null,
    })
  })
}
