// Short-ID endpoints (docs/architecture-identity.md sections 4 and 5, api-account.md 2.16).
//
//   GET  /v1/ids/check?name=&words=   whether a name is available, with 2 available alternatives (anyone can call, rate-limited by network address)
//   POST /v1/ids/ticket               a phone on this server gets a 10-minute ticket (device signature; 409 if there is no identity record)
//   POST /v1/ids/email/start, /verify people on other servers verify an email first and exchange it for a ticket (only when the registry is on)
//   POST /v1/ids/claim                claim with a ticket: phone check → per-layer limits → in one transaction write the name, the registry entry, mark the ticket used, record one on the phone
//   POST /v1/ids/rename               rename (renameName in clone/names.ts)
//   GET  /v1/ids/me, PUT /v1/ids/settings  own ID, when it can be changed again, two switches
//   GET  /v1/ids/{name}               name → identity record and which server; for the person's own people also the public name and avatar and whether the clone is on (anyone can call, rate-limited)
//
// The registry (DIRECTORY=on) is only on in the official environment. When off (self-hosted): people on this server can still use a ticket to create their own name on this server,
// with no phone check and no limits (chat.acme.com/u/{name}); people from other servers cannot claim here.
import { randomInt } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type pg from 'pg'
import { cloneState } from '../clone/settings.ts'
import { checkName, NAME_MAX, NAME_MIN, nameKey, nameProblem, nameState, renameName } from '../clone/names.ts'
import type { Ctx } from '../context.ts'
import { one, q, rateFull, rateHit } from '../db.ts'
import { ApiError, bad, conflict, expired, forbidden, notFound, unauth } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { renderIdCodeMail } from '../mail/id-templates.ts'
import { isSuppressed } from '../mail/send.ts'
import { mailLangOf } from '../mail/templates.ts'
import { accountMailTo, peopleActor, requireTerms, utcDay } from '../people/common.ts'
import { identityOf, serverOrigin } from '../people/identity.ts'
import { type HomeRecord, type IdentityRecord, verifyHome, verifyIdentity, homeByCurrentKey } from '../people/identity-format.ts'
import { inTx } from '../people/tx.ts'
import { publicCard } from '../profiles/store.ts'
import { keyedHash, randomId, randomToken, safeEqual, sha256hex, vaultDecrypt, vaultEncrypt, verifyEd25519 } from '../security/crypto.ts'
import { webOrigin } from '../web/config.ts'
import { LIMITS_DEFAULT } from './config.ts'
import { domainOf, isPublicMail, isThrowaway, sameMailbox, siteOf, siteOfHost } from './mailbox-of.ts'
import { checkPhone, claimHash, type PhoneProof } from './phone.ts'
import { peerHost } from '../peer/fetch.ts'
import { idSettings, saveIdSettings } from './settings.ts'
import { cancelForPerson } from './recover.ts'

export const TICKET_TTL_MS = 10 * 60_000
const CODE_TTL_MS = 10 * 60_000
const CODE_TRIES = 5
/** Checking names and looking people up by name: per network address per minute */
export const ID_CHECK_PER_MIN = 60
export const ID_LOOKUP_PER_MIN = 120
/** People on other servers requesting a code: per email per hour, per network address per hour */
const ID_MAIL_PER_HOUR = 5
const ID_MAIL_IP_PER_HOUR = 20
/** After the one-click tightening: this many per email domain and per server per day (a tenth of normal, at least 1) */
const strictOf = (n: number) => Math.max(1, Math.floor(n / 10))

/** People on other servers sign "I want to claim this name": the ticket, name and person id are all inside; with only the identity record (which is public) anyone could claim on someone else's behalf */
export const claimSigText = (ticket: string, name: string, person: string): string =>
  `couchship:id-claim-sig|${ticket}|${name}|${person}`

const DAY = 24 * 3600_000
const HOUR = 3600_000

/** One-click tightening (ids_strict in server_flags, switched in the admin console) */
export async function idsStrict(ctx: Ctx): Promise<boolean> {
  const r = await one<{ value: string }>(ctx.db, "SELECT value FROM server_flags WHERE name = 'ids_strict'")
  return r?.value === 'true'
}

/** Public ID link (https://openpeas.com/u/{name}; before 2026-12-15 it was couchship.com); null if the web address is not configured */
export const idUrl = (ctx: Ctx, name: string): string | null => {
  const o = webOrigin(ctx)
  return o ? `${o}/u/${name}` : null
}

const limits = (ctx: Ctx) => ({ ...LIMITS_DEFAULT, ...Object.fromEntries(Object.entries(ctx.config.directory?.limits ?? {}).filter(([, v]) => v !== undefined)) })

/** Network address: counting and the admin console's batch view both use a keyed hash, the original is not stored */
const netHash = (ctx: Ctx, req: FastifyRequest) => keyedHash(ctx.config.dataKey, `ids-net:${ctx.clientIp(req)}`)
export const mailHash = (ctx: Ctx, email: string) => keyedHash(ctx.config.dataKey, `ids-mail:${sameMailbox(email)}`)
/** Hash of the email as typed (only lowercased): checked together with the one above when recovering an ID (otherwise comparing only by "several spellings count as one" would also match someone entering victim+x@) */
export const mailExactHash = (ctx: Ctx, email: string) => keyedHash(ctx.config.dataKey, `ids-mail-exact:${email.trim().toLowerCase()}`)

export async function ipLimit(ctx: Ctx, req: FastifyRequest, prefix: string, limit: number, windowMs: number): Promise<void> {
  const hit = await rateHit(ctx.db, `${prefix}${netHash(ctx, req)}`, limit, windowMs, ctx.now())
  if (!hit.allowed) throw new ApiError(429, 'rate_limited', 'Too fast, try again shortly', hit.resetSec)
}

// ---------- alternative names ----------

/** Digits not used for padding: 88 is a hate-symbol code in the US and Germany, 14 likewise, and 4 is unlucky in Chinese, Japanese and Korean */
const BAD_NUMBERS = /(^|[^0-9])(88|14|4|18|1488)$/
/** What a padded name may not end with: those numbers also as the end of a longer one (488, 214), and a
 * name whose own last digit joins the padding into one (li8 + 8) */
const BAD_END = /(88|14|18)$|(^|[^0-9])4$/
function suffixes(n: number): string[] {
  const out = new Set<string>()
  while (out.size < n) {
    const s = String(randomInt(2, 1000))
    if (!BAD_NUMBERS.test(s) && !BAD_END.test(s)) out.add(s)
  }
  return [...out]
}
/** words: the pinyin or English of their name (the phone converts it with the system, e.g. "li qin"), used to build alternatives; name: what they typed now */
export function candidates(name: string, words: string): string[] {
  const parts = words
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, 4)
  const bases = new Set<string>()
  const clean = name.toLowerCase().replace(/[^a-z0-9._-]/g, '').replace(/^[._-]+|[._-]+$/g, '')
  if (clean) bases.add(clean)
  if (parts.length > 0) {
    bases.add(parts.join(''))
    if (parts.length > 1) {
      bases.add(parts.join('.'))
      bases.add([...parts].reverse().join(''))
      bases.add([...parts].reverse().join('.'))
      bases.add(parts.join('_'))
    }
  }
  const out: string[] = []
  for (const b of bases) {
    if (b.length > NAME_MAX - 4) continue
    if (b.length >= NAME_MIN) out.push(b)
    for (const s of suffixes(3)) if (!BAD_END.test(`${b}${s}`)) out.push(`${b}${s}`)
    if (b.length + 4 <= NAME_MAX) out.push(`${b}.${suffixes(1)[0]}`)
  }
  return [...new Set(out)].filter((c) => c !== clean && nameProblem(c) === null)
}

async function suggest(ctx: Ctx, name: string, words: string, n = 2): Promise<string[]> {
  const list = candidates(name, words)
  if (list.length === 0) return []
  const keys = list.map(nameKey)
  const taken = new Set(
    (
      await q<{ name_key: string }>(
        ctx.db,
        `SELECT name_key FROM public_names WHERE name_key = ANY ($1)
         UNION SELECT name_key FROM reserved_public_names WHERE name_key = ANY ($1)`,
        [keys],
      )
    ).map((r) => r.name_key),
  )
  const seen = new Set<string>()
  const out: string[] = []
  for (const c of list) {
    const k = nameKey(c)
    if (taken.has(k) || seen.has(k)) continue
    seen.add(k)
    out.push(c)
    if (out.length === n) break
  }
  return out
}

// ---------- tickets ----------

interface Ticket {
  id: string
  account_id: string | null
  email_hash: string
  email_enc: string | null
  mail_domain: string | null
  expires_ms: string
  used_ms: string | null
}

async function newTicket(
  c: pg.PoolClient | Ctx['db'],
  o: { id?: string; accountId: string | null; emailHash: string; emailEnc: string | null; domain: string; now: number },
): Promise<string> {
  const ticket = randomToken(32)
  await c.query(
    `INSERT INTO id_tickets (id, ticket_hash, account_id, email_hash, email_enc, mail_domain, expires_ms)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (id) DO UPDATE SET ticket_hash = $2, code_hash = NULL, expires_ms = $7`,
    [
      o.id ?? randomId('idt'),
      sha256hex(ticket),
      o.accountId,
      o.emailHash,
      o.emailEnc,
      isPublicMail(o.domain) ? null : siteOfHost(o.domain),
      o.now + TICKET_TTL_MS,
    ],
  )
  return ticket
}

// ---------- name → person ----------

export interface IdOwner {
  /** The name currently in use (what was clicked may be an old one) */
  name: string
  person_id: string
  records: IdentityRecord[]
  home: HomeRecord
  /** Only people on this server have it */
  account_id: string | null
}
/** Name (current and previous both count) → person. null if missing, disabled, deleted, or a person on this server without an identity record yet */
export async function ownerOfName(ctx: Ctx, raw: string): Promise<IdOwner | null> {
  const r = await one<{ account_id: string | null; person_id: string | null }>(
    ctx.db,
    `SELECT n.account_id, n.person_id FROM public_names n
     LEFT JOIN accounts a ON a.id = n.account_id
     WHERE n.name_key = $1 AND n.disabled_ms IS NULL
       AND ((n.account_id IS NOT NULL AND a.status = 'active') OR (n.account_id IS NULL AND n.person_id IS NOT NULL))`,
    [nameKey(raw)],
  )
  if (!r) return null
  if (r.account_id) {
    const id = await identityOf(ctx.db, r.account_id)
    const cur = await one<{ name: string }>(ctx.db, 'SELECT name FROM public_names WHERE account_id = $1 AND old_ms IS NULL AND disabled_ms IS NULL', [r.account_id])
    if (!id || !cur) return null
    return { name: cur.name, person_id: id.person_id, records: id.records, home: id.home, account_id: r.account_id }
  }
  const d = await one<{ records: string; home: string }>(ctx.db, 'SELECT records, home FROM directory_people WHERE person_id = $1', [r.person_id])
  const cur = await one<{ name: string }>(ctx.db, 'SELECT name FROM public_names WHERE person_id = $1 AND old_ms IS NULL AND disabled_ms IS NULL', [r.person_id])
  if (!d?.records || !d.home || !cur) return null
  return { name: cur.name, person_id: r.person_id as string, records: JSON.parse(d.records), home: JSON.parse(d.home), account_id: null }
}

// ---------- routes ----------

const CLAIM_ERR = {
  taken: () => new ApiError(409, 'conflict', 'This name is already taken', undefined, { result: 'taken' }),
  mine: () => new ApiError(409, 'conflict', 'Already has an ID, use rename to change it', undefined, { result: 'mine' }),
}

export function registerIdRoutes(app: FastifyInstance, ctx: Ctx): void {
  const dir = () => ctx.config.directory

  app.get('/v1/ids/check', async (req, reply) => {
    checkInput(req)
    await ipLimit(ctx, req, 'ids-check:', ID_CHECK_PER_MIN, 60_000)
    const { name, words } = req.query as { name?: string; words?: string }
    if (!name) throw bad('name is required')
    const result = await checkName(ctx, name)
    const suggestions = await suggest(ctx, name, words ?? '')
    return reply.code(200).send({ result, suggestions })
  })

  // A phone on this server: the device signature already says who it is, and the email was verified at sign-in, so no need to verify again
  app.post('/v1/ids/ticket', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    if (actor.device.kind !== 'phone') throw forbidden('Must be claimed on the phone')
    checkInput(req)
    await requireTerms(ctx, actor.account_id)
    const me = actor.account_id
    if (!(await identityOf(ctx.db, me))) throw new ApiError(409, 'conflict', 'No identity record yet', undefined, { result: 'no_identity' })
    if ((await nameState(ctx, me)).name) throw CLAIM_ERR.mine()
    const email = await accountMailTo(ctx.db, ctx.config.dataKey, me)
    if (!email) throw new ApiError(409, 'conflict', 'The account has no email', undefined, { result: 'no_email' })
    const now = ctx.now()
    const ticket = await newTicket(ctx.db, {
      accountId: me,
      emailHash: mailHash(ctx, email),
      emailEnc: null,
      domain: domainOf(email),
      now,
    })
    return reply.code(201).send({ ticket, expires_at: new Date(now + TICKET_TTL_MS).toISOString(), phone_check: dir() !== undefined })
  })

  // People on other servers: verify the email first. Disposable mailboxes are refused; sending mail is rate-limited like sign-in
  app.post('/v1/ids/email/start', async (req, reply) => {
    checkInput(req)
    if (!dir()) throw notFound('Endpoint not found')
    await ipLimit(ctx, req, 'ids-mail-ip:', ID_MAIL_IP_PER_HOUR, HOUR)
    const email = (req.body as { email: string }).email.toLowerCase()
    if (!/^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/.test(email)) throw bad('Invalid email format')
    const domain = domainOf(email)
    if (isThrowaway(domain)) throw new ApiError(422, 'throwaway_email', 'Disposable email addresses cannot be used to claim an ID')
    const hash = mailHash(ctx, email)
    const per = await rateHit(ctx.db, `ids-mail:${hash}`, ID_MAIL_PER_HOUR, HOUR, ctx.now())
    if (!per.allowed) throw new ApiError(429, 'rate_limited', 'Too many requests for this email', per.resetSec)
    const now = ctx.now()
    const id = randomId('idt')
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    await q(
      ctx.db,
      `INSERT INTO id_tickets (id, email_hash, email_enc, mail_domain, code_hash, expires_ms) VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, hash, vaultEncrypt(ctx.config.dataKey, email), isPublicMail(domain) ? null : siteOfHost(domain), sha256hex(`${id}:${code}`), now + CODE_TTL_MS],
    )
    if (!(await isSuppressed(ctx, email))) {
      const lang = mailLangOf(req.headers['accept-language'])
      try {
        await ctx.mailer.send({ to: email, ...renderIdCodeMail({ code, ttlMinutes: CODE_TTL_MS / 60_000, lang }), kind: 'id_code', lang, at: now, code })
      } catch (e) {
        await q(ctx.db, 'DELETE FROM id_tickets WHERE id = $1', [id])
        throw e
      }
    } else await q(ctx.db, 'DELETE FROM id_tickets WHERE id = $1', [id])
    return reply.code(202).send({ challenge_id: id, expires_at: new Date(now + CODE_TTL_MS).toISOString() })
  })

  // A server without the registry cannot send codes (the start endpoint is 404), so there is naturally no challenge at all here; always "invalid code"
  app.post('/v1/ids/email/verify', async (req, reply) => {
    checkInput(req)
    await ipLimit(ctx, req, 'ids-verify:', 30, HOUR)
    const { challenge_id, code } = req.body as { challenge_id: string; code: string }
    const now = ctx.now()
    // Each submission first records an attempt atomically (past 5 wrong attempts or expired cannot be recorded), and only then compares: concurrent guessing cannot get around the 5 attempts
    const row = await one<{ code_hash: string }>(
      ctx.db,
      `UPDATE id_tickets SET attempts = attempts + 1
       WHERE id = $1 AND account_id IS NULL AND ticket_hash IS NULL AND code_hash IS NOT NULL AND attempts < $2 AND expires_ms > $3
       RETURNING code_hash`,
      [challenge_id, CODE_TRIES, now],
    )
    if (!row) {
      const there = await one(ctx.db, 'SELECT 1 AS x FROM id_tickets WHERE id = $1 AND code_hash IS NOT NULL', [challenge_id])
      if (!there) throw unauth('Invalid code')
      throw expired('Code expired, request a new one')
    }
    if (!safeEqual(row.code_hash, sha256hex(`${challenge_id}:${code}`))) throw new ApiError(400, 'invalid_code', 'Invalid code')
    const ticket = randomToken(32)
    const done = await q(
      ctx.db,
      `UPDATE id_tickets SET ticket_hash = $2, code_hash = NULL, expires_ms = $3
       WHERE id = $1 AND code_hash = $4 AND attempts <= $5 RETURNING 1 AS x`,
      [challenge_id, sha256hex(ticket), now + TICKET_TTL_MS, row.code_hash, CODE_TRIES],
    )
    if (done.length !== 1) throw unauth('Invalid code')
    return reply.code(200).send({ ticket, expires_at: new Date(now + TICKET_TTL_MS).toISOString() })
  })

  app.post('/v1/ids/claim', async (req, reply) => {
    checkInput(req)
    const body = req.body as {
      ticket: string
      name: string
      phone?: PhoneProof
      identity?: IdentityRecord[]
      home?: HomeRecord
      sig?: string
    }
    const d = dir()
    const L = limits(ctx)
    const net = netHash(ctx, req)
    const now = ctx.now()
    // Layer 5: per network address per hour (failed ones count too)
    if (d) {
      const hit = await rateHit(ctx.db, `ids-net:${net}`, L.netPerHour, HOUR, now)
      if (!hit.allowed) throw new ApiError(429, 'rate_limited', 'Too fast, try again shortly', hit.resetSec)
    }
    // From checking the per-layer limits to writing the result and recording one on the phone, the whole server claims one at a time: DeviceCheck only has "count" and "write" steps,
    // no "compare and write", and the per-domain and per-server daily counts are also read-then-add; without serializing, concurrent requests could get around them. ID claims are rare, so serial is fine
    return withClaimLock(ctx, async () => {
    const t = await one<Ticket>(
      ctx.db,
      'SELECT id, account_id, email_hash, email_enc, mail_domain, expires_ms, used_ms FROM id_tickets WHERE ticket_hash = $1',
      [sha256hex(body.ticket)],
    )
    // No such ticket: wrong credential, 401; used or expired: 410
    if (!t) throw unauth('Invalid ticket')
    if (t.used_ms !== null || Number(t.expires_ms) <= now) throw expired('Ticket expired, get a new one')
    // People on other servers: the hash of the claiming email as typed (used when recovering, ids/recover.ts). The email ciphertext in the ticket exists only during these 10 minutes
    const exactHash = !t.account_id && t.email_enc ? mailExactHash(ctx, vaultDecrypt(ctx.config.dataKey, t.email_enc)) : null
    const name = body.name.toLowerCase()
    const can = await checkName(ctx, name)
    if (can === 'taken') throw CLAIM_ERR.taken()
    if (can !== 'available') throw new ApiError(422, 'name_not_allowed', 'This name is not allowed', undefined, { result: can })

    // Who: for people on this server, look at the ticket; for people on other servers, they submit the identity record and the server they are on, then sign this particular claim with the account key
    let person: string
    let records: IdentityRecord[] | null = null
    let home: HomeRecord | null = null
    let site: string | null = null
    if (t.account_id) {
      if (body.identity !== undefined || body.home !== undefined || body.sig !== undefined) throw bad('People on this server must not send identity, home or sig')
      const id = await identityOf(ctx.db, t.account_id)
      if (!id) throw new ApiError(409, 'conflict', 'No identity record yet', undefined, { result: 'no_identity' })
      person = id.person_id
    } else {
      if (!d) throw notFound('Endpoint not found')
      const id = verifyIdentity(body.identity)
      if (!id || !body.home || !verifyHome(body.home, id)) throw bad('identity and home do not match')
      // Identity chains reset by email: the reset entry is signed by the server key with its public key inside itself, so we cannot check here that the server really published it,
      // and all are refused (otherwise anyone could submit a self-signed reset for someone else's link and claim their person id). Once servers interoperate, check against /.well-known/couchship and relax this
      if (id.resets.length > 0) throw bad('The identity record contains an email reset, first swap keys with a device on the original server')
      if (body.home.identity_seq < Math.max(0, ...id.resets)) throw bad('home was signed by an old key')
      const mine = serverOrigin(ctx)
      if (mine && body.home.server === mine) throw bad('People on this server get a ticket with a device signature')
      if (!body.sig || !verifyEd25519(id.keys[id.keys.length - 1], claimSigText(body.ticket, name, id.person_id), body.sig))
        throw bad('sig does not match')
      if (await one(ctx.db, 'SELECT 1 AS x FROM people_identities WHERE person_id = $1', [id.person_id])) throw bad('People on this server get a ticket with a device signature')
      person = id.person_id
      records = body.identity as IdentityRecord[]
      home = body.home
      site = siteOf(home.server)
    }
    if (await one(ctx.db, 'SELECT 1 AS x FROM public_names WHERE person_id = $1 AND old_ms IS NULL', [person])) throw CLAIM_ERR.mine()
    if (t.account_id && (await nameState(ctx, t.account_id)).name) throw CLAIM_ERR.mine()

    let used: (() => Promise<void>) | null = null
    let platform: PhoneProof['platform'] = 'test'
    const strict = d ? await idsStrict(ctx) : false
    if (d) {
      // Layer 2: one ID per email
      if (await one(ctx.db, 'SELECT 1 AS x FROM directory_people WHERE email_hash = $1', [t.email_hash]))
        throw new ApiError(409, 'conflict', 'This email has already claimed an ID', undefined, { result: 'email_used' })
      // Layers 3 and 4: per email domain and per other server per day (counted by successful claims: read first, add after success)
      const day = utcDay(now)
      const domKey = t.mail_domain ? `ids-dom:${keyedHash(ctx.config.dataKey, t.mail_domain)}:${day}` : null
      const siteKey = site ? `ids-site:${keyedHash(ctx.config.dataKey, site)}:${day}` : null
      const domMax = strict ? strictOf(L.domainPerDay) : L.domainPerDay
      const siteMax = strict ? strictOf(L.serverPerDay) : L.serverPerDay
      if ((domKey && (await rateFull(ctx.db, domKey, domMax, DAY, now)).full) || (siteKey && (await rateFull(ctx.db, siteKey, siteMax, DAY, now)).full))
        throw new ApiError(429, 'too_many_today', 'Too many claims today, try again tomorrow')
      // Layer 1: real phone. The result is bound to this claim (ticket, name, person id)
      if (!body.phone) throw new ApiError(403, 'phone_check', 'This phone cannot claim an ID for now')
      const p = await checkPhone(ctx, body.phone, claimHash(body.ticket, name, person), strict)
      if (!p.ok) {
        if (p.reason === 'phone_full') throw new ApiError(403, 'phone_full', 'This phone has claimed its full quota this year')
        ctx.warn?.(`phone check failed: ${p.why}`)
        throw new ApiError(403, 'phone_check', 'This phone cannot claim an ID for now')
      }
      used = p.used
      platform = body.phone.platform
      const after = async () => {
        if (domKey) await rateHit(ctx.db, domKey, domMax, DAY, now)
        if (siteKey) await rateHit(ctx.db, siteKey, siteMax, DAY, now)
      }
      await claimTx()
      await after()
    } else await claimTx()

    async function claimTx(): Promise<void> {
      const r = await inTx(ctx, async (c) => {
        const lock = await c.query('SELECT 1 FROM id_tickets WHERE id = $1 AND used_ms IS NULL AND expires_ms > $2 FOR UPDATE', [t!.id, now])
        if (lock.rowCount !== 1) return 'expired' as const
        const got = await c.query(
          `INSERT INTO public_names (name_key, name, account_id, person_id, created_ms) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
          [nameKey(name), name, t!.account_id, t!.account_id ? null : person, now],
        )
        if (got.rowCount !== 1) return 'taken' as const
        if (d) {
          const dp = await c.query(
            `INSERT INTO directory_people (person_id, account_id, email_hash, email_enc, records, home, platform, mail_domain, server_site, net_hash, claimed_ms, email_exact_hash)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT DO NOTHING`,
            [person, t!.account_id, t!.email_hash, null, records && JSON.stringify(records), home && JSON.stringify(home), platform, t!.mail_domain, site, net, now, exactHash],
          )
          if (dp.rowCount !== 1) return 'email_used' as const
        }
        await c.query('UPDATE id_tickets SET used_ms = $2 WHERE id = $1', [t!.id, now])
        // Record one on the phone: if it cannot be recorded everything is rolled back (this claim does not count)
        if (used) await used()
        return 'ok' as const
      })
      if (r === 'expired') throw expired('Ticket expired, get a new one')
      if (r === 'taken') {
        // Someone else got there first, or the person claimed twice concurrently
        if (await one(ctx.db, 'SELECT 1 AS x FROM public_names WHERE (account_id = $1 OR person_id = $2) AND old_ms IS NULL', [t!.account_id, person]))
          throw CLAIM_ERR.mine()
        throw CLAIM_ERR.taken()
      }
      if (r === 'email_used') throw new ApiError(409, 'conflict', 'This email has already claimed an ID', undefined, { result: 'email_used' })
    }
    return reply.code(201).send({ name, url: idUrl(ctx, name), person_id: person })
    })
  })

  app.post('/v1/ids/rename', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    if (actor.device.kind !== 'phone') throw forbidden('Must be changed on the phone')
    checkInput(req)
    await requireTerms(ctx, actor.account_id)
    const r = await renameName(ctx, actor.account_id, (req.body as { name: string }).name)
    if (r === 'ok' || r === 'same') return reply.code(200).send(await meOf(actor.account_id))
    if (r === 'none') throw new ApiError(409, 'conflict', 'No ID yet', undefined, { result: r })
    if (r === 'too_soon' || r === 'full' || r === 'disabled' || r === 'taken')
      throw new ApiError(409, 'conflict', 'Cannot change to this right now', undefined, { result: r, ...(r === 'too_soon' ? { me: await meOf(actor.account_id) } : {}) })
    throw new ApiError(422, 'name_not_allowed', 'This name is not allowed', undefined, { result: r })
  })

  const meOf = async (accountId: string) => {
    const s = await nameState(ctx, accountId)
    const st = await idSettings(ctx.db, accountId)
    return {
      name: s.name,
      url: s.name ? idUrl(ctx, s.name) : null,
      disabled: s.disabled,
      old: s.old,
      rename_after_ms: s.rename_after_ms,
      // Changed within the year → wait; 3 kept → can only switch back to a previously used one
      names_left: Math.max(0, 3 - (s.name ? 1 : 0) - s.old.length),
      add_by_id: st.add_by_id,
      card_public: st.card_public,
      // Whether this server has a registry: if not, names created exist only on this server (chat.acme.com/u/...), with no phone check
      directory: dir() !== undefined,
    }
  }

  app.get('/v1/ids/me', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    return reply.code(200).send(await meOf(actor.account_id))
  })

  app.put('/v1/ids/settings', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const b = req.body as { add_by_id?: boolean; card_public?: boolean }
    await saveIdSettings(ctx, actor.account_id, b)
    return reply.code(200).send(await meOf(actor.account_id))
  })

  // Person id → identity record and which server (unified ID block 3: a person on another server scanned a face-to-face code, and their server comes to fetch). The identity record is public anyway, so no name or avatar is given
  app.get('/v1/ids/person/:person_id', async (req, reply) => {
    checkInput(req)
    await ipLimit(ctx, req, 'ids-look:', ID_LOOKUP_PER_MIN, 60_000)
    const r = await one<{ account_id: string }>(
      ctx.db,
      `SELECT i.account_id FROM people_identities i JOIN accounts a ON a.id = i.account_id AND a.status = 'active'
       WHERE i.person_id = $1 AND a.home_server IS NULL`,
      [(req.params as { person_id: string }).person_id],
    )
    const id = r ? await identityOf(ctx.db, r.account_id) : null
    if (id) return reply.code(200).send({ person_id: id.person_id, server: id.home.server || serverOrigin(ctx), identity: { records: id.records, home: id.home } })
    // A person who moved away from this server (unified ID block 4, 8.1: after their computer was invalidated it asks where they moved): returns the home they submitted when moving; the record and the home are both signed by themself
    const gone = await one<{ records: string; home: string }>(
      ctx.db,
      `SELECT i.records, i.home FROM people_identities i JOIN accounts a ON a.id = i.account_id
       WHERE i.person_id = $1 AND a.home_server IS NOT NULL AND EXISTS (SELECT 1 FROM audit_events e WHERE e.account_id = i.account_id AND e.event = 'identity.moved_away')`,
      [(req.params as { person_id: string }).person_id],
    )
    if (gone) {
      const home = JSON.parse(gone.home) as HomeRecord
      return reply.code(200).send({ person_id: home.person_id, server: home.server, identity: { records: JSON.parse(gone.records), home } })
    }
    // A person who claimed a short ID at the registry and lives on another server (unified ID block 4: when contacts were not notified of the move and the computer follows, it asks by person id)
    const d = await one<{ records: string | null; home: string | null }>(ctx.db, 'SELECT records, home FROM directory_people WHERE person_id = $1 AND account_id IS NULL', [(req.params as { person_id: string }).person_id])
    if (!d?.records || !d.home) throw notFound()
    const home = JSON.parse(d.home) as HomeRecord
    return reply.code(200).send({ person_id: home.person_id, server: home.server, identity: { records: JSON.parse(d.records), home } })
  })

  // A person who claimed a short ID and lives on another server has moved: submit a new "which server I am on" (signed by their current account key, higher version), and the registry follows (architecture-identity section 8 step 5).
  // The identity record may only be appended to, and ones with an "email reset" are refused. No sign-in: the signature is the credential
  app.post('/v1/ids/home', async (req, reply) => {
    checkInput(req)
    // Own counter (not shared with lookups), 20 per network address per hour
    await ipLimit(ctx, req, 'ids-home:', 20, 3600_000)
    const { identity } = req.body as { identity: { records: IdentityRecord[]; home: HomeRecord } }
    const id = verifyIdentity(identity.records)
    // Only the current key's signature counts (old keys and revoked recovery codes cannot point the short ID somewhere else)
    if (!id || id.resets.length > 0 || !homeByCurrentKey(identity.home, id)) throw unauth('Signature does not match')
    if (!peerHost(identity.home.server)) throw bad('Invalid server address')
    // Same transaction as the "recover by email" due-time step, locking that row first: if both come at once only one side succeeds
    const r = await inTx(ctx, async (c) => {
      await c.query("SELECT 1 FROM id_recoveries WHERE person_id = $1 AND state = 'waiting' FOR UPDATE", [id.person_id])
      const d = await one<{ records: string; home: string }>(c, 'SELECT records, home FROM directory_people WHERE person_id = $1 AND account_id IS NULL AND records IS NOT NULL FOR UPDATE', [id.person_id])
      if (!d) return 'none' as const
      const old = JSON.parse(d.records) as IdentityRecord[]
      if (identity.records.length < old.length || JSON.stringify(identity.records.slice(0, old.length)) !== JSON.stringify(old)) return 'fork' as const
      if (identity.home.version <= (JSON.parse(d.home) as HomeRecord).version) return 'old' as const
      await c.query('UPDATE directory_people SET records = $2, home = $3, server_site = $4 WHERE person_id = $1 AND account_id IS NULL', [id.person_id, JSON.stringify(identity.records), JSON.stringify(identity.home), siteOf(identity.home.server)])
      // They still hold the current key: anyone recovering their ID by email is cancelled (ids/recover.ts)
      await cancelForPerson(ctx, id.person_id, c)
      return 'ok' as const
    })
    if (r === 'none') throw notFound()
    if (r === 'fork') throw conflict('Identity record cannot be appended')
    if (r === 'old') throw conflict('home version must be higher than the current one')
    ctx.warn?.('A short ID at the registry changed its server')
    return reply.code(200).send({ server: identity.home.server })
  })

  // Name → person. Found or not, the answer looks the same (IDs are public anyway); no email. For people who turned off "make name and avatar public" only the ID is left
  app.get('/v1/ids/:name', async (req, reply) => {
    checkInput(req)
    await ipLimit(ctx, req, 'ids-look:', ID_LOOKUP_PER_MIN, 60_000)
    const o = await ownerOfName(ctx, (req.params as { name: string }).name)
    if (!o) throw notFound('ID not found')
    const out: Record<string, unknown> = {
      name: o.name,
      url: idUrl(ctx, o.name),
      person_id: o.person_id,
      server: o.home.server || serverOrigin(ctx),
      identity: { records: o.records, home: o.home },
    }
    if (o.account_id) {
      const st = await idSettings(ctx.db, o.account_id)
      const card = st.card_public ? await publicCard(ctx, o.account_id) : null
      if (card) out.card = card
      out.clone = (await cloneState(ctx, o.account_id))?.awake === true
    }
    reply.header('X-Robots-Tag', 'noindex')
    return reply.code(200).send(out)
  })
}

/** Global lock around claiming an ID (one claim at a time per server). If it cannot be acquired within 20 seconds, answer "too many people claiming" */
async function withClaimLock<T>(ctx: Ctx, fn: () => Promise<T>): Promise<T> {
  const c = await ctx.db.connect()
  try {
    await c.query("SET lock_timeout = '20s'")
    try {
      await c.query("SELECT pg_advisory_lock(hashtextextended('ids-claim', 0))")
    } catch {
      throw new ApiError(429, 'rate_limited', 'Too many claims right now, try again shortly', 5)
    }
    try {
      return await fn()
    } finally {
      await c.query("SELECT pg_advisory_unlock(hashtextextended('ids-claim', 0))").catch(() => {})
    }
  } finally {
    await c.query('RESET lock_timeout').catch(() => {})
    c.release()
  }
}
