// Recovering an ID through the registry by the email used when claiming it, when all devices are lost and the original server is gone (unified ID block 4, docs/architecture-identity.md section 9 row 4,
// api-account.md 2.21). Only exists on the registry (official, DIRECTORY=on).
//
// Who can use it: people on other servers who claimed a short ID at the registry (directory_people.account_id is null; it keeps their identity record and "which server I am on").
//   The registry stores only keyed hashes of the claiming email (two kinds: normalized so several spellings count as one, and as-is; email_enc is always empty, the plain email is never stored),
//   enough to check the email they type now, nothing else is stored. People on the official server do not use this path: the official server is the registry, and they use the 24-hour reset in the account as before (people/keys.ts).
//
//   POST /v1/ids/recover/start   first sign in to a new account on the official server as usual; enter the ID and the email used when claiming. A code is sent only if they match; otherwise it still returns 202 (cannot tell whether the email was right)
//   POST /v1/ids/recover/verify  submit the code: only if the original server is confirmed unreachable does the 24-hour wait start, and that email gets "someone is recovering your ID, click here to cancel"
//   GET  /v1/ids/recover         where the wait stands; when due, returns the values the phone needs to sign "I am on the official server"
//   POST /v1/ids/recover/finish  when due, the original server was confirmed unreachable often enough, and the identity record is unchanged: the registry signs an identity.reset (registering the new account's account key),
//                                the person moves into this new account (merging in their stand-in on the official server if there is one), and the short ID is re-attached. Contacts see "key changed" and must confirm (as existing)
//   POST /v1/ids/recover/cancel  the cancel link in the mail (one-time token, no sign-in); or the device doing the recovery cancels itself
//   POST /v1/ids/recover/object  the person's own device says "I'm still here" (signed by the device key, with the device list signed by the account key): cancels. An App not on the official server, having claimed an ID, submits one every so often
//   The person submitting a new "which server I am on" to the registry (POST /v1/ids/home) also cancels (routes.ts calls cancelForPerson).
//
// How "the original server is gone" is decided (security review of block 4): probing has three outcomes: answered (any HTTP response, whatever the status) /
//   confirmed unreachable (no such domain, cannot connect, timeout) / uncertain (no slot free, resolves to an internal network, bad address). Probing uses its own slots (PROBE_MAX_INFLIGHT in
//   peer/fetch.ts); only the code submission and the scheduled job probe, finish does not: while waiting, the scheduled job probes hourly and a single answer cancels;
//   a correctly signed request from it to the official server in this period (peer_servers.seen_ms) also cancels; "confirmed unreachable" is timestamped, and at the due time there must have been one in
//   every 2.5 hours of the last 24 hours to let it through (uncertain or unprobed stretches postpone, they do not release). Not submitted within 7 days after due: cancelled.
import { jobFailed } from '../metrics/jobs.ts'
import { randomInt, sign } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type pg from 'pg'
import type { Ctx } from '../context.ts'
import { one, q, rateHit } from '../db.ts'
import { ApiError, bad, conflict, expired, notFound, unauth } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { renderIdRecoverCodeMail, renderIdRecoverNoticeMail } from '../mail/id-templates.ts'
import { isSuppressed } from '../mail/send.ts'
import { mailLangOf } from '../mail/templates.ts'
import { PeerFetchError, peerFetch } from '../peer/fetch.ts'
import { absorb } from '../peer/move.ts'
import { checkList, localByPerson } from '../peer/people.ts'
import { selfOrigin } from '../peer/servers.ts'
import { peopleActor, rateKey } from '../people/common.ts'
import { identityOf, serverKey } from '../people/identity.ts'
import {
  type HomeRecord,
  homeByCurrentKey,
  type IdentityRecord,
  recordHash,
  signedText,
  verifyIdentity,
} from '../people/identity-format.ts'
import { inTx } from '../people/tx.ts'
import {
  keyedHash,
  randomId,
  randomToken,
  safeEqual,
  sha256hex,
  vaultDecrypt,
  vaultEncrypt,
  verifyEd25519,
} from '../security/crypto.ts'
import { ipLimit, mailExactHash, mailHash, ownerOfName } from './routes.ts'

export const RECOVER_WAIT_MS = 24 * 3600_000
/** How long after the due time before it is cancelled if not submitted (so nobody can pick the moment the original is under maintenance to submit) */
export const RECOVER_READY_MS = 7 * 24 * 3600_000
/** How often the scheduled job probes the original server while waiting */
export const PROBE_EVERY_MS = 3600_000
/** At the due time, how often within the recent window there must be a "confirmed unreachable" */
export const DOWN_SPAN_MS = 24 * 3600_000
export const DOWN_GAP_MS = 2.5 * 3600_000
/** Submitting finish: attempts per account per hour */
const FINISH_PER_HOUR = 20

/** In the last 24 hours, one "confirmed unreachable" in every 2.5 hours */
export function downAllAlong(downs: number[], now: number): boolean {
  const pts = [now - DOWN_SPAN_MS, ...downs.filter((d) => d >= now - DOWN_SPAN_MS && d <= now).sort((x, y) => x - y), now]
  for (let i = 1; i < pts.length; i++) if (pts[i] - pts[i - 1] > DOWN_GAP_MS) return false
  return true
}
const CODE_TTL_MS = 10 * 60_000
const CODE_TRIES = 5
const HOUR = 3600_000
/** Sends per hour per account, per email and per network address */
export const RECOVER_PER_ACCOUNT_HOUR = 5
export const RECOVER_PER_MAIL_HOUR = 3
export const RECOVER_PER_IP_HOUR = 20
/** The person's device says "I'm still here": the time in the signature must be within 10 minutes either way */
const OBJECT_SKEW_MS = 10 * 60_000

export const objectSigText = (person: string, at: string): string => `couchship:id-recover-object|${person}|${at}`

export type Probe = 'up' | 'down' | 'unknown'
/**
 * Whether the original server is still there (GET /.well-known/couchship). up: any HTTP response arrived (rate limit, error or redirect also count, something there is answering);
 * down: confirmed unreachable (no such domain, cannot connect, timeout); unknown: uncertain here (no slot free, resolves to an internal network, bad address), must not be treated as unreachable.
 */
export async function probeServer(origin: string): Promise<Probe> {
  try {
    await peerFetch(origin, { method: 'GET', path: '/.well-known/couchship', headers: { accept: 'application/json' }, probe: true })
    return 'up'
  } catch (e) {
    const why = e instanceof PeerFetchError ? e.why : 'network'
    if (why === 'redirect' || why === 'too_big') return 'up'
    if (why === 'busy' || why === 'private_address' || why === 'bad_origin') return 'unknown'
    return 'down'
  }
}

/** With a device signature header: authenticate as that device; without it, look at the email token in the body (same as the reset cancel in people/keys.ts) */
const hasDeviceHeaders = (req: FastifyRequest): boolean =>
  req.headers['x-device-id'] !== undefined || req.headers['x-signature'] !== undefined

const sameList = (a: IdentityRecord[], b: IdentityRecord[]): boolean => JSON.stringify(a) === JSON.stringify(b)

interface Base {
  records: IdentityRecord[]
  home: HomeRecord
  /** The stand-in the official server has for them */
  standin: string | null
  /** The minimum version the next home needs */
  version: number
  /** Hash combining the registry's string, the stand-in's string and home: recorded when the wait starts and checked at the due time; if it changed (the person touched it) it is cancelled */
  hash: string
}

/** The string the registry holds, and the one this official server's stand-in holds (take the longer one; one must be a prefix of the other). FOR UPDATE only passes lock inside a transaction */
async function baseOf(db: pg.PoolClient | Ctx['db'], person: string, lock = false): Promise<Base | null> {
  const fu = lock ? ' FOR UPDATE' : ''
  const d = await one<{ records: string | null; home: string | null }>(
    db,
    `SELECT records, home FROM directory_people WHERE person_id = $1 AND account_id IS NULL${fu}`,
    [person],
  )
  if (!d?.records || !d.home) return null
  let records = JSON.parse(d.records) as IdentityRecord[]
  const home = JSON.parse(d.home) as HomeRecord
  let version = home.version
  const s = await one<{ account_id: string; records: string; home: string }>(
    db,
    `SELECT account_id, records, home FROM people WHERE person_id = $1${fu}`,
    [person],
  )
  if (s) {
    const theirs = JSON.parse(s.records) as IdentityRecord[]
    const [short, long] = theirs.length > records.length ? [records, theirs] : [theirs, records]
    if (!sameList(long.slice(0, short.length), short)) return null
    records = long
    version = Math.max(version, (JSON.parse(s.home) as HomeRecord).version)
  }
  const hash = sha256hex(`id-recover-base:${d.records}|${d.home}|${s?.records ?? ''}|${s?.home ?? ''}`)
  return { records, home, standin: s?.account_id ?? null, version, hash }
}

/**
 * Whether this account is brand new and empty: no contacts, requests, blocks, ID or sent mail, and the identity record (if any) has only the first version.
 * When a new phone signs in to the official server the App first signs a fresh identity record itself, which recovery replaces; ones with existing exchanges are not replaced (otherwise the id those people recognize would be lost).
 */
async function blank(db: pg.PoolClient | Ctx['db'], me: string): Promise<boolean> {
  const id = await identityOf(db, me)
  if (id && id.records.length > 1) return false
  const r = await one<{ x: number }>(
    db,
    `SELECT 1 AS x WHERE EXISTS (SELECT 1 FROM contacts WHERE owner_account = $1 OR peer_account = $1)
        OR EXISTS (SELECT 1 FROM contact_requests WHERE from_account = $1 OR to_account = $1)
        OR EXISTS (SELECT 1 FROM blocks WHERE owner_account = $1 OR blocked_account = $1)
        OR EXISTS (SELECT 1 FROM public_names WHERE account_id = $1)
        OR EXISTS (SELECT 1 FROM directory_people WHERE account_id = $1)
        OR EXISTS (SELECT 1 FROM mailbox_sent WHERE from_account = $1 OR to_account = $1)
        OR EXISTS (SELECT 1 FROM peer_outbox WHERE from_account = $1)`,
    [me],
  )
  return !r
}

async function audit(db: pg.PoolClient | Ctx['db'], accountId: string, event: string, at: number): Promise<void> {
  await db.query('INSERT INTO audit_events (account_id, event, at_ms) VALUES ($1, $2, $3)', [accountId, event, at])
}

async function cancelRow(ctx: Ctx, id: string, why: string): Promise<void> {
  const r = await q<{ account_id: string }>(
    ctx.db,
    "UPDATE id_recoveries SET state = 'cancelled', why = $2, updated_ms = $3, cancel_hash = NULL WHERE id = $1 AND state = 'waiting' RETURNING account_id",
    [id, why, ctx.now()],
  )
  if (r[0]) await audit(ctx.db, r[0].account_id, `ids.recover_cancelled:${why}`, ctx.now())
}

/** The person still holds a key or device: any waiting recovery is cancelled. c: inside the caller's transaction */
export async function cancelForPerson(ctx: Ctx, person: string, c?: pg.PoolClient, why = 'owner_key'): Promise<number> {
  const db = c ?? ctx.db
  const rows = await db.query<{ account_id: string }>(
    "UPDATE id_recoveries SET state = 'cancelled', why = $3, updated_ms = $2, cancel_hash = NULL WHERE person_id = $1 AND state = 'waiting' RETURNING account_id",
    [person, ctx.now(), why],
  )
  for (const r of rows.rows) await audit(db, r.account_id, `ids.recover_cancelled:${why}`, ctx.now())
  return rows.rows.length
}

interface Waiting {
  id: string
  person_id: string
  server: string
  created_ms: string
  downs: string
}
const downsOf = (w: Pick<Waiting, 'downs'>): number[] => {
  try {
    const v = JSON.parse(w.downs) as unknown
    return Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : []
  } catch {
    return []
  }
}

/** While waiting, the original server sent the official server a correctly signed request: it is still alive */
async function seenSince(ctx: Ctx, w: Pick<Waiting, 'server' | 'created_ms'>): Promise<boolean> {
  return !!(await one(ctx.db, 'SELECT 1 AS x FROM peer_servers WHERE origin = $1 AND seen_ms >= $2', [w.server, Number(w.created_ms)]))
}

/** The scheduled job probes the original server once (only it and the code submission probe): if it sent a request or answered, cancel; if confirmed unreachable, record the time; if uncertain, only record that it was probed */
async function check(ctx: Ctx, w: Waiting): Promise<'alive' | 'down' | 'unknown'> {
  const now = ctx.now()
  const p = (await seenSince(ctx, w)) ? 'up' : await probeServer(w.server)
  if (p === 'up') {
    await cancelRow(ctx, w.id, 'server_alive')
    return 'alive'
  }
  if (p === 'unknown') {
    await q(ctx.db, 'UPDATE id_recoveries SET last_probe_ms = $2 WHERE id = $1', [w.id, now])
    return 'unknown'
  }
  const downs = [...downsOf(w), now].slice(-48)
  await q(ctx.db, "UPDATE id_recoveries SET downs = $3, probes = probes + 1, last_probe_ms = $2 WHERE id = $1 AND state = 'waiting'", [
    w.id,
    now,
    JSON.stringify(downs),
  ])
  return 'down'
}

const cancelLink = (ctx: Ctx, token: string): string => {
  const base = ctx.config.accountPublicUrl ?? 'https://couchship.com'
  return `${base.replace(/\/$/, '')}/w/key-reset-cancel#token=${token}&for=id`
}

export function registerRecoverRoutes(app: FastifyInstance, ctx: Ctx): void {
  const dir = () => ctx.config.directory

  app.post('/v1/ids/recover/start', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    if (!dir()) throw notFound('Endpoint not found')
    await ipLimit(ctx, req, 'ids-rec-ip:', RECOVER_PER_IP_HOUR, HOUR)
    const me = actor.account_id
    const now = ctx.now()
    const hit = await rateHit(ctx.db, rateKey(ctx, 'ids-rec:', me), RECOVER_PER_ACCOUNT_HOUR, HOUR, now)
    if (!hit.allowed) throw new ApiError(429, 'rate_limited', 'Too fast, try again shortly', hit.resetSec)
    const body = req.body as { name: string; email: string }
    const email = body.email.trim().toLowerCase()
    if (!/^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/.test(email)) throw bad('Invalid email format')
    const hash = mailHash(ctx, email)
    const per = await rateHit(ctx.db, `ids-rec-mail:${hash}`, RECOVER_PER_MAIL_HOUR, HOUR, now)
    if (!per.allowed) throw new ApiError(429, 'rate_limited', 'Too many requests for this email', per.resetSec)
    // This account already has activity: it is not a freshly signed-in new phone account (this concerns only their own account, so it is fine to say so)
    if (!(await blank(ctx.db, me)))
      throw new ApiError(409, 'conflict', 'This account is already in use', undefined, { result: 'not_blank' })
    // Name → person; only people on other servers whose identity record the registry holds count; the code is sent only if both email hashes match. If they do not match, a row is still created and 202 still returned
    const o = await ownerOfName(ctx, body.name)
    const d =
      o && !o.account_id
        ? await one<{ email_hash: string; email_exact_hash: string | null }>(
            ctx.db,
            'SELECT email_hash, email_exact_hash FROM directory_people WHERE person_id = $1 AND account_id IS NULL AND records IS NOT NULL',
            [o.person_id],
          )
        : null
    const match =
      !!d &&
      safeEqual(d.email_hash, hash) &&
      (!d.email_exact_hash || safeEqual(d.email_exact_hash, mailExactHash(ctx, email)))
    const person = match && o ? o.person_id : null
    const id = randomId('idr')
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    // The non-matching row: its code hash is random, so nobody can submit the right one
    const codeHash = person ? sha256hex(`${id}:${code}`) : sha256hex(`${id}:${randomToken(16)}`)
    await q(
      ctx.db,
      `INSERT INTO id_recoveries (id, account_id, person_id, name, email_hash, email_enc, code_hash, code_expires_ms, state, created_ms, updated_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'code', $9, $9)`,
      [
        id,
        me,
        person,
        o?.name ?? null,
        hash,
        person ? vaultEncrypt(ctx.config.dataKey, email) : null,
        codeHash,
        now + CODE_TTL_MS,
        now,
      ],
    )
    // Match or no match, the same record is written and the same work done (no timing difference); mail sending is not awaited
    await audit(ctx.db, me, 'ids.recover_asked', now)
    if (person && o) {
      const lang = mailLangOf(req.headers['accept-language'])
      void (async () => {
        if (await isSuppressed(ctx, email)) return
        await ctx.mailer.send({
          to: email,
          ...renderIdRecoverCodeMail({ code, name: o.name, ttlMinutes: CODE_TTL_MS / 60_000, lang }),
          kind: 'id_recover_code',
          lang,
          at: now,
          code,
        })
      })().catch(() => ctx.warn?.('Recovery code mail was not sent'))
    }
    return reply.code(202).send({ challenge_id: id, expires_at: new Date(now + CODE_TTL_MS).toISOString() })
  })

  app.post('/v1/ids/recover/verify', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    if (!dir()) throw notFound('Endpoint not found')
    await ipLimit(ctx, req, 'ids-verify:', 30, HOUR)
    const me = actor.account_id
    const { challenge_id, code } = req.body as { challenge_id: string; code: string }
    const now = ctx.now()
    // First record an attempt atomically (past 5 wrong attempts or expired cannot be recorded), compare only if it was recorded
    const row = await one<{
      code_hash: string
      person_id: string | null
      name: string | null
      email_enc: string | null
    }>(
      ctx.db,
      `UPDATE id_recoveries SET attempts = attempts + 1, updated_ms = $4
       WHERE id = $1 AND account_id = $2 AND state = 'code' AND code_hash IS NOT NULL AND attempts < $3 AND code_expires_ms > $4
       RETURNING code_hash, person_id, name, email_enc`,
      [challenge_id, me, CODE_TRIES, now],
    )
    if (!row) {
      const there = await one(
        ctx.db,
        "SELECT 1 AS x FROM id_recoveries WHERE id = $1 AND account_id = $2 AND state = 'code'",
        [challenge_id, me],
      )
      if (!there) throw new ApiError(400, 'invalid_code', 'Invalid code')
      throw expired('Code expired, request a new one')
    }
    if (!row.person_id || !safeEqual(row.code_hash, sha256hex(`${challenge_id}:${code}`)))
      throw new ApiError(400, 'invalid_code', 'Invalid code')
    const person = row.person_id
    // Consume the code (submitting the same code concurrently succeeds only once)
    const took = await q(
      ctx.db,
      'UPDATE id_recoveries SET code_hash = NULL, updated_ms = $2 WHERE id = $1 AND code_hash = $3 RETURNING 1 AS x',
      [challenge_id, now, row.code_hash],
    )
    if (took.length !== 1) throw new ApiError(400, 'invalid_code', 'Invalid code')
    const email = row.email_enc ? vaultDecrypt(ctx.config.dataKey, row.email_enc) : null
    const end = async (why: string) => {
      await q(
        ctx.db,
        "UPDATE id_recoveries SET state = 'cancelled', why = $2, email_enc = NULL, updated_ms = $3 WHERE id = $1",
        [challenge_id, why, now],
      )
    }
    if (!(await blank(ctx.db, me))) {
      await end('not_blank')
      throw new ApiError(409, 'conflict', 'This account is already in use', undefined, { result: 'not_blank' })
    }
    const base = await baseOf(ctx.db, person)
    if (!base) {
      await end('gone')
      throw new ApiError(409, 'conflict', 'This ID cannot be recovered', undefined, { result: 'gone' })
    }
    // The original server is still there: this path is refused (they should use the email recovery on that server; otherwise whoever got the email could bypass that server's 24 hours and device cancel). Uncertain also cannot start
    const p = await probeServer(base.home.server)
    if (p !== 'down') {
      await end(p === 'up' ? 'server_alive' : 'server_unknown')
      throw new ApiError(
        409,
        'conflict',
        p === 'up' ? 'The original server is still reachable' : 'Cannot confirm whether the original server is reachable',
        undefined,
        {
          result: p === 'up' ? 'server_alive' : 'server_unknown',
          server: base.home.server,
        },
      )
    }
    const token = randomToken(32)
    const due = now + RECOVER_WAIT_MS
    try {
      await q(
        ctx.db,
        `UPDATE id_recoveries SET state = 'waiting', email_enc = NULL, base_hash = $2, due_ms = $3, cancel_hash = $4, updated_ms = $5,
           server = $6, probes = 1, last_probe_ms = $5, downs = $7
         WHERE id = $1 AND state = 'code'`,
        [
          challenge_id,
          base.hash,
          due,
          keyedHash(ctx.config.dataKey, `id-recover-cancel:${token}`),
          now,
          base.home.server,
          JSON.stringify([now]),
        ],
      )
    } catch (e) {
      if ((e as { code?: string }).code !== '23505') throw e
      await end('already')
      throw new ApiError(409, 'conflict', 'Recovery already in progress', undefined, { result: 'already' })
    }
    await audit(ctx.db, me, 'ids.recover_started', now)
    ctx.warn?.('Someone started recovering an ID at the registry by email')
    if (email) {
      try {
        if (!(await isSuppressed(ctx, email))) {
          const lang = mailLangOf(req.headers['accept-language'])
          const m = renderIdRecoverNoticeMail({
            name: row.name ?? '',
            until: due,
            cancelUrl: cancelLink(ctx, token),
            lang,
          })
          await ctx.mailer.send({ to: email, ...m, kind: 'id_recover', lang, at: now })
        }
      } catch {
        ctx.warn?.('Recovery reminder mail was not sent')
      }
    }
    return reply.code(200).send({ due_at: new Date(due).toISOString(), name: row.name })
  })

  app.get('/v1/ids/recover', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    if (!dir()) throw notFound('Endpoint not found')
    const me = actor.account_id
    const r = await one<{ person_id: string; name: string | null; due_ms: string; downs: string }>(
      ctx.db,
      "SELECT person_id, name, due_ms, downs FROM id_recoveries WHERE account_id = $1 AND state = 'waiting'",
      [me],
    )
    if (!r) {
      const last = await one<{ state: string; why: string | null; name: string | null }>(
        ctx.db,
        "SELECT state, why, name FROM id_recoveries WHERE account_id = $1 AND state IN ('done', 'cancelled') ORDER BY updated_ms DESC LIMIT 1",
        [me],
      )
      return reply
        .code(200)
        .send(last ? { state: last.state, why: last.why ?? undefined, name: last.name } : { state: 'none' })
    }
    const due = Number(r.due_ms)
    const out: Record<string, unknown> = { state: 'waiting', name: r.name, due_at: new Date(due).toISOString() }
    // Due, and confirmed unreachable throughout the last 24 hours
    if (due <= ctx.now() && downAllAlong(downsOf(r), ctx.now())) {
      const base = await baseOf(ctx.db, r.person_id)
      if (base) {
        out.state = 'ready'
        // The phone signs these for "I am on the official server": identity_seq is the sequence number of the reset the registry should accept
        out.next = {
          person_id: r.person_id,
          identity_seq: base.records.length,
          version: base.version + 1,
          server: selfOrigin(ctx) ?? '',
        }
      }
    }
    return reply.code(200).send(out)
  })

  app.post('/v1/ids/recover/finish', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    if (!dir()) throw notFound('Endpoint not found')
    const me = actor.account_id
    const now = ctx.now()
    const home = (req.body as { home: HomeRecord }).home
    const fin = await rateHit(ctx.db, rateKey(ctx, 'ids-rec-fin:', me), FINISH_PER_HOUR, HOUR, now)
    if (!fin.allowed) throw new ApiError(429, 'rate_limited', 'Too fast, try again shortly', fin.resetSec)
    const r = await one<Waiting & { base_hash: string; due_ms: string }>(
      ctx.db,
      "SELECT id, person_id, server, created_ms, downs, base_hash, due_ms FROM id_recoveries WHERE account_id = $1 AND state = 'waiting'",
      [me],
    )
    if (!r) throw notFound('Not recovering')
    const due = Number(r.due_ms)
    if (due > now)
      throw new ApiError(409, 'conflict', 'Not due yet', undefined, {
        result: 'not_yet',
        due_at: new Date(due).toISOString(),
      })
    if (now > due + RECOVER_READY_MS) {
      await cancelRow(ctx, r.id, 'expired')
      throw new ApiError(409, 'conflict', 'Too long since due without submitting, cancelled', undefined, { result: 'expired' })
    }
    const key = await one<{ sign_pub: string | null }>(
      ctx.db,
      'SELECT sign_pub FROM people_account_keys WHERE account_id = $1',
      [me],
    )
    if (!key?.sign_pub) throw conflict('This account has no contact key yet')
    const mine = selfOrigin(ctx)
    if (!mine) throw conflict('This server has no public address configured')
    const pre = await baseOf(ctx.db, r.person_id)
    if (!pre || pre.hash !== r.base_hash) {
      await cancelRow(ctx, r.id, 'changed')
      throw new ApiError(409, 'conflict', 'This ID changed in the meantime, recovery cancelled', undefined, { result: 'changed' })
    }
    // finish does not probe (only the scheduled job's probes count): if it sent a request, cancel; if not confirmed unreachable throughout the last 24 hours, do not release yet
    if (await seenSince(ctx, r)) {
      await cancelRow(ctx, r.id, 'server_alive')
      throw new ApiError(409, 'conflict', 'The original server is reachable again', undefined, { result: 'server_alive', server: r.server })
    }
    if (!downAllAlong(downsOf(r), now)) throw new ApiError(409, 'conflict', 'Still confirming the original server', undefined, { result: 'checking' })
    const sk = serverKey(ctx)
    const out = await inTx(ctx, async (c) => {
      const still = await one(c, "SELECT 1 AS x FROM id_recoveries WHERE id = $1 AND state = 'waiting' FOR UPDATE", [
        r.id,
      ])
      if (!still) return { err: 'gone' as const }
      const base = await baseOf(c, r.person_id, true)
      if (!base || base.hash !== r.base_hash) return { err: 'changed' as const }
      if (await localByPerson(c, r.person_id)) return { err: 'changed' as const }
      if (!(await blank(c, me))) return { err: 'not_blank' as const }
      const last = base.records[base.records.length - 1]
      const rec = {
        type: 'identity.reset' as const,
        schema: 1 as const,
        person_id: r.person_id,
        seq: base.records.length,
        prev: recordHash(last),
        by: 'server' as const,
        account_sign_pub: key.sign_pub as string,
        server: mine,
        server_sign_pub: sk.pub,
        created_at: new Date(now).toISOString(),
      }
      const records = [
        ...base.records,
        { ...rec, sig: sign(null, Buffer.from(signedText(rec)), sk.priv).toString('base64') },
      ] as IdentityRecord[]
      const id = verifyIdentity(records)
      if (!id) return { err: 'changed' as const }
      if (
        !homeByCurrentKey(home, id) ||
        home.account_id !== me ||
        home.server !== mine ||
        home.version < base.version + 1
      )
        return { err: 'bad_home' as const }
      // Replace the one the App signed itself when the new phone signed in (no exchanges at all)
      await c.query('DELETE FROM people_identities WHERE account_id = $1', [me])
      if (base.standin) {
        await c.query('DELETE FROM people WHERE person_id = $1', [r.person_id])
        await absorb(c, base.standin, me)
      }
      await c.query(
        'INSERT INTO people_identities (account_id, person_id, records, home, created_ms, updated_ms) VALUES ($1, $2, $3, $4, $5, $5)',
        [me, r.person_id, JSON.stringify(records), JSON.stringify(home), now],
      )
      await c.query('UPDATE public_names SET account_id = $2, person_id = NULL WHERE person_id = $1', [r.person_id, me])
      await c.query('UPDATE directory_people SET account_id = $2, records = NULL, home = NULL WHERE person_id = $1', [
        r.person_id,
        me,
      ])
      await c.query("UPDATE id_recoveries SET state = 'done', cancel_hash = NULL, updated_ms = $2 WHERE id = $1", [
        r.id,
        now,
      ])
      await audit(c, me, 'ids.recovered', now)
      return { err: null }
    })
    if (out.err === 'bad_home')
      throw bad('home does not match (must be signed by the key registered for this account, with seq and version as given by GET /v1/ids/recover)')
    if (out.err) {
      await cancelRow(ctx, r.id, out.err)
      throw new ApiError(409, 'conflict', 'Cannot recover', undefined, { result: out.err })
    }
    ctx.warn?.('Someone recovered an ID at the registry by email')
    return reply.code(200).send({ identity: await identityOf(ctx.db, me) })
  })

  // Cancel: the device doing the recovery cancels itself; or the one-time token from the mail (no sign-in)
  app.post('/v1/ids/recover/cancel', async (req, reply) => {
    if (hasDeviceHeaders(req)) {
      const actor = await peopleActor(ctx, req)
      checkInput(req)
      const rows = await q(
        ctx.db,
        "UPDATE id_recoveries SET state = 'cancelled', why = 'self', cancel_hash = NULL, updated_ms = $2 WHERE account_id = $1 AND state = 'waiting' RETURNING 1 AS x",
        [actor.account_id, ctx.now()],
      )
      if (rows.length === 0) throw notFound('Not recovering')
      return reply.code(204).send()
    }
    checkInput(req)
    await ipLimit(ctx, req, 'ids-rec-cancel:', 30, HOUR)
    const { token } = (req.body ?? {}) as { token?: string }
    if (!token) throw unauth()
    const rows = await q<{ account_id: string }>(
      ctx.db,
      "UPDATE id_recoveries SET state = 'cancelled', why = 'mail_link', cancel_hash = NULL, updated_ms = $2 WHERE cancel_hash = $1 AND state = 'waiting' RETURNING account_id",
      [keyedHash(ctx.config.dataKey, `id-recover-cancel:${token}`), ctx.now()],
    )
    if (rows.length === 0) throw unauth()
    await audit(ctx.db, rows[0].account_id, 'ids.recover_cancelled:mail_link', ctx.now())
    return reply.code(204).send()
  })

  // The person's own device says "I'm still here" (security review of block 4): device key signs couchship:id-recover-object|{person}|{time},
  // with the device list signed by the account key (the account key must be the one the registry/stand-in string currently recognizes, and the device must be in the list). No face scan needed.
  // A correct signature cancels any waiting recovery; 204 whether or not one was waiting (so nobody can tell if someone is recovering their ID). No sign-in: the signature is the credential
  app.post('/v1/ids/recover/object', async (req, reply) => {
    checkInput(req)
    // The registry-less server's directory_people is empty, so everything below is 401 (like other endpoints whose "credential is in the body", credentials are checked first)
    await ipLimit(ctx, req, 'ids-rec-obj:', 60, HOUR)
    const b = req.body as { person_id: string; at: string; list: unknown; device_sign_pub: string; sig: string }
    const now = ctx.now()
    const at = Date.parse(b.at)
    if (!Number.isFinite(at) || Math.abs(at - now) > OBJECT_SKEW_MS) throw unauth('Clock mismatch')
    const base = await baseOf(ctx.db, b.person_id)
    const id = base ? verifyIdentity(base.records) : null
    if (!base || !id) throw unauth('No match')
    const key = id.keys[id.keys.length - 1]
    const list = b.list as { devices?: { sign_pub: string }[] }
    if (!checkList(b.list, key, b.person_id) || !list.devices?.some((d) => d.sign_pub === b.device_sign_pub))
      throw unauth('No match')
    if (!verifyEd25519(b.device_sign_pub, objectSigText(b.person_id, b.at), b.sig)) throw unauth('No match')
    // Older device lists than ones seen are refused (deleted devices or phones missing from an old list must not block the real owner forever); the highest version seen is recorded
    const version = (b.list as { version: number }).version
    const floor = await one<{ v: number | null }>(
      ctx.db,
      `SELECT GREATEST(d.list_version, (SELECT (p.device_list::json->>'version')::int FROM people p WHERE p.person_id = d.person_id)) AS v
       FROM directory_people d WHERE d.person_id = $1`,
      [b.person_id],
    )
    if (floor?.v != null && version < floor.v) throw unauth('List is outdated')
    await q(ctx.db, 'UPDATE directory_people SET list_version = GREATEST(COALESCE(list_version, 0), $2) WHERE person_id = $1', [b.person_id, version])
    await cancelForPerson(ctx, b.person_id, undefined, 'owner_device')
    return reply.code(204).send()
  })
}

/** While waiting, probe the original server now and then (called by the scheduled job; at most 20 per round) */
export async function probeRecoveries(ctx: Ctx): Promise<number> {
  const now = ctx.now()
  const rows = await q<Waiting>(
    ctx.db,
    `SELECT id, person_id, server, created_ms, downs FROM id_recoveries
     WHERE state = 'waiting' AND server IS NOT NULL AND (last_probe_ms IS NULL OR last_probe_ms <= $1) ORDER BY last_probe_ms NULLS FIRST LIMIT 20`,
    [now - PROBE_EVERY_MS],
  )
  for (const w of rows) await check(ctx, w)
  return rows.length
}

/** Scheduled cleanup: codes sent but never verified are deleted once expired (with the email ciphertext they carry); recovered or cancelled ones are kept 30 days (for investigating problems) and then deleted; also probes a round */
export async function sweepRecoveries(ctx: Ctx): Promise<number> {
  const now = ctx.now()
  await probeRecoveries(ctx).catch(() => {
    jobFailed('probeRecoveries')
    ctx.warn?.('Recovery probe failed this round')
  })
  const r = await q(
    ctx.db,
    `DELETE FROM id_recoveries WHERE (state = 'code' AND code_expires_ms < $3) OR (state IN ('done', 'cancelled') AND updated_ms < $2)
       OR (state = 'waiting' AND due_ms < $1) RETURNING 1 AS x`,
    [now - RECOVER_READY_MS - 24 * HOUR, now - 30 * 24 * HOUR, now],
  )
  return r.length
}
