// Which devices can really receive contact messages right now (clone and contacts S2). Uses only the database; contacts/blocks.ts and people/mailbox.ts both import it.
// The capability name is passed in by the caller (PEOPLE_CAP is in contacts/blocks.ts; not imported here the other way round, to avoid a cycle).
import type pg from 'pg'
import { type Db, q } from '../db.ts'
import { IN_ACCOUNT_SQL } from './device-removed.ts'

/** One entry of the device list (only these fields are used) */
export interface ListedDevice {
  device_id: string
  caps: string[]
  box_pub?: string
  sign_pub?: string
}

interface RegRow {
  device_id: string
  box_pub: string
  sign_pub: string
}

async function registered(db: Db | pg.PoolClient, accountId: string, ids: string[], cap: string): Promise<RegRow[]> {
  if (ids.length === 0) return []
  return q<RegRow>(
    db,
    `SELECT pd.device_id, pd.box_pub, pd.sign_pub FROM people_devices pd JOIN devices d ON d.id = pd.device_id AND d.account_id = pd.account_id
     WHERE pd.device_id = ANY ($1) AND pd.account_id = $2 AND d.status IN ${IN_ACCOUNT_SQL} AND $3 = ANY (pd.caps)`,
    [ids, accountId, cap],
  )
}

/**
 * Of the devices in the list, those that can really receive now: still in the account (active, disabled), contacts registration still present with cap, **and the registered key equals the list entry's**.
 * Not counted: registration withdrawn by logout, capability cleared by removal, re-registered with a new key after logout but not yet in a new list (the sender seals with the old key in the list, which it cannot open).
 */
export async function liveListed(db: Db | pg.PoolClient, accountId: string, devices: ListedDevice[], cap: string): Promise<Set<string>> {
  const rows = await registered(
    db,
    accountId,
    devices.map((d) => d.device_id),
    cap,
  )
  const byId = new Map(devices.map((d) => [d.device_id, d]))
  return new Set(
    rows
      .filter((r) => {
        const d = byId.get(r.device_id)
        return d !== undefined && d.box_pub === r.box_pub && d.sign_pub === r.sign_pub
      })
      .map((r) => r.device_id),
  )
}

/** Keys not compared: among my own devices (including registered ones not yet in the list), still in the account with contacts registration present and cap */
export async function registeredReceivers(db: Db | pg.PoolClient, accountId: string, ids: string[], cap: string): Promise<Set<string>> {
  return new Set((await registered(db, accountId, ids, cap)).map((r) => r.device_id))
}

/** Whether this device counts as "in my list": the list has it, with cap, and the key it currently registered equals the list entry's */
export async function listedWithSameKeys(
  db: Db | pg.PoolClient,
  accountId: string,
  devices: ListedDevice[],
  deviceId: string,
  cap: string,
): Promise<boolean> {
  const entry = devices.find((d) => d.device_id === deviceId && d.caps.includes(cap))
  if (!entry) return false
  return (await liveListed(db, accountId, [entry], cap)).has(deviceId)
}
