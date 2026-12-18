// Web visitor endpoints (/w/api/*, S6a; usage in api-account.md 2.16).
// Processing order: login (401, app tokens 403) -> cross-site (403) -> fields (400) -> accepted the current terms (428) -> filled in a name (409 profile_required) -> do the work.
// No such name, deactivated and deleted all give the same 404. People blocked by the owner take the same path and get the same answers as usual, only nothing exists on the owner's side (threads.ts).
import { idSettings } from '../ids/settings.ts'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { deleteAccount, RECENT_LOGIN_MS } from '../accounts/routes.ts'
import { refreshSession } from '../auth/session.ts'
import { accountByPublicName, nameOf } from '../clone/names.ts'
import { cloneState } from '../clone/settings.ts'
import { isBlocked } from '../contacts/blocks.ts'
import { fireContactEvent } from '../contacts/requests.ts'
import type { Ctx } from '../context.ts'
import { one, q, rateHit } from '../db.ts'
import { ApiError, bad, conflict, notFound, unauth } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { longPoll } from '../longpoll.ts'
import { type MailLang, mailLangOf, mailLangOfTag } from '../mail/templates.ts'
import { renderUnsubscribePage } from '../mail/web-templates.ts'
import {
  hitDailyHourly,
  peopleOf,
  REQUESTS_PER_DAY_DEFAULT,
  REQUESTS_PER_HOUR_DEFAULT,
  requireTerms,
  termsCurrent,
} from '../people/common.ts'
import { canonicalB64, getPublic, looksLikeJpeg, putPublic } from '../profiles/store.ts'
import {
  accountOf,
  clearWebCookie,
  clearWebHint,
  endWebSession,
  maybeWebActor,
  readWebCookie,
  requireWebCookie,
  requireWebOn,
  setWebCookie,
  type WebActor,
  webActor,
  webSession,
} from './auth.ts'
import { avatarPath, sendAvatarByName, sendAvatarByToken } from './avatar.ts'
import { webLogins } from './config.ts'
import { announce } from './deliver.ts'
import { declaredSize, drain, dropFile, FILE_MAX, fileForVisitor, headerClientId, headerFileName, rawBody, receiveFile, sendFile } from './files.ts'
import { optOut, readUnsubscribe } from './mail.ts'
import {
  askedBefore,
  chatStatus,
  cleanSaid,
  deleteByVisitor,
  forgetMe,
  handOver,
  hitVisitorRate,
  readForVisitor,
  requestChat,
  say,
  sentBefore,
  stopBroadcast,
  threadOf,
  visitorSeen,
} from './threads.ts'

/** Which language this visitor's page is in: the web page sends X-Lang every time (it may be specified by ?lang=); if absent (old web pages) go by the browser's */
const pageLang = (req: FastifyRequest): MailLang => {
  const h = req.headers['x-lang']
  return (typeof h === 'string' ? mailLangOfTag(h.slice(0, 16)) : null) ?? mailLangOf(req.headers['accept-language'])
}

/** The public ones (card data, avatar) are rate limited by visitor address, to stop scanning names one by one */
export const PUBLIC_PER_MIN = 120
export const ME_BODY_LIMIT = 128 * 1024

export function registerVisitorRoutes(app: FastifyInstance, ctx: Ctx): void {
  const publicHit = async (req: FastifyRequest) => {
    const r = await rateHit(ctx.db, `ip-web:${ctx.clientIp(req)}`, PUBLIC_PER_MIN, 60_000, ctx.now())
    if (!r.allowed) throw new ApiError(429, 'rate_limited', 'Too many requests', r.resetSec)
  }
  const ownerOf = async (name: string): Promise<string> => {
    const id = await accountByPublicName(ctx.db, name)
    if (!id) throw notFound()
    return id
  }
  /** A visitor who can send things: accepted the current terms and filled in a name (the owner side needs to see who it is); cannot chat with their own clone */
  const ready = async (req: FastifyRequest, actor: WebActor): Promise<string> => {
    const owner = await ownerOf((req.params as { owner: string }).owner)
    await requireTerms(ctx, actor.account_id)
    if (!(await getPublic(ctx.db, actor.account_id))) throw new ApiError(409, 'profile_required', 'Fill in a name first')
    if (owner === actor.account_id) throw conflict('This is your own clone')
    return owner
  }

  // ---------- public ----------
  app.get('/u/:name/avatar', async (req, reply) => {
    checkInput(req)
    await publicHit(req)
    return sendAvatarByName(ctx, reply, (req.params as { name: string }).name)
  })
  app.get('/w/api/avatar/:token', async (req, reply) => {
    checkInput(req)
    await publicHit(req)
    return sendAvatarByToken(ctx, reply, (req.params as { token: string }).token)
  })

  // What the top line of the chat page and the login panel need: only things that are public anyway. Logged in but blocked by this owner they see offline
  app.get('/w/api/card/:name', async (req, reply) => {
    checkInput(req)
    requireWebOn(ctx)
    await publicHit(req)
    const owner = await ownerOf((req.params as { name: string }).name)
    // If "make my name and avatar public" is off: the card shows only the ID
    const [name, profile, s, visitor] = await Promise.all([
      nameOf(ctx.db, owner),
      idSettings(ctx.db, owner).then((x) => (x.card_public ? getPublic(ctx.db, owner) : null)),
      cloneState(ctx, owner),
      maybeWebActor(ctx, req),
    ])
    const blocked = visitor ? await isBlocked(ctx, owner, visitor.account_id) : false
    const online = !blocked && (s?.effective_online ?? false)
    const liner = s?.card_one_liner ?? profile?.one_liner
    return reply
      .code(200)
      .header('Cache-Control', 'no-store')
      .send({
        name: name!.name,
        display_name: profile?.display_name ?? name!.name,
        ...(liner ? { one_liner: liner } : {}),
        ...(profile?.has_avatar ? { avatar_url: `/u/${name!.name}/avatar` } : {}),
        // Whether it was ever woken up: if not, the web page writes "this clone is not ready yet"
        ready: s?.awake ?? false,
        online,
        // owner: the owner chose offline (go to them directly, do not write "will reply when online"); computer: the PC is off or asleep and will catch up when on.
        // Blocked ones get what the owner chose: when the owner is online this is computer, which looks the same as the PC being off
        ...(online ? {} : { offline_reason: s?.awake && s.online ? 'computer' : 'owner' }),
        approval_required: s?.approval_required ?? true,
        accept_files: s?.accept_files ?? true,
        // Opening: the lines under "I can help you:", and the clone's name (empty string if none was picked)
        can_help: s?.can_help_by_lang?.[pageLang(req)] ?? s?.can_help ?? [],
        clone_name: s?.clone_name ?? '',
        // Whether the three login buttons are on (webLogins)
        login: {
          email: true,
          ...webLogins(ctx),
          // The nonce for login is computed together with this address (api-account 3.7)
          ...(ctx.config.accountPublicUrl ? { nonce_origin: ctx.config.accountPublicUrl } : {}),
        },
        terms_version: termsCurrent(ctx),
      })
  })

  // ---------- session (the login routes are in auth/routes.ts, /w/api/auth/*) ----------
  app.post('/w/api/session/refresh', async (req, reply) => {
    if (!readWebCookie(req)) clearWebHint(reply)
    const token = requireWebCookie(ctx, req)
    checkInput(req)
    const t = await refreshSession(ctx.db, token, ctx.now(), 'web').catch((e) => {
      clearWebCookie(reply)
      throw e
    })
    setWebCookie(reply, t.refresh_token)
    // Also says which account: another tab in the same browser may have logged in as someone else; the web page checks before continuing
    return reply.code(200).send({ session: webSession(t), account: { id: await accountOf(ctx, t) } })
  })
  app.post('/w/api/session/logout', async (req, reply) => {
    const token = requireWebCookie(ctx, req)
    checkInput(req)
    await endWebSession(ctx, token)
    clearWebCookie(reply)
    return reply.code(204).send()
  })

  // ---------- who am I ----------
  const me = async (accountId: string) => {
    const p = await getPublic(ctx.db, accountId)
    const a = await one<{ terms_version: number | null; app: boolean }>(
      ctx.db,
      `SELECT terms_version, EXISTS (SELECT 1 FROM devices d WHERE d.account_id = a.id AND d.kind IN ('phone', 'pc') AND d.status IN ('active', 'disabled')) AS app
       FROM accounts a WHERE a.id = $1`,
      [accountId],
    )
    return {
      account_id: accountId,
      display_name: p?.display_name ?? null,
      ...(p?.one_liner ? { one_liner: p.one_liner } : {}),
      ...(p?.has_avatar ? { avatar_url: avatarPath(ctx, accountId) } : {}),
      terms_version: a?.terms_version ?? 0,
      terms_current: termsCurrent(ctx),
      // This account is also used in the app (it has a phone or PC): before deleting, spell out whether the app's data goes too
      app: a?.app ?? false,
    }
  }
  app.get('/w/api/me', async (req, reply) => {
    const actor = await webActor(ctx, req, false)
    checkInput(req)
    return reply.code(200).header('Cache-Control', 'no-store').send(await me(actor.account_id))
  })
  app.put('/w/api/me/profile', { bodyLimit: ME_BODY_LIMIT }, async (req, reply) => {
    const actor = await webActor(ctx, req, true)
    checkInput(req)
    const b = req.body as { display_name: string; one_liner?: string; avatar_jpeg_b64?: string }
    if (b.avatar_jpeg_b64 !== undefined && (!canonicalB64(b.avatar_jpeg_b64) || !looksLikeJpeg(b.avatar_jpeg_b64)))
      throw bad('avatar_jpeg_b64 must be a JPEG image')
    // Absent stays as it was (changing only the name on the web does not lose the avatar)
    const old = await one<{ one_liner: string | null; avatar_jpeg_b64: string | null }>(
      ctx.db,
      'SELECT one_liner, avatar_jpeg_b64 FROM public_profiles WHERE account_id = $1',
      [actor.account_id],
    )
    await putPublic(
      ctx.db,
      actor.account_id,
      {
        display_name: b.display_name.trim(),
        one_liner: b.one_liner === undefined ? (old?.one_liner ?? null) : b.one_liner.trim() || null,
        avatar_jpeg_b64: b.avatar_jpeg_b64 ?? old?.avatar_jpeg_b64 ?? null,
      },
      ctx.now(),
    )
    return reply.code(200).send(await me(actor.account_id))
  })
  app.post('/w/api/terms/accept', async (req, reply) => {
    const actor = await webActor(ctx, req, true)
    checkInput(req)
    const { terms_version } = req.body as { terms_version: number }
    const current = termsCurrent(ctx)
    if (terms_version !== current)
      throw new ApiError(409, 'conflict', `The current terms are version ${current}`, undefined, { terms_version: current })
    await q(
      ctx.db,
      `UPDATE accounts SET terms_version = $2, terms_accepted_at_ms = $3
       WHERE id = $1 AND (terms_version IS NULL OR terms_version < $2)`,
      [actor.account_id, terms_version, ctx.now()],
    )
    return reply.code(200).send({ terms_version: current })
  })

  // Delete account: the same thing as deleting in the app (deleteAccount in accounts/routes.ts), also requires a login within 5 minutes; otherwise 403 reauth_required and the web page shows the login panel to try again
  app.post('/w/api/account/delete', async (req, reply) => {
    const actor = await webActor(ctx, req, true)
    checkInput(req)
    if ((req.body as { confirm: string }).confirm !== 'DELETE') throw bad('Deletion must be confirmed')
    if (ctx.now() - actor.auth_at_ms > RECENT_LOGIN_MS) throw new ApiError(403, 'reauth_required', 'Log in again before deleting')
    await deleteAccount(ctx, actor.account_id)
    clearWebCookie(reply)
    return reply.code(204).send()
  })

  // ---------- chat ----------
  app.post('/w/api/threads/:owner/request', async (req, reply) => {
    const actor = await webActor(ctx, req, true)
    checkInput(req)
    const owner = await ready(req, actor)
    const b = req.body as { note: string; client_id?: string }
    const note = cleanSaid(b.note)
    if (!note) throw bad('note cannot be blank')
    const before = await askedBefore(ctx, owner, actor.account_id, b.client_id)
    if (before) return reply.code(200).send({ state: before })
    const cfg = peopleOf(ctx)
    await hitDailyHourly(ctx, {
      prefix: 'contact-req-',
      accountId: actor.account_id,
      perDay: cfg.requestsPerDay ?? REQUESTS_PER_DAY_DEFAULT,
      perHour: cfg.requestsPerHour ?? REQUESTS_PER_HOUR_DEFAULT,
      code: 'own_daily_limit',
      message: 'Too many contacts added today, try again tomorrow',
    })
    const r = await requestChat(ctx, owner, actor.account_id, note, b.client_id, pageLang(req))
    void fireContactEvent(ctx, r.event)
    void announce(ctx, r.sent)
    return reply.code(200).send({ state: r.state })
  })

  app.get('/w/api/threads/:owner/messages', async (req, reply) => {
    const actor = await webActor(ctx, req, false)
    checkInput(req)
    const owner = await ownerOf((req.params as { owner: string }).owner)
    const after = Number((req.query as { after?: string }).after ?? 0)
    const name = (req.params as { owner: string }).owner
    const load = async () => {
      const t = await threadOf(ctx.db, owner, actor.account_id)
      return t ? { t, ...(await readForVisitor(ctx, t.id, after)) } : { t: undefined, items: [], more: false }
    }
    let first = await load()
    if (first.t) await visitorSeen(ctx, first.t.id)
    // A freshly opened page (after absent or 0): reply at once even without messages, so the page knows how far the chat got
    // While waiting, each check for new messages re-authenticates and re-checks the owner: ban, logout, rename, deactivation cut it at once. The quota is per account, so logging in several times gives nothing extra
    const again = async () => {
      const me = await webActor(ctx, req, false)
      if (me.account_id !== actor.account_id || (await ownerOf(name)) !== owner) throw notFound()
      return load()
    }
    if (after > 0 || first.items.length > 0)
      first = await longPoll(ctx, req, reply, `web:${actor.account_id}`, first, again, (v) => v.items.length > 0 || !v.t)
    // New messages arrived while waiting: he is on the page, no e-mail needed
    if (first.t && !reply.raw.destroyed) await visitorSeen(ctx, first.t.id)
    return reply
      .code(200)
      .header('Cache-Control', 'no-store')
      .send({ items: first.items, more: first.more, ...(await chatStatus(ctx, owner, actor.account_id, first.t)) })
  })

  app.post('/w/api/threads/:owner/messages', async (req, reply) => {
    const actor = await webActor(ctx, req, true)
    checkInput(req)
    const owner = await ready(req, actor)
    const b = req.body as { text: string; client_id?: string }
    const text = cleanSaid(b.text)
    if (!text) throw bad('text cannot be blank')
    await hitVisitorRate(ctx, actor.account_id)
    const r = await say(ctx, owner, actor.account_id, { text, lang: pageLang(req) }, b.client_id)
    void announce(ctx, r.sent)
    return reply.code(200).send(r.said)
  })

  app.delete('/w/api/threads/:owner', async (req, reply) => {
    const actor = await webActor(ctx, req, true)
    checkInput(req)
    await deleteByVisitor(ctx, await ownerOf((req.params as { owner: string }).owner), actor.account_id)
    return reply.code(204).send()
  })
  app.delete('/w/api/threads/:owner/memory', async (req, reply) => {
    const actor = await webActor(ctx, req, true)
    checkInput(req)
    await forgetMe(ctx, await ownerOf((req.params as { owner: string }).owner), actor.account_id)
    return reply.code(204).send()
  })
  app.post('/w/api/threads/:owner/no-broadcast', async (req, reply) => {
    const actor = await webActor(ctx, req, true)
    checkInput(req)
    await stopBroadcast(ctx, await ownerOf((req.params as { owner: string }).owner), actor.account_id)
    return reply.code(204).send()
  })
  app.post('/w/api/threads/:owner/cards/:card_id/hand-over', async (req, reply) => {
    const actor = await webActor(ctx, req, true)
    checkInput(req)
    const owner = await ready(req, actor)
    const { client_id } = (req.body ?? {}) as { client_id?: string }
    await handOver(ctx, owner, actor.account_id, (req.params as { card_id: string }).card_id, client_id, pageLang(req))
    return reply.code(200).send({ ok: true })
  })

  // Hand in a file: raw bytes (application/octet-stream), the file name in X-File-Name (encodeURIComponent applied), Content-Length required.
  // Resend after a dropped connection uses the same X-Client-Id (the body is the file, it cannot carry client_id): if the last one was received, return the last one, do not receive again.
  // The request body is not read yet here: login, cross-site, conversation lookup and quota have all passed, only then does receiveFile write to disk while reading
  app.post('/w/api/threads/:owner/files', async (req, reply) => {
    const actor = await webActor(ctx, req, true)
    checkInput(req)
    const owner = await ready(req, actor)
    const s = await cloneState(ctx, owner)
    if (s && !s.accept_files) throw new ApiError(403, 'files_off', 'The owner is not accepting files now')
    const body = rawBody(req)
    const size = declaredSize(req, FILE_MAX)
    const name = headerFileName(req)
    const clientId = headerClientId(req)
    const before = await sentBefore(ctx, owner, actor.account_id, clientId)
    if (before) {
      drain(body)
      return reply.code(200).send({ file: before.file, ...before.said })
    }
    await hitVisitorRate(ctx, actor.account_id)
    const t = await threadOf(ctx.db, owner, actor.account_id)
    if (t?.state !== 'open')
      throw new ApiError(409, 'waiting_owner', 'Wait for the owner to agree before chatting', undefined, { state: t ? 'waiting_owner' : 'none' })
    const file = await receiveFile(ctx, body, {
      owner,
      account: actor.account_id,
      thread: t.id,
      direction: 'from_visitor',
      ip: ctx.clientIp(req),
      name,
      size,
      hidden: await isBlocked(ctx, owner, actor.account_id),
    })
    const r = await say(ctx, owner, actor.account_id, { files: [file], lang: pageLang(req) }, clientId).catch(async (e) => {
      await dropFile(ctx, file.file_id)
      throw e
    })
    if (r.dup) {
      // Two arriving together: the one that finishes later is dropped, return the one that finished first
      await dropFile(ctx, file.file_id)
      const first = await sentBefore(ctx, owner, actor.account_id, clientId)
      if (first) return reply.code(200).send({ file: first.file, ...first.said })
    }
    void announce(ctx, r.sent)
    return reply.code(200).send({ file, ...r.said })
  })
  app.get('/w/api/files/:id', async (req, reply) => {
    const actor = await webActor(ctx, req, false)
    checkInput(req)
    const f = await fileForVisitor(ctx, actor.account_id, (req.params as { id: string }).id)
    return sendFile(ctx, reply, actor.account_id, f)
  })

  // ---------- unsubscribe (link in the e-mail, no login) ----------
  const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
  const tokenOf = (req: FastifyRequest) => {
    requireWebOn(ctx)
    const got = readUnsubscribe(ctx, (req.query as { t: string }).t)
    if (!got) throw unauth('Invalid unsubscribe link')
    return got
  }
  // Opening only shows a button and does not unsubscribe on the spot: mail clients and antivirus software open links in advance
  app.get('/w/api/mail/unsubscribe', async (req, reply) => {
    checkInput(req)
    const t = tokenOf(req)
    return reply
      .code(200)
      .header('Content-Type', 'text/html; charset=utf-8')
      .header('Content-Security-Policy', PAGE_CSP)
      .header('Referrer-Policy', 'no-referrer')
      .header('Cache-Control', 'no-store')
      .send(renderUnsubscribePage({ lang: mailLangOf(req.headers['accept-language']), all: t.owner === null, done: false }))
  })
  // Both the button and the mail client's "one-click unsubscribe" (List-Unsubscribe-Post, RFC 8058) POST here. The credential is the token in the link, the cookie is not looked at, so the cross-site header is not checked
  app.post('/w/api/mail/unsubscribe', async (req, reply) => {
    checkInput(req)
    const t = tokenOf(req)
    await optOut(ctx, t.visitor, t.owner)
    return reply
      .code(200)
      .header('Content-Type', 'text/html; charset=utf-8')
      .header('Content-Security-Policy', PAGE_CSP)
      .header('Referrer-Policy', 'no-referrer')
      .header('Cache-Control', 'no-store')
      .send(renderUnsubscribePage({ lang: mailLangOf(req.headers['accept-language']), all: t.owner === null, done: true }))
  })
}
