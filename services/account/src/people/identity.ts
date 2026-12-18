// Identity record API (docs/architecture-identity.md sections 2, 3, 10):
//   PUT /v1/people/identity   the first device holding the account key submits the first identity record; or submits a new version of "which server I am on"
//   GET /v1/people/identity   my own identity records, and the registered account public key
//   GET /v1/people/ids        for upgrades: me and the people I have dealt with; which person ps_… each local id a_… now corresponds to (the client replaces old ids in its local database with the new ones)
// The server accepts only the first record, after that only appends; the only thing the server itself may append is an account-key reset by email (identity.reset), which contacts must have a person confirm before accepting.
import { createPrivateKey, createPublicKey, hkdfSync, type KeyObject, sign } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { Ctx } from '../context.ts'
import { type Db, one, q, rateHit } from '../db.ts'
import { ApiError, bad, conflict, notFound } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { peopleActor, rateKey } from './common.ts'
import { inTx } from './tx.ts'
import { type MovedContact, moveIn, moveOut, takeContacts } from '../peer/move.ts'
import { NotThem } from '../peer/people.ts'
import { peopleDevicesOf, ring } from './doorbell.ts'
import {
  type HomeRecord,
  type Identity,
  type IdentityRecord,
  recordHash,
  signedText,
  verifyHome,
  verifyIdentity,
} from './identity-format.ts'

export interface StoredIdentity {
  person_id: string
  records: IdentityRecord[]
  home: HomeRecord
}

export async function identityOf(db: Db | pg.PoolClient, accountId: string): Promise<StoredIdentity | null> {
  const r = await one<{ person_id: string; records: string; home: string }>(
    db,
    'SELECT person_id, records, home FROM people_identities WHERE account_id = $1',
    [accountId],
  )
  return r ? { person_id: r.person_id, records: JSON.parse(r.records), home: JSON.parse(r.home) } : null
}

/** This server's external address (the origin of ACCOUNT_PUBLIC_URL); empty if not configured, in which case the client uses the address it connected to */
export const serverOrigin = (ctx: Ctx): string => ctx.config.accountPublicUrl ?? ''

const ED_PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex')
/**
 * Server key (Ed25519): used only to say "this person reset the account key by email", and later also for servers to recognize each other.
 * Derived from the data key, so the operator need not configure another; when the data key changes it changes too (records already signed carry the public key of the time and still verify).
 */
export function serverKey(ctx: Ctx): { priv: KeyObject; pub: string } {
  const seed = Buffer.from(
    hkdfSync('sha256', Buffer.from(ctx.config.dataKey, 'base64'), Buffer.alloc(0), 'couchship:server-sign-v1', 32),
  )
  const priv = createPrivateKey({ key: Buffer.concat([ED_PKCS8, seed]), format: 'der', type: 'pkcs8' })
  const der = createPublicKey(priv).export({ format: 'der', type: 'spki' }) as Buffer
  return { priv, pub: der.subarray(der.length - 32).toString('base64') }
}

/** The account key was reset by email and a new one registered: append an identity.reset record after the identity records. Does nothing if there are no identity records or the key is unchanged. Called inside the registration transaction */
export async function appendReset(ctx: Ctx, c: pg.PoolClient, accountId: string, newKey: string): Promise<void> {
  const cur = await identityOf(c, accountId)
  if (!cur) return
  const id = verifyIdentity(cur.records)
  if (!id || id.keys[id.keys.length - 1] === newKey) return
  const key = serverKey(ctx)
  const now = ctx.now()
  const rec = {
    type: 'identity.reset' as const,
    schema: 1 as const,
    person_id: cur.person_id,
    seq: cur.records.length,
    prev: recordHash(cur.records[cur.records.length - 1]),
    by: 'server' as const,
    account_sign_pub: newKey,
    server: serverOrigin(ctx) || cur.home.server,
    server_sign_pub: key.pub,
    created_at: new Date(now).toISOString(),
  }
  const sig = sign(null, Buffer.from(signedText(rec)), key.priv).toString('base64')
  await c.query('UPDATE people_identities SET records = $2, updated_ms = $3 WHERE account_id = $1', [
    accountId,
    JSON.stringify([...cur.records, { ...rec, sig }]),
    now,
  ])
}

const current = (id: Identity): string => id.keys[id.keys.length - 1]

export function registerIdentityRoutes(app: FastifyInstance, ctx: Ctx): void {
  app.put('/v1/people/identity', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const { record, records, home } = req.body as { record?: IdentityRecord; records?: IdentityRecord[]; home: HomeRecord }
    const me = actor.account_id
    const key = await one<{ sign_pub: string | null }>(
      ctx.db,
      'SELECT sign_pub FROM people_account_keys WHERE account_id = $1',
      [me],
    )
    if (!key?.sign_pub) throw conflict('This account has no contacts key yet')
    const had = await identityOf(ctx.db, me)
    const checkHome = (id: Identity) => {
      if (!verifyHome(home, id)) throw bad('home does not match')
      if (home.account_id !== me) throw bad('account_id in home must be the caller\'s own account')
      const mine = serverOrigin(ctx)
      if (mine && home.server !== mine) throw bad(`server in home must be ${mine}`)
    }
    const now = ctx.now()
    // Moving from another server (unified ID): the whole chain of identity records; this server's earlier stand-in is merged in (peer/move.ts)
    if (records !== undefined) {
      if (record !== undefined) throw bad('Send only one of record and records')
      if (had) throw conflict('This account already has identity records')
      try {
        await moveIn(ctx, me, key.sign_pub, records, home)
      } catch (e) {
        if (e instanceof NotThem) throw new ApiError(409, 'conflict', e.message)
        throw e
      }
      void tellContacts(ctx, me)
      return reply.code(200).send({ identity: await identityOf(ctx.db, me) })
    }
    if (record !== undefined) {
      const id = verifyIdentity([record])
      if (!id) throw bad('record does not match')
      if (current(id) !== key.sign_pub) throw bad('The account key in record differs from the registered one')
      checkHome(id)
      // Two devices submit at once: only the first to arrive is accepted, the other fetches the first one and uses it
      const rows = await q(
        ctx.db,
        `INSERT INTO people_identities (account_id, person_id, records, home, created_ms, updated_ms) VALUES ($1, $2, $3, $4, $5, $5)
         ON CONFLICT DO NOTHING RETURNING 1 AS x`,
        [me, id.person_id, JSON.stringify([record]), JSON.stringify(home), now],
      )
      if (rows.length === 0) {
        const cur = await identityOf(ctx.db, me)
        if (!cur) throw conflict('This identity record is already in use')
        if (cur.person_id !== id.person_id)
          throw new ApiError(409, 'conflict', 'Identity records already exist', undefined, { identity: cur })
      } else void tellContacts(ctx, me)
      return reply.code(200).send({ identity: await identityOf(ctx.db, me) })
    }
    if (!had) throw notFound('No identity records yet')
    const id = verifyIdentity(had.records)
    if (!id) throw conflict('The stored identity records do not match')
    checkHome(id)
    // For chains reset by email: those signed by keys from before the reset are not accepted
    if (home.identity_seq < Math.max(0, ...id.resets)) throw bad('home was signed by an old key')
    const rows = await q<{ home: string }>(ctx.db, 'SELECT home FROM people_identities WHERE account_id = $1', [me])
    const curV = (JSON.parse(rows[0].home) as HomeRecord).version
    if (home.version <= curV)
      throw new ApiError(409, 'conflict', `version must be greater than the current ${curV}`, undefined, { version: curV })
    const done = await q(
      ctx.db,
      'UPDATE people_identities SET home = $2, updated_ms = $3 WHERE account_id = $1 AND home = $4 RETURNING 1 AS x',
      [me, JSON.stringify(home), now, rows[0].home],
    )
    if (done.length === 0) throw conflict('Just changed by another device, fetch again')
    return reply.code(200).send({ identity: await identityOf(ctx.db, me) })
  })

  // Appending to the identity records (unified ID, architecture-identity 2.2, 2.3): store, change the recovery code (signed by the account key), change the account key (signed by the old account key or the recovery code).
  // A key changed through the recovery code takes effect at once (no 24-hour wait, and contacts accept it automatically); an email-reset record can only be appended by the server itself (appendReset), not accepted here.
  app.post('/v1/people/identity/append', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const { records } = req.body as { records: IdentityRecord[] }
    if (records.length === 0) throw bad('records must not be empty')
    const me = actor.account_id
    const now = ctx.now()
    // At most 10 times per hour per account (security review)
    const hit = await rateHit(ctx.db, rateKey(ctx, 'identity-append:', me), 10, 3600_000, now)
    if (!hit.allowed) throw new ApiError(429, 'rate_limited', 'Too fast, wait a moment and try again', hit.resetSec)
    const out = await inTx(ctx, async (c) => {
      const cur = await one<{ records: string }>(c, 'SELECT records FROM people_identities WHERE account_id = $1 FOR UPDATE', [me])
      if (!cur) throw notFound('No identity records yet')
      const before = JSON.parse(cur.records) as IdentityRecord[]
      const old = verifyIdentity(before)
      const all = [...before, ...records]
      const id = verifyIdentity(all)
      // Well-formed but does not continue the stored ones (signature, prev, seq, revoked recovery code): does not match the current state, 409
      if (!old || !id) throw conflict('records do not continue the stored ones')
      if (records.some((r) => r.type !== 'identity.rotate' && r.type !== 'identity.recovery_set')) throw bad('Only key rotation and recovery-code storage may be appended')
      const oldKey = old.keys[old.keys.length - 1]
      const newKey = id.keys[id.keys.length - 1]
      await c.query('UPDATE people_identities SET records = $2, updated_ms = $3 WHERE account_id = $1', [me, JSON.stringify(all), now])
      if (newKey !== oldKey) {
        // The account key changed: this server trusts the new one (the device list must be re-signed with it), and a pending email reset is voided
        await c.query(
          `INSERT INTO people_account_keys (account_id, sign_pub, set_ms) VALUES ($1, $2, $3)
           ON CONFLICT (account_id) DO UPDATE SET sign_pub = $2, set_ms = $3, reset_pending_until_ms = NULL, reset_device_id = NULL, reset_cancel_hash = NULL`,
          [me, newKey, now],
        )
      }
      await c.query('INSERT INTO audit_events (account_id, event, at_ms) VALUES ($1, $2, $3)', [me, newKey !== oldKey ? 'identity.key_rotated' : 'identity.recovery_set', now])
      return { rotated: newKey !== oldKey }
    })
    if (out.rotated) void tellContacts(ctx, me)
    return reply.code(200).send({ identity: await identityOf(ctx.db, me) })
  })

  // Moving: hand over contacts and blocks (new server), and tell the old server I moved away (old server, peer/move.ts)
  app.post('/v1/people/move/contacts', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const { items } = req.body as { items: MovedContact[] }
    try {
      return reply.code(200).send(await takeContacts(ctx, actor.account_id, items))
    } catch (e) {
      if (e instanceof NotThem && e.message === 'too_fast') throw new ApiError(429, 'rate_limited', 'Too fast, wait a moment and try again')
      if (e instanceof NotThem) throw conflict(e.message)
      throw e
    }
  })
  app.post('/v1/people/move/away', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const { home } = req.body as { home: HomeRecord }
    try {
      await moveOut(ctx, actor.account_id, home)
    } catch (e) {
      // Well-formed but does not match the current state (signature, version not greater than the current one): 409
      if (e instanceof NotThem) throw conflict(e.message)
      throw e
    }
    return reply.code(200).send({ moved_to: home.server })
  })

  app.get('/v1/people/identity', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const identity = await identityOf(ctx.db, actor.account_id)
    if (!identity) throw notFound()
    return reply.code(200).send({ identity })
  })

  app.get('/v1/people/ids', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    // Myself, my contacts and those who added me, requests, blocks, and web conversations: all are people whose ids I could already see on my side
    const rows = await q<{ account_id: string; person_id: string }>(
      ctx.db,
      `SELECT i.account_id, i.person_id FROM people_identities i WHERE i.account_id IN (
         SELECT $1::text
         UNION SELECT peer_account FROM contacts WHERE owner_account = $1
         UNION SELECT from_account FROM contact_requests WHERE to_account = $1
         UNION SELECT blocked_account FROM blocks WHERE owner_account = $1
         UNION SELECT visitor_account FROM web_threads WHERE owner_account = $1)
       ORDER BY i.account_id`,
      [actor.account_id],
    )
    return reply.code(200).send({ items: rows.map((r) => ({ was: r.account_id, person_id: r.person_id })) })
  })
}

/** I now have identity records: ring the doorbell for each person who added me, so their devices replace my old id with the new one */
async function tellContacts(ctx: Ctx, me: string): Promise<void> {
  try {
    const rows = await q<{ owner_account: string }>(
      ctx.db,
      'SELECT owner_account FROM contacts WHERE peer_account = $1',
      [me],
    )
    for (const r of rows) await ring(ctx, r.owner_account, { t: 'contacts' })
    await ring(
      ctx,
      me,
      { t: 'contacts' },
      (await peopleDevicesOf(ctx, me)).map((d) => d.device_id),
    )
  } catch {
    ctx.warn?.('doorbell after identity records were created was not sent')
  }
}
