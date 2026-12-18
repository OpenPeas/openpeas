// The "stand-in" on this server for a person who lives on another server (unified ID, architecture-identity 13 item 14).
//   One accounts row (home_server = the server he really lives on), one people_identities row (so ps_… ↔ a_… translates as usual at the API edge), one people row (which server he is on, device list).
//   The device list he signed is stored in people_device_lists; when sending, envelopes are sealed and checked against it.
// Only what he signed himself is accepted: identity records are verified one by one, "which server I am on" must come from that server, the device list must be signed by his current account key.
// An email-reset record is not accepted automatically (same reason as the registry): an existing stand-in keeps using the old key, a log line is written, and it waits for "contact confirmation".
import type pg from 'pg'
import type { Ctx } from '../context.ts'
import { type Db, one, q } from '../db.ts'
import { type HomeRecord, homeByCurrentKey, type IdentityRecord, verifyHome, verifyIdentity } from '../people/identity-format.ts'
import { canonical, randomId, verifyEd25519 } from '../security/crypto.ts'
import { peerHost } from './fetch.ts'

/** Whether this account is the stand-in for a person on another server: if so, returns the server he really lives on */
export async function remoteServerOf(db: Db | pg.PoolClient, accountId: string): Promise<string | null> {
  const r = await one<{ home_server: string | null }>(db, 'SELECT home_server FROM accounts WHERE id = $1', [accountId])
  return r?.home_server ?? null
}

export interface DeviceList {
  type: string
  account_id: string
  person_id?: string
  version: number
  account_sign_pub: string
  devices: { device_id: string; kind: string; sign_pub: string; box_pub: string; caps: string[] }[]
  sig: string
}

/** The device list he signed: the account key must be the one currently trusted in the identity records, and the signature must verify */
export function checkList(list: unknown, key: string, person: string): list is DeviceList {
  const l = list as DeviceList
  if (!l || typeof l !== 'object' || l.type !== 'device_list' || l.account_sign_pub !== key) return false
  if (l.person_id !== undefined && l.person_id !== person) return false
  if (!Number.isSafeInteger(l.version) || l.version < 1 || !Array.isArray(l.devices) || l.devices.length > 20) return false
  const { sig, ...unsigned } = l
  return typeof sig === 'string' && verifyEd25519(key, canonical(unsigned), sig)
}

export class NotThem extends Error {}

/**
 * Accept a person on another server and return his stand-in account on this server. origin is the server the request came from (signature verified); his home must name it.
 * If he already exists: identity records may only be extended (no new resets accepted), home is accepted only with a higher version, the list only with a higher version.
 */
export async function standIn(
  ctx: Ctx,
  o: { origin: string; records: unknown; home: unknown; deviceList?: unknown; /** Asked before creating a new stand-in (a limited number can be created per day by other servers) */ mayCreate?: () => Promise<boolean> },
): Promise<{ account: string; person: string }> {
  const id = verifyIdentity(o.records)
  if (!id || !verifyHome(o.home, id)) throw new NotThem('identity records do not match')
  // An email-reset record is signed by the server key, with the public key inside it, so we cannot verify it was really published by that server: anything carrying it is rejected (security review:
  // previously it was only not updated, yet a forged key was still used to verify home and the list, so anyone could take over someone's stand-in). To be relaxed once "contact confirmation" exists
  if (id.resets.length > 0) throw new NotThem('identity records contain an email reset')
  const home = o.home as HomeRecord
  if (home.server !== o.origin) throw new NotThem('he is not on the server the request came from')
  if (!peerHost(home.server)) throw new NotThem('the server address he is on is invalid')
  const now = ctx.now()
  const key = id.keys[id.keys.length - 1]
  const list = o.deviceList !== undefined && checkList(o.deviceList, key, id.person_id) ? (o.deviceList as DeviceList) : null
  const had = await one<{ account_id: string; server: string; records: string; home: string }>(
    ctx.db,
    'SELECT account_id, server, records, home FROM people WHERE person_id = $1',
    [id.person_id],
  )
  // A person of this server itself never comes from another server
  const local = await one(ctx.db, 'SELECT 1 AS x FROM people_identities i JOIN accounts a ON a.id = i.account_id WHERE i.person_id = $1 AND a.home_server IS NULL', [id.person_id])
  if (local) throw new NotThem('this is a person on this server')
  let account: string
  if (!had) {
    // Newly accepting a person: his home must be signed by the current key
    if (!homeByCurrentKey(home, id)) throw new NotThem('home is not signed by his current key')
    if (o.mayCreate && !(await o.mayCreate())) throw new NotThem('too_many')
    account = randomId('a')
    const c = await ctx.db.connect()
    try {
      await c.query('BEGIN')
      await c.query('INSERT INTO accounts (id, created_at_ms, home_server) VALUES ($1, $2, $3)', [account, now, o.origin])
      await c.query(
        'INSERT INTO people_identities (account_id, person_id, records, home, created_ms, updated_ms) VALUES ($1, $2, $3, $4, $5, $5)',
        [account, id.person_id, JSON.stringify(o.records), JSON.stringify(home), now],
      )
      await c.query(
        'INSERT INTO people (person_id, server, account_id, records, home, device_list, updated_ms) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [id.person_id, o.origin, account, JSON.stringify(o.records), JSON.stringify(home), list ? JSON.stringify(list) : null, now],
      )
      await c.query('COMMIT')
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {})
      // Two requests arrived at once: the other has already created it
      const again = await one<{ account_id: string }>(ctx.db, 'SELECT account_id FROM people WHERE person_id = $1', [id.person_id])
      if (!again) throw e
      account = again.account_id
    } finally {
      c.release()
    }
  } else {
    account = had.account_id
    const oldHome = JSON.parse(had.home) as HomeRecord
    // Only accept what continues the stored chain (earlier records identical byte for byte); anything that does not continue it is rejected entirely
    const oldRecords = JSON.parse(had.records) as IdentityRecord[]
    const newRecords = o.records as IdentityRecord[]
    if (newRecords.length < oldRecords.length || JSON.stringify(newRecords.slice(0, oldRecords.length)) !== JSON.stringify(oldRecords))
      throw new NotThem('identity records do not continue the stored ones')
    const moved = home.version > oldHome.version
    // A move is accepted only if signed by the current key (a replaced old key cannot point him elsewhere)
    if (moved && !homeByCurrentKey(home, id)) throw new NotThem('home is not signed by his current key')
    if (!moved && had.server !== o.origin) throw new NotThem('he is not on the server the request came from')
    const c = await ctx.db.connect()
    try {
      await c.query('BEGIN')
      if (newRecords.length > oldRecords.length) {
        await c.query('UPDATE people_identities SET records = $2, updated_ms = $3 WHERE account_id = $1', [account, JSON.stringify(newRecords), now])
        await c.query('UPDATE people SET records = $2, updated_ms = $3 WHERE person_id = $1', [id.person_id, JSON.stringify(newRecords), now])
      }
      // Move: accept only a home with a higher version signed by his current key (the small line in the conversation comes later)
      if (moved) {
        await c.query('UPDATE people SET home = $2, server = $3, updated_ms = $4 WHERE person_id = $1', [id.person_id, JSON.stringify(home), home.server, now])
        await c.query('UPDATE people_identities SET home = $2 WHERE account_id = $1', [account, JSON.stringify(home)])
        await c.query('UPDATE accounts SET home_server = $2 WHERE id = $1', [account, home.server])
      }
      await c.query('COMMIT')
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {})
      throw e
    } finally {
      c.release()
    }
  }
  if (list) await keepList(ctx.db, account, list, now)
  return { account, person: id.person_id }
}

/** Store his newer device list (only if the version is higher), keeping only the latest two versions, same as this server's own people */
export async function keepList(db: Db, account: string, list: DeviceList, now: number): Promise<void> {
  const cur = await one<{ version: number }>(db, 'SELECT max(version) AS version FROM people_device_lists WHERE account_id = $1', [account])
  if (cur?.version != null && Number(cur.version) >= list.version) return
  await q(db, 'INSERT INTO people_device_lists (account_id, version, body, updated_ms) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [account, list.version, JSON.stringify(list), now])
  await q(db, 'UPDATE people SET device_list = $2, updated_ms = $3 WHERE account_id = $1', [account, JSON.stringify(list), now])
  await q(
    db,
    `DELETE FROM people_device_lists WHERE account_id = $1 AND version < (
       SELECT min(version) FROM (SELECT version FROM people_device_lists WHERE account_id = $1 ORDER BY version DESC LIMIT 2) t)`,
    [account],
  )
}

/** A person on this server (not a stand-in): person id -> account */
export async function localByPerson(db: Db | pg.PoolClient, person: string): Promise<string | null> {
  const r = await one<{ account_id: string }>(
    db,
    `SELECT i.account_id FROM people_identities i JOIN accounts a ON a.id = i.account_id AND a.status = 'active'
     WHERE i.person_id = $1 AND a.home_server IS NULL`,
    [person],
  )
  return r?.account_id ?? null
}

/** What I (a person on this server) present outward: identity records, home, the latest device list */
export async function myCard(db: Db, account: string): Promise<{ person_id: string; identity: { records: unknown; home: unknown }; device_list: unknown } | null> {
  const i = await one<{ person_id: string; records: string; home: string }>(db, 'SELECT person_id, records, home FROM people_identities WHERE account_id = $1', [account])
  if (!i) return null
  const l = await one<{ body: string }>(db, 'SELECT body FROM people_device_lists WHERE account_id = $1 ORDER BY version DESC LIMIT 1', [account])
  return { person_id: i.person_id, identity: { records: JSON.parse(i.records), home: JSON.parse(i.home) }, device_list: l ? JSON.parse(l.body) : null }
}
