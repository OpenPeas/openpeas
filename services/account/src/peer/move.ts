// Moving (unified ID, architecture-identity 8): three parts.
//   Moving in (new server): the new account hands over his full chain of identity records and a new "I am on this server" (home, with a higher version); the account key must be the registered one.
//     If this server already had a stand-in for him (someone here added him): the stand-in's contacts, requests, blocks and mailbox records are moved wholesale to the new account and the stand-in deleted, so people here need not add him again;
//     the short ID he claimed in the official registry (recorded while he lived on another server) is re-attached to the new account, the short ID itself unchanged.
//   Handing over contacts (new server): the phone hands over its contacts and blocks. People on this server: counted only if they have also added me; people on other servers: first recorded one-way,
//     then their server is sent "I moved here" (peer kind moved); their server confirms he still has me added and replies still, and only then is the other side filled in (we do not take my word alone).
//   Moving away (old server, if still alive): the phone hands over a newer home (the new server); this server turns his account into a stand-in: people here still have him added and messages they send go to the new server via the outbox;
//     his devices and logins on this server are invalidated.
import type pg from 'pg'
import type { Ctx } from '../context.ts'
import { one, q, rateHit } from '../db.ts'
import { revokeDevice } from '../pairings/service.ts'
import { rateKey } from '../people/common.ts'
import { type HomeRecord, homeByCurrentKey, type IdentityRecord, verifyIdentity } from '../people/identity-format.ts'
import { personsOf } from '../people/ids.ts'
import { inTx } from '../people/tx.ts'
import { peerHost } from './fetch.ts'
import { remoteByPerson } from './lookup.ts'
import { enqueue, flushOutbox } from './outbox.ts'
import { localByPerson, myCard, NotThem, standIn } from './people.ts'
import { selfOrigin } from './servers.ts'

/** Move a stand-in's things onto the real account (the same person) and delete the stand-in. Call inside a transaction */
export async function absorb(c: pg.PoolClient, standin: string, me: string): Promise<void> {
  const moves: [string, string][] = [
    ['contacts', 'owner_account'],
    ['contacts', 'peer_account'],
    ['contact_requests', 'from_account'],
    ['contact_requests', 'to_account'],
    ['blocks', 'owner_account'],
    ['blocks', 'blocked_account'],
    ['mailbox_items', 'from_account'],
    ['mailbox_sent', 'from_account'],
    ['mailbox_sent', 'to_account'],
    ['blob_grants', 'account_id'],
  ]
  for (const [t, col] of moves) await c.query(`UPDATE ${t} SET ${col} = $2 WHERE ${col} = $1`, [standin, me])
  await c.query('DELETE FROM people_identities WHERE account_id = $1', [standin])
  await c.query('DELETE FROM accounts WHERE id = $1', [standin])
}

/**
 * Moving in: new account me hands over the full identity chain and the new home. Returns the person id.
 * Rejected: chains containing an email reset, an account key that does not match the registered one, or a person who already has a real account on this server.
 */
export async function moveIn(
  ctx: Ctx,
  me: string,
  accountKey: string,
  records: IdentityRecord[],
  home: HomeRecord,
): Promise<string> {
  const id = verifyIdentity(records)
  if (!id) throw new NotThem('identity records do not match')
  if (id.resets.length > 0) throw new NotThem('identity records contain an email reset')
  if (id.keys[id.keys.length - 1] !== accountKey) throw new NotThem('current account key in the identity records differs from the registered one')
  if (!homeByCurrentKey(home, id) || home.account_id !== me) throw new NotThem('home does not match (it must be signed by the current key)')
  const mine = selfOrigin(ctx)
  if (mine && home.server !== mine) throw new NotThem(`home.server must be ${mine}`)
  const now = ctx.now()
  await inTx(ctx, async (c) => {
    if (await localByPerson(c, id.person_id)) throw new NotThem('this server already has an account for him')
    const s = await one<{ account_id: string; home: string; records: string }>(
      c,
      'SELECT account_id, home, records FROM people WHERE person_id = $1 FOR UPDATE',
      [id.person_id],
    )
    // The chain recorded on this server (stand-in, registry): the new one must continue it, forks are not accepted (security review: a revoked recovery code or old key could extend a fork to claim the identity)
    const d = await one<{ records: string | null; home: string | null }>(
      c,
      'SELECT records, home FROM directory_people WHERE person_id = $1 FOR UPDATE',
      [id.person_id],
    )
    for (const known of [s?.records, d?.records]) {
      if (!known) continue
      const k = JSON.parse(known) as IdentityRecord[]
      if (records.length < k.length || JSON.stringify(records.slice(0, k.length)) !== JSON.stringify(k))
        throw new NotThem('identity records do not continue the recorded ones')
    }
    for (const h of [s?.home, d?.home])
      if (h && home.version <= (JSON.parse(h) as HomeRecord).version) throw new NotThem('home version must be higher than his previous one')
    if (s) {
      await c.query('DELETE FROM people WHERE person_id = $1', [id.person_id])
      await absorb(c, s.account_id, me)
    }
    await c.query(
      `INSERT INTO people_identities (account_id, person_id, records, home, created_ms, updated_ms) VALUES ($1, $2, $3, $4, $5, $5)`,
      [me, id.person_id, JSON.stringify(records), JSON.stringify(home), now],
    )
    // The short ID he claimed in the official registry: re-attach to the new account
    await c.query('UPDATE public_names SET account_id = $2, person_id = NULL WHERE person_id = $1', [id.person_id, me])
    await c.query('UPDATE directory_people SET account_id = $2, records = NULL, home = NULL WHERE person_id = $1', [
      id.person_id,
      me,
    ])
    await c.query('INSERT INTO audit_events (account_id, event, at_ms) VALUES ($1, $2, $3)', [
      me,
      'identity.moved_in',
      now,
    ])
  })
  ctx.warn?.('someone moved in from another server')
  return id.person_id
}

export interface MovedContact {
  person_id: string
  identity?: { records: unknown; home: unknown }
  /** When no identity records are supplied: which server he is on (remembered locally on the phone); the new server fetches GET /v1/ids/person/{id} from it (unified ID; a blocked person usually has no identity records) */
  server?: string
  blocked?: boolean
  /** My "do not notify" level for him (the copy remembered locally on the phone); carried over unchanged */
  notify?: 'all' | 'decisions' | 'muted'
}
const NOTIFY = new Set(['all', 'decisions', 'muted'])

/** Handing over contacts: how many were recorded now, how many await the other side's confirmation, and how many were not accepted */
export async function takeContacts(
  ctx: Ctx,
  me: string,
  items: MovedContact[],
): Promise<{ linked: number; waiting: number; skipped: number }> {
  const now = ctx.now()
  const card = await myCard(ctx.db, me)
  if (!card) throw new NotThem('no identity records yet')
  // How many times an account may hand over per hour (security review)
  const hit = await rateHit(ctx.db, rateKey(ctx, 'move-contacts:', me), 5, 3600_000, now)
  if (!hit.allowed) throw new NotThem('too_fast')
  let linked = 0
  let waiting = 0
  let skipped = 0
  for (const it of items) {
    let peer = await localByPerson(ctx.db, it.person_id)
    let remote = false
    if (!peer && it.identity) {
      const home = it.identity.home as HomeRecord | undefined
      if (!home || typeof home.server !== 'string' || !peerHost(home.server)) {
        skipped++
        continue
      }
      try {
        // Cap per account per day on people on other servers newly accepted on his behalf (so this cannot be used as a springboard for sending requests elsewhere)
        peer = (
          await standIn(ctx, {
            origin: home.server,
            records: it.identity.records,
            home,
            mayCreate: async () =>
              (
                await rateHit(ctx.db, rateKey(ctx, 'move-new:', me), 300, 24 * 3600_000, now)
              ).allowed,
          })
        ).account
        remote = true
      } catch {
        skipped++
        continue
      }
    }
    if (!peer && !it.identity && typeof it.server === 'string' && peerHost(it.server)) {
      // Only which server he is on is known: fetch his identity records from it (newly accepted ones also count toward the daily cap)
      const known = await one(ctx.db, 'SELECT 1 AS x FROM people WHERE person_id = $1', [it.person_id])
      if (!known && !(await rateHit(ctx.db, rateKey(ctx, 'move-new:', me), 300, 24 * 3600_000, now)).allowed) {
        skipped++
        continue
      }
      peer = await remoteByPerson(ctx, it.server, it.person_id)
      remote = !!peer
    }
    if (!peer || peer === me) {
      skipped++
      continue
    }
    if (it.blocked) {
      await q(
        ctx.db,
        'INSERT INTO blocks (owner_account, blocked_account, created_ms) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [me, peer, now],
      )
      continue
    }
    // People on this server: record my row only if he has also added me (not without his consent, security review: recording a one-sided row and then blocking would reveal his email)
    if (
      !remote &&
      !(await one(ctx.db, 'SELECT 1 AS x FROM contacts WHERE owner_account = $1 AND peer_account = $2', [peer, me]))
    ) {
      skipped++
      continue
    }
    await q(
      ctx.db,
      'INSERT INTO contacts (owner_account, peer_account, since_ms, notify) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
      [me, peer, now, it.notify && NOTIFY.has(it.notify) ? it.notify : 'all'],
    )
    if (remote) {
      const server = (
        await one<{ home_server: string }>(ctx.db, 'SELECT home_server FROM accounts WHERE id = $1', [peer])
      )?.home_server
      if (server)
        await enqueue(ctx.db, {
          to: server,
          path: '/v1/peer/requests',
          body: { kind: 'moved', from: card, to_person: it.person_id },
          from: me,
          now,
        })
      waiting++
    } else linked++
  }
  void flushOutbox(ctx).catch(() => {})
  return { linked, waiting, skipped }
}

/**
 * A person on another server moved (peer kind moved, standIn already accepted the new home): if this server's target still has him added, reply still so his server fills in the other side;
 * letters queued for his old server are redirected to the new server.
 */
export async function onMoved(
  ctx: Ctx,
  o: { standin: string; person: string; oldServer: string | null; newServer: string; target: string | null },
): Promise<void> {
  if (o.oldServer && o.oldServer !== o.newServer)
    // Only change those addressed to him personally (the recipient field in the body is exactly him); do not use LIKE (_ is a wildcard)
    await q(
      ctx.db,
      'UPDATE peer_outbox SET to_server = $2, next_ms = $3 WHERE to_server = $1 AND strpos(body, $4) > 0',
      [o.oldServer, o.newServer, ctx.now(), `"to_person":"${o.person}"`],
    )
  if (!o.target) return
  const still = await one(ctx.db, 'SELECT 1 AS x FROM contacts WHERE owner_account = $1 AND peer_account = $2', [
    o.target,
    o.standin,
  ])
  if (!still) return
  // Fill in this side too (the contact row on his server was newly created at the move, while the stand-in side here already existed; written again to be safe)
  await q(
    ctx.db,
    "INSERT INTO contacts (owner_account, peer_account, since_ms, notify) VALUES ($1, $2, $3, 'all') ON CONFLICT DO NOTHING",
    [o.standin, o.target, ctx.now()],
  )
  const card = await myCard(ctx.db, o.target)
  if (card)
    await enqueue(ctx.db, {
      to: o.newServer,
      path: '/v1/peer/requests',
      body: { kind: 'still', from: card, to_person: o.person },
      from: o.target,
      now: ctx.now(),
    })
  void flushOutbox(ctx).catch(() => {})
}

/** His server confirms he still has me added (peer kind still): fill in the stand-in side */
export async function onStill(ctx: Ctx, standin: string, target: string | null): Promise<void> {
  if (!target) return
  // Fill in only if my side (target) has also added him
  if (
    !(await one(ctx.db, 'SELECT 1 AS x FROM contacts WHERE owner_account = $1 AND peer_account = $2', [
      target,
      standin,
    ]))
  )
    return
  await q(
    ctx.db,
    "INSERT INTO contacts (owner_account, peer_account, since_ms, notify) VALUES ($1, $2, $3, 'all') ON CONFLICT DO NOTHING",
    [standin, target, ctx.now()],
  )
}

/**
 * Moving away (old server): me hands over a newer home (new server, higher version, signed by the current account key). His account becomes a stand-in; devices and logins are invalidated.
 * Returns his person id.
 */
export async function moveOut(ctx: Ctx, me: string, home: HomeRecord): Promise<string> {
  const now = ctx.now()
  const person = await inTx(ctx, async (c) => {
    const i = await one<{ person_id: string; records: string; home: string }>(
      c,
      'SELECT person_id, records, home FROM people_identities WHERE account_id = $1 FOR UPDATE',
      [me],
    )
    if (!i) throw new NotThem('no identity records yet')
    const id = verifyIdentity(JSON.parse(i.records))
    if (!id || !homeByCurrentKey(home, id)) throw new NotThem('home does not match (it must be signed by the current key)')
    if (home.version <= (JSON.parse(i.home) as HomeRecord).version) throw new NotThem('home version must be higher than the current one')
    const mine = selfOrigin(ctx)
    if (!peerHost(home.server) || home.server === mine) throw new NotThem('the new server address is invalid')
    await c.query('UPDATE accounts SET home_server = $2 WHERE id = $1', [me, home.server])
    await c.query('UPDATE people_identities SET home = $2, updated_ms = $3 WHERE account_id = $1', [
      me,
      JSON.stringify(home),
      now,
    ])
    await c.query(
      'INSERT INTO people (person_id, server, account_id, records, home, updated_ms) VALUES ($1, $2, $3, $4, $5, $6)',
      [i.person_id, home.server, me, i.records, JSON.stringify(home), now],
    )
    // This server is no longer his home: devices and logins are invalidated; his person record stays and becomes a stand-in.
    // Do it fully, as in "remove device" (found when a computer moved along: previously only the status changed, and the relay connection and credentials stayed usable for 24 hours and the pairing remained):
    // disable on the relay, revoke pairings, invalidate pending requests, delete push tokens. After the relay rejects the computer, it asks where he moved to (architecture-identity 8.1)
    // Lock the account row first (phone registration and QR scan lock it first too): no new registration slips in meanwhile, so none is left un-disabled on the relay (security review)
    await c.query('SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', [me])
    const devs = await c.query("SELECT * FROM devices WHERE account_id = $1 AND status <> 'revoked'", [me])
    for (const d of devs.rows) await revokeDevice(ctx, d, c, { liveEnd: false })
    await c.query("UPDATE devices SET status = 'revoked' WHERE account_id = $1", [me])
    // Follow-me credentials he handed in on this server and that are not yet claimed (he had moved here from elsewhere) are invalidated: this server is no longer his home (security review)
    await c.query('DELETE FROM device_follow_tickets WHERE account_id = $1', [me])
    await c.query('DELETE FROM sessions WHERE account_id = $1', [me])
    await c.query('DELETE FROM account_identities WHERE account_id = $1', [me])
    // The short ID he claimed in this server's registry: from now on recorded as a person on another server (the registry finds him at the address he handed over)
    await c.query('UPDATE directory_people SET account_id = NULL, records = $2, home = $3 WHERE account_id = $1', [
      me,
      i.records,
      JSON.stringify(home),
    ])
    await c.query('UPDATE public_names SET person_id = $2, account_id = NULL WHERE account_id = $1', [me, i.person_id])
    await c.query('INSERT INTO audit_events (account_id, event, at_ms) VALUES ($1, $2, $3)', [
      me,
      'identity.moved_away',
      now,
    ])
    return i.person_id
  })
  // Token on the push relay: call once more after commit (the call made by revokeDevice inside the transaction may precede the commit; security review)
  ctx.relayForget.kick()
  return person
}

export const personOf = async (ctx: Ctx, account: string) => (await personsOf(ctx.db, [account])).get(account) ?? null
