// Business logic for access requests and login notices (pairing protocol v3). Routes are in routes.ts.
//   Access request (access_requests) = one computer x one phone; only that computer can sign to allow it.
//   Login notice (login_notices) = when a new phone first enters the account, one is sent to every other device in the account, informational only.

import type pg from 'pg'
import type { Ctx } from '../context.ts'
import { type Db, one, q } from '../db.ts'
import { sendLoginNoticeMail } from '../mail/send.ts'
import { IN_ACCOUNT } from '../pairings/service.ts'
import { pushToAccount } from '../push/push.ts'
import { randomId } from '../security/crypto.ts'

export type Origin = 'phone_join' | 'pc_join' | 'reopen'
export const NOTICE_KEEP_MS = 7 * 24 * 3600 * 1000
// Computer "online": it called the API with a device signature in the last 90 seconds (while on it keeps long-polling GET /v1/access-requests, 25 seconds per round).
export const ONLINE_WINDOW_MS = 90 * 1000

const HOUR = 3600 * 1000
export const iso = (ms: number | string) => new Date(Number(ms)).toISOString()
// Last seen is exact only to the hour (like the device list; no exact activity time is given)
export const lastSeenIso = (ms: number | string | null) =>
  ms ? new Date(Math.floor(Number(ms) / HOUR) * HOUR).toISOString() : null
export const isOnline = (ctx: Ctx, device: any) =>
  !!device.last_seen_ms && ctx.now() - Number(device.last_seen_ms) < ONLINE_WINDOW_MS

// Creates a pending request. If the pair already has a pending one, that one is returned (at most one pending per pair at a time).
// db: pass the transaction's connection when called inside a transaction (at phone registration, in the same transaction as creating the device, BE-45).
export async function createRequest(
  ctx: Ctx,
  accountId: string,
  pcId: string,
  phoneId: string,
  origin: Origin,
  loginMethod: string | null,
  db: Db | pg.PoolClient = ctx.db,
): Promise<any> {
  await q(
    db,
    `INSERT INTO access_requests (id, account_id, pc_device_id, phone_device_id, origin, status, requested_at_ms, login_method)
     VALUES ($1,$2,$3,$4,$5,'pending',$6,$7)
     ON CONFLICT (pc_device_id, phone_device_id) WHERE status = 'pending' DO NOTHING`,
    [randomId('ar'), accountId, pcId, phoneId, origin, ctx.now(), loginMethod],
  )
  return one(
    db,
    "SELECT * FROM access_requests WHERE pc_device_id = $1 AND phone_device_id = $2 AND status = 'pending'",
    [pcId, phoneId],
  )
}

export async function loadRequest(ctx: Ctx, id: string): Promise<any | undefined> {
  return one(ctx.db, 'SELECT * FROM access_requests WHERE id = $1', [id])
}

// Whether this phone can use this computer. state uses the protocol's four values; access in GET /v1/devices maps it separately.
export interface AccessView {
  state: 'active' | 'waiting' | 'waiting_pc_online' | 'denied'
  request: any | null
  pc_signature: string | null
  paired: boolean
}
export async function accessBetween(ctx: Ctx, pc: any, phoneId: string): Promise<AccessView> {
  const pair = await one<any>(
    ctx.db,
    "SELECT 1 AS x FROM pairings WHERE pc_device_id = $1 AND phone_device_id = $2 AND status = 'active'",
    [pc.id, phoneId],
  )
  // Latest request: allowed, pending, or not allowed (cancelled appears only when one side was removed and does not count)
  const latest = await one<any>(
    ctx.db,
    "SELECT * FROM access_requests WHERE pc_device_id = $1 AND phone_device_id = $2 AND status IN ('pending', 'allowed', 'denied') ORDER BY seq DESC LIMIT 1",
    [pc.id, phoneId],
  )
  if (pair) {
    // One connected by scanning has no request, and pc_signature is null (trust comes from the QR code)
    const allowed = await one<any>(
      ctx.db,
      "SELECT * FROM access_requests WHERE pc_device_id = $1 AND phone_device_id = $2 AND status = 'allowed' ORDER BY seq DESC LIMIT 1",
      [pc.id, phoneId],
    )
    return { state: 'active', request: allowed ?? null, pc_signature: allowed?.pc_signature ?? null, paired: true }
  }
  // Only phone_join is auto-allowed by the computer when the switch is off (waiting_pc_online). All others always wait (someone must click at the computer):
  //   pc_join is ticked only on the "connected" screen of the computer;
  //   reopen ("allow again later") goes through the three check steps regardless of the switch, and is allowed only when both numbers match.
  if (latest?.status === 'pending') {
    const auto = !pc.require_approval && latest.origin === 'phone_join'
    return { state: auto ? 'waiting_pc_online' : 'waiting', request: latest, pc_signature: null, paired: false }
  }
  // Clicked "Don't allow"; or no pairing and no request (only data from before the migration is like this): both need "allow it to use this computer" on the computer, and are given as denied
  return { state: 'denied', request: latest?.status === 'denied' ? latest : null, pc_signature: null, paired: false }
}

// A new phone first enters the account: record one login notice for each other device in the account, and push login_notice to the other phones (fixed text only).
//   Two steps: recordLoginNotices only writes to the database (at phone registration in the same transaction as creating the device, BE-45); pushLoginNotices pushes after the commit.
export async function sendLoginNotices(
  ctx: Ctx,
  accountId: string,
  newPhoneId: string,
  loginMethod: string | null,
): Promise<void> {
  await recordLoginNotices(ctx, accountId, newPhoneId, loginMethod, ctx.db)
  pushLoginNotices(ctx, accountId, newPhoneId)
}

export async function recordLoginNotices(
  ctx: Ctx,
  accountId: string,
  newPhoneId: string,
  loginMethod: string | null,
  db: Db | pg.PoolClient,
): Promise<void> {
  const now = ctx.now()
  await q(db, 'DELETE FROM login_notices WHERE account_id = $1 AND created_at_ms < $2', [
    accountId,
    now - NOTICE_KEEP_MS,
  ])
  const others = await q<any>(
    db,
    `SELECT id FROM devices WHERE account_id = $1 AND id <> $2 AND kind <> 'web' AND status IN ${IN_ACCOUNT}`,
    [accountId, newPhoneId],
  )
  for (const d of others) {
    await q(
      db,
      'INSERT INTO login_notices (id, account_id, recipient_device_id, phone_device_id, login_method, created_at_ms) VALUES ($1,$2,$3,$4,$5,$6)',
      [randomId('n'), accountId, d.id, newPhoneId, loginMethod, now],
    )
  }
}

export function pushLoginNotices(
  ctx: Ctx,
  accountId: string,
  newPhoneId: string,
  warn: (msg: string) => void = () => {},
): void {
  // A failed send does not affect registration: computers and phones with the app open still get it from GET /v1/notices
  void pushToAccount(ctx, accountId, newPhoneId, { kind: 'login_notice', args: {}, data: {} }).catch(() => {})
  // A login notice also goes as an email to the account's email (only when the account already has other devices; accounts with no stored email get none)
  void sendLoginNoticeMail(ctx, accountId, newPhoneId, warn)
}

// Notices received by a device (last 7 days, seq greater than the cursor), oldest first.
export async function noticesFor(ctx: Ctx, deviceId: string, after: number): Promise<any[]> {
  return q(
    ctx.db,
    `SELECT n.seq, n.id, n.phone_device_id, n.login_method, n.created_at_ms, d.label, d.platform
     FROM login_notices n JOIN devices d ON d.id = n.phone_device_id
     WHERE n.recipient_device_id = $1 AND n.seq > $2 AND n.created_at_ms >= $3 ORDER BY n.seq LIMIT 100`,
    [deviceId, after, ctx.now() - NOTICE_KEEP_MS],
  )
}
