// The small set of clone settings kept on the server (S6a; architecture-people 9.1, 9.2): which computer is the clone's home, online/offline, whether the owner must approve, a few limits, whether files are accepted, the one-line profile.
// Uploaded by the home computer whenever settings change; the phone can only change online/offline. What it may talk about, its material, tone and memory are not here.
import type pg from 'pg'
import type { Ctx } from '../context.ts'
import { type Db, one, q } from '../db.ts'
import { utcDay } from '../people/common.ts'
import { inTx } from '../people/mailbox.ts'
import type { MailLang } from '../mail/templates.ts'
import { PRESENCE_ONLINE_MS } from '../people/presence.ts'

export interface CloneSettings {
  home_device_id: string | null
  /** Chosen by the owner, not computed */
  online: boolean
  /** The moment of the latest switch from offline to online (server time); null while offline */
  online_since_ms: number | null
  approval_required: boolean
  visitor_daily_limit: number | null
  total_daily_limit: number | null
  build_per_visitor: number | null
  build_daily_limit: number | null
  builds_enabled_kinds: string
  accept_files: boolean
  card_one_liner: string | null
  /** The lines under "I can help you with:" in the web opening, at most 4 */
  can_help: string[]
  /** The same lines in the six languages; null if an old computer did not send them */
  can_help_by_lang: Partial<Record<MailLang, string[]>> | null
  /** The clone's name, empty string if unset; used only in the opening sentence */
  clone_name: string
}
/** The settable fields (fields of PUT /v1/clone/settings; omitted ones are left alone) */
export const SETTING_FIELDS = [
  'online',
  'approval_required',
  'visitor_daily_limit',
  'total_daily_limit',
  'build_per_visitor',
  'build_daily_limit',
  'builds_enabled_kinds',
  'accept_files',
  'card_one_liner',
  'can_help',
  'can_help_by_lang',
  'clone_name',
] as const

interface Row extends Omit<CloneSettings, 'online_since_ms'> {
  online_since_ms: string | null
  home_seen: string | null
  home_there: boolean
}

export interface CloneState extends CloneSettings {
  /** Has been woken up and that computer is still in the account */
  awake: boolean
  /** The clone's home computer reported online within the last 3 minutes */
  home_online: boolean
  /** Really online: the owner chose online and that computer is online */
  effective_online: boolean
}

export async function cloneState(ctx: Ctx, accountId: string, db: Db | pg.PoolClient = ctx.db): Promise<CloneState | null> {
  const r = await one<Row>(
    db,
    `SELECT s.*, p.last_seen_ms AS home_seen,
            EXISTS (SELECT 1 FROM devices d WHERE d.id = s.home_device_id AND d.account_id = s.account_id
                    AND d.kind = 'pc' AND d.status IN ('active', 'disabled')) AS home_there
     FROM clone_settings s LEFT JOIN pc_presence p ON p.device_id = s.home_device_id
     WHERE s.account_id = $1`,
    [accountId],
  )
  if (!r) return null
  const home_online = r.home_there && r.home_seen !== null && ctx.now() - Number(r.home_seen) <= PRESENCE_ONLINE_MS
  return {
    // That computer is no longer in the account: treat as having no home (other computers see it empty and know they can wake the clone again)
    home_device_id: r.home_there ? r.home_device_id : null,
    online: r.online,
    online_since_ms: r.online_since_ms === null ? null : Number(r.online_since_ms),
    approval_required: r.approval_required,
    visitor_daily_limit: r.visitor_daily_limit,
    total_daily_limit: r.total_daily_limit,
    build_per_visitor: r.build_per_visitor,
    build_daily_limit: r.build_daily_limit,
    builds_enabled_kinds: r.builds_enabled_kinds,
    accept_files: r.accept_files,
    card_one_liner: r.card_one_liner,
    can_help: r.can_help,
    can_help_by_lang: r.can_help_by_lang,
    clone_name: r.clone_name,
    awake: r.home_there,
    home_online,
    effective_online: r.online && home_online,
  }
}

/** Total messages chatted today (UTC) and number of things made */
export async function todayCounts(ctx: Ctx, owner: string): Promise<{ msgs: number; builds: number }> {
  const r = await one<{ msgs: number; builds: number }>(
    ctx.db,
    'SELECT msgs, builds FROM clone_daily WHERE owner_account = $1 AND day = $2',
    [owner, utcDay(ctx.now())],
  )
  return r ?? { msgs: 0, builds: 0 }
}

/** Whether this computer is the clone's home. lock: lock that row inside the transaction (shared), so the home cannot change before the reply is finished */
export async function isHome(db: Db | pg.PoolClient, accountId: string, deviceId: string, lock = false): Promise<boolean> {
  return (
    (await one(
      db,
      `SELECT 1 AS x FROM clone_settings WHERE account_id = $1 AND home_device_id = $2${lock ? ' FOR SHARE' : ''}`,
      [accountId, deviceId],
    )) !== undefined
  )
}

/** Computed together after online changes: offline clears it, a switch from offline to online records this moment, already-online is left alone */
const SINCE = (now: string) => `online_since_ms = CASE WHEN NOT online THEN NULL ELSE COALESCE(online_since_ms, ${now}) END`

/** Whether the owner chose online. Call inside the transaction, locking that row (shared): the clone cannot be switched offline before this reply is finished */
export const choseOnline = async (c: pg.PoolClient, accountId: string): Promise<boolean> =>
  (await one<{ online: boolean }>(c, 'SELECT online FROM clone_settings WHERE account_id = $1 FOR SHARE', [accountId]))?.online ?? false

type Patch = Partial<Record<(typeof SETTING_FIELDS)[number], unknown>>
const assign = async (c: pg.PoolClient, accountId: string, patch: Patch, now: number) => {
  const keys = SETTING_FIELDS.filter((k) => patch[k] !== undefined)
  // Column names come only from the fixed table above, never from request keys
  await c.query(
    `UPDATE clone_settings SET updated_ms = $2${keys.map((k, i) => `, ${k} = $${i + 3}`).join('')} WHERE account_id = $1`,
    [accountId, now, ...keys.map((k) => (k === 'can_help_by_lang' ? JSON.stringify(patch[k]) : patch[k]))],
  )
  await c.query(`UPDATE clone_settings SET ${SINCE('$2')} WHERE account_id = $1`, [accountId, now])
}

/**
 * A computer saves settings. Only one home at a time: become (the single call right after waking up) makes this computer the home; without it only the current home may change settings, others get not_home.
 * The row is locked while reading and writing, so two computers at once cannot flip the home back. changed: something really changed (the doorbell should ring).
 */
export async function saveSettings(
  ctx: Ctx,
  accountId: string,
  device: string,
  become: boolean,
  patch: Patch,
): Promise<'not_home' | { changed: boolean }> {
  const now = ctx.now()
  return inTx(ctx, async (c) => {
    if (become)
      await c.query(
        'INSERT INTO clone_settings (account_id, home_device_id, created_ms, updated_ms) VALUES ($1, NULL, $2, $2) ON CONFLICT (account_id) DO NOTHING',
        [accountId, now],
      )
    const read = () =>
      one<{ home_device_id: string | null; v: string }>(
        c,
        "SELECT home_device_id, (to_jsonb(s) - 'updated_ms')::text AS v FROM clone_settings s WHERE account_id = $1 FOR UPDATE",
        [accountId],
      )
    const cur = await read()
    if (!cur || (!become && cur.home_device_id !== device)) return 'not_home'
    if (become) await c.query('UPDATE clone_settings SET home_device_id = $2 WHERE account_id = $1', [accountId, device])
    await assign(c, accountId, patch, now)
    return { changed: (await read())?.v !== cur.v }
  })
}

/** Only changes online/offline (the phone "Me" page and computers can both change it). Returns whether anything changed */
export async function setOnline(ctx: Ctx, accountId: string, online: boolean): Promise<boolean> {
  const rows = await q(
    ctx.db,
    'UPDATE clone_settings SET online = $2, online_since_ms = CASE WHEN $2 THEN $3::bigint END, updated_ms = $3 WHERE account_id = $1 AND online <> $2 RETURNING 1 AS x',
    [accountId, online, ctx.now()],
  )
  return rows.length > 0
}

/** The clone was woken up but its home computer is not running now (shut down, asleep): contacts' messages still notify the owner as usual (11.3) */
export async function cloneHomeAway(ctx: Ctx, accountId: string): Promise<boolean> {
  const s = await cloneState(ctx, accountId)
  return s !== null && s.awake && !s.home_online
}

/** Visitors who are not the owner's contacts share at most this fraction of the whole day's message budget: a few freshly registered accounts cannot use it up, contacts can still chat (L2) */
export const STRANGERS_SHARE = 0.6
const strangersMost = (total: number | null): number | null => (total === null ? null : Math.floor(total * STRANGERS_SHARE))
const FRIEND = 'SELECT 1 AS x FROM contacts WHERE owner_account = $1 AND peer_account = $2'

/**
 * Reserve one slot of "messages the clone may chat today" for this message (14.3): one budget per visitor and one for all visitors together, by UTC date.
 * Call inside the sending transaction, lock the all-visitors row first and then this person's row, so no number of simultaneous messages gives out extra. Returns false = used up (the message is still stored, the clone does not answer).
 */
export async function takeTalkQuota(
  ctx: Ctx,
  c: pg.PoolClient,
  owner: string,
  visitor: string,
  s: Pick<CloneSettings, 'visitor_daily_limit' | 'total_daily_limit'>,
  /** Visitors blocked by the owner: still counted against their own budget (they see things as usual), not against the owner's overall total */
  hidden = false,
): Promise<boolean> {
  const day = utcDay(ctx.now())
  await c.query('INSERT INTO clone_daily (owner_account, day) VALUES ($1, $2) ON CONFLICT DO NOTHING', [owner, day])
  const stranger = (await one(c, FRIEND, [owner, visitor])) === undefined
  const all = await one<{ msgs: number; stranger_msgs: number }>(
    c,
    'SELECT msgs, stranger_msgs FROM clone_daily WHERE owner_account = $1 AND day = $2 FOR UPDATE',
    [owner, day],
  )
  await c.query(
    'INSERT INTO clone_counters (owner_account, visitor_account, day) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
    [owner, visitor, day],
  )
  const his = await one<{ msgs: number }>(
    c,
    'SELECT msgs FROM clone_counters WHERE owner_account = $1 AND visitor_account = $2 AND day = $3 FOR UPDATE',
    [owner, visitor, day],
  )
  if (s.visitor_daily_limit !== null && his!.msgs >= s.visitor_daily_limit) return false
  if (s.total_daily_limit !== null && all!.msgs >= s.total_daily_limit) return false
  const most = strangersMost(s.total_daily_limit)
  if (stranger && most !== null && all!.stranger_msgs >= most) return false
  if (!hidden)
    await c.query('UPDATE clone_daily SET msgs = msgs + 1, stranger_msgs = stranger_msgs + $3 WHERE owner_account = $1 AND day = $2', [
      owner,
      day,
      stranger ? 1 : 0,
    ])
  await c.query(
    'UPDATE clone_counters SET msgs = msgs + 1 WHERE owner_account = $1 AND visitor_account = $2 AND day = $3',
    [owner, visitor, day],
  )
  return true
}

/** Whether today's budget is used up (the grey line on the web page, "Let's chat more tomorrow") */
export async function talkQuotaLeft(ctx: Ctx, owner: string, visitor: string, s: CloneState | null): Promise<boolean> {
  if (!s) return true
  const day = utcDay(ctx.now())
  const r = await one<{ his: number | null; total: number | null; strangers: number | null; friend: boolean }>(
    ctx.db,
    `SELECT (SELECT msgs FROM clone_counters WHERE owner_account = $1 AND visitor_account = $2 AND day = $3) AS his,
            (SELECT msgs FROM clone_daily WHERE owner_account = $1 AND day = $3) AS total,
            (SELECT stranger_msgs FROM clone_daily WHERE owner_account = $1 AND day = $3) AS strangers,
            EXISTS (SELECT 1 FROM contacts WHERE owner_account = $1 AND peer_account = $2) AS friend`,
    [owner, visitor, day],
  )
  const most = strangersMost(s.total_daily_limit)
  return !(
    (!r?.friend && most !== null && (r?.strangers ?? 0) >= most) ||
    (s.visitor_daily_limit !== null && (r?.his ?? 0) >= s.visitor_daily_limit) ||
    (s.total_daily_limit !== null && (r?.total ?? 0) >= s.total_daily_limit)
  )
}
