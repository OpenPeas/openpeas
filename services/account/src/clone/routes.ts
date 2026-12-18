// Clone endpoints on the server (S6a; architecture-people 1.3, 9.1, 9.2, routes 34-38; api-account.md 2.15). All require a device signature.
import type { FastifyInstance } from 'fastify'
import { setPublicNameResolver } from '../contacts/routes.ts'
import type { Ctx } from '../context.ts'
import { rateHit } from '../db.ts'
import { ApiError, conflict, forbidden } from '../errors.ts'
import { peopleDevicesOf, ring } from '../people/doorbell.ts'
import { checkInput } from '../http-input.ts'
import { peopleActor, rateKey, requireTerms } from '../people/common.ts'
import { webOrigin } from '../web/config.ts'
import { accountByPublicName, checkName, claimName, nameOf } from './names.ts'
import { cloneState, saveSettings, SETTING_FIELDS, setOnline, todayCounts } from './settings.ts'

/** Check whether a name is available: 20 per account per minute (so it cannot be used to sweep the name list) */
export const NAME_CHECK_PER_MIN = 20

export function registerCloneRoutes(app: FastifyInstance, ctx: Ctx): void {
  setPublicNameResolver(accountByPublicName)

  const settingsOf = async (accountId: string) => {
    const s = await cloneState(ctx, accountId)
    const n = await nameOf(ctx.db, accountId)
    const origin = webOrigin(ctx)
    return {
      address: n?.name ?? null,
      address_disabled: n?.disabled ?? false,
      url: n && origin ? `${origin}/u/${n.name}` : null,
      awake: s?.awake ?? false,
      home_device_id: s?.home_device_id ?? null,
      home_online: s?.home_online ?? false,
      online: s?.online ?? false,
      online_since_ms: s?.online_since_ms ?? null,
      effective_online: s?.effective_online ?? false,
      approval_required: s?.approval_required ?? true,
      visitor_daily_limit: s ? s.visitor_daily_limit : 50,
      total_daily_limit: s ? s.total_daily_limit : 500,
      build_per_visitor: s ? s.build_per_visitor : 3,
      build_daily_limit: s ? s.build_daily_limit : 20,
      builds_enabled_kinds: s?.builds_enabled_kinds ?? '',
      accept_files: s?.accept_files ?? true,
      card_one_liner: s?.card_one_liner ?? null,
      can_help: s?.can_help ?? [],
      clone_name: s?.clone_name ?? '',
      today: await todayCounts(ctx, accountId),
    }
  }

  app.get('/v1/clone/address/check', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const hit = await rateHit(ctx.db, rateKey(ctx, 'name-check:', actor.account_id), NAME_CHECK_PER_MIN, 60_000, ctx.now())
    if (!hit.allowed) throw new ApiError(429, 'rate_limited', 'Checking too fast, try again shortly', hit.resetSec)
    return reply.code(200).send({ result: await checkName(ctx, (req.query as { name: string }).name) })
  })

  // Claim (only for self-hosted setups without a registry; when the registry is on, use /v1/ids/claim). Renaming goes through /v1/ids/rename
  app.post('/v1/clone/address', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    await requireTerms(ctx, actor.account_id)
    const { name } = req.body as { name: string }
    // When the registry is on (official): the name is the ID and can only be claimed on the phone via /v1/ids/claim (a real phone is verified); not issued here, or the phone check would be bypassed
    if (ctx.config.directory)
      throw new ApiError(409, 'conflict', 'Create the ID on the phone first', undefined, { result: 'use_phone' })
    const r = await claimName(ctx, actor.account_id, name)
    if (r === 'mine') throw conflict('Address already set and cannot be changed')
    if (r === 'taken') throw new ApiError(409, 'conflict', 'This name is already taken', undefined, { result: r })
    if (r !== 'ok') throw new ApiError(422, 'name_not_allowed', 'This name is not allowed', undefined, { result: r })
    const origin = webOrigin(ctx)
    return reply.code(201).send({ name: name.toLowerCase(), url: origin ? `${origin}/u/${name.toLowerCase()}` : null })
  })

  app.get('/v1/clone/settings', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    return reply.code(200).send(await settingsOf(actor.account_id))
  })

  /** Online/offline, home or a setting changed: tell each of the owner's devices (computer, phone) to re-read GET /v1/clone/settings right away. The master switch ringing goes through config (web/sweep.ts) */
  const tell = (accountId: string) => void ring(ctx, accountId, { t: 'clone' })

  /**
   * The clone's home computer uploads settings. Only one home at a time: the single call right after waking up carries become_home: true and the clone lives on this computer from then on (re-waking on a new computer does the same, 9.1);
   * other computers that change settings without it get 409 not_home.
   */
  app.put('/v1/clone/settings', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    if (actor.device.kind !== 'pc') throw forbidden('Only a computer can change the clone settings')
    checkInput(req)
    await requireTerms(ctx, actor.account_id)
    const { become_home, ...patch } = req.body as Record<string, unknown>
    const known = Object.fromEntries(SETTING_FIELDS.filter((k) => patch[k] !== undefined).map((k) => [k, patch[k]]))
    if (typeof known.card_one_liner === 'string') known.card_one_liner = known.card_one_liner.trim() || null
    if (typeof known.clone_name === 'string') known.clone_name = known.clone_name.trim()
    const r = await saveSettings(ctx, actor.account_id, actor.device_id, become_home === true, known)
    if (r === 'not_home') throw new ApiError(409, 'not_home', 'The clone does not live on this computer')
    if (r.changed) tell(actor.account_id)
    return reply.code(200).send(await settingsOf(actor.account_id))
  })

  // Online/offline: changeable from the phone ("Me") and from the computer. Choosing online on the phone requires the clone's home computer to be running (the UI greys it out; this is a second guard)
  app.put('/v1/clone/online', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const { online } = req.body as { online: boolean }
    const cur = await cloneState(ctx, actor.account_id)
    if (!cur?.awake) throw conflict('The clone has not been woken up yet')
    if (actor.device.kind === 'pc' && cur.home_device_id !== actor.device_id)
      throw new ApiError(409, 'not_home', 'The clone does not live on this computer')
    if (online && !cur.home_online && cur.home_device_id !== actor.device_id)
      throw new ApiError(409, 'home_offline', 'The computer the clone lives on is not running')
    if (await setOnline(ctx, actor.account_id, online)) tell(actor.account_id)
    return reply.code(200).send(await settingsOf(actor.account_id))
  })
}
