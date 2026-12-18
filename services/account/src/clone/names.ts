// Public name = the ID (openpeas.com/u/{name}; before 2026-12-15 it was couchship.com/u/{name}; architecture-people 1.3, architecture-identity section 4).
// Lowercase letters, digits, dot, underscore and hyphen only, 6-30 characters, must start and end with a letter or digit, case-insensitive, globally unique.
// Can be changed once a year, at most 3 per person: the one with old_ms null is the current one; old ones still resolve to the person.
// Comparison ignores . _ - (li.qin and liqin are the same). Deleted and disabled accounts' names stay reserved.
import { readFileSync } from 'node:fs'
import type pg from 'pg'
import type { Ctx } from '../context.ts'
import { type Db, one, q } from '../db.ts'
import { inTx } from '../people/tx.ts'

export type NameCheck = 'available' | 'taken' | 'too_short' | 'bad_chars' | 'reserved'

export const NAME_MIN = 6
export const NAME_MAX = 30
const SHAPE = /^[a-z0-9][a-z0-9._-]*[a-z0-9]$/

/** Canonical form used for comparison */
export const nameKey = (name: string): string => name.toLowerCase().replace(/[._-]/g, '')

const lines = (file: string): string[] =>
  readFileSync(new URL(file, import.meta.url), 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'))
const FAMOUS = new Set(lines('famous-names.txt').map((l) => nameKey(l.replace(/\s/g, ''))))
const BAD = lines('bad-words.txt')
const BAD_WHOLE = new Set(BAD.filter((w) => w.startsWith('=')).map((w) => w.slice(1)))
const BAD_INSIDE = BAD.filter((w) => !w.startsWith('='))
// Our own brand and Claude's: names containing them are refused (couchship.support, claude-official and the like would impersonate support).
// Digits standing in for letters (c0uchship, c1aude) are caught too
const BRANDS = ['couchship', 'claude', 'anthropic', 'openai']
const unleet = (k: string) => k.replace(/0/g, 'o').replace(/[1!]/g, 'l').replace(/3/g, 'e').replace(/4/g, 'a').replace(/5/g, 's')

/** Checks shape and lists only, not whether the name is taken. Returns null when the caller may go on to check availability. */
export function nameProblem(raw: string): Exclude<NameCheck, 'available' | 'taken'> | null {
  const name = raw.toLowerCase()
  if (!/^[a-z0-9._-]*$/.test(name)) return 'bad_chars'
  if (name.length < NAME_MIN) return 'too_short'
  if (name.length > NAME_MAX || !SHAPE.test(name)) return 'bad_chars'
  const key = nameKey(name)
  if (FAMOUS.has(key) || FAMOUS.has(unleet(key))) return 'reserved'
  if (BRANDS.some((b) => key.includes(b) || unleet(key).includes(b))) return 'reserved'
  if (BAD_WHOLE.has(key) || name.split(/[._-]+/).some((part) => BAD_WHOLE.has(part))) return 'reserved'
  if (BAD_INSIDE.some((w) => key.includes(w) || unleet(key).includes(w))) return 'reserved'
  return null
}

export async function checkName(ctx: Ctx, raw: string): Promise<NameCheck> {
  const bad = nameProblem(raw)
  if (bad) return bad
  const key = nameKey(raw)
  if (await one(ctx.db, 'SELECT 1 AS x FROM reserved_public_names WHERE name_key = $1', [key])) return 'reserved'
  if (await one(ctx.db, 'SELECT 1 AS x FROM public_names WHERE name_key = $1', [key])) return 'taken'
  return 'available'
}

export interface OwnName {
  name: string
  disabled: boolean
}
export async function nameOf(db: Db | pg.PoolClient, accountId: string): Promise<OwnName | null> {
  const r = await one<{ name: string; disabled_ms: string | null }>(
    db,
    'SELECT name, disabled_ms FROM public_names WHERE account_id = $1 AND old_ms IS NULL',
    [accountId],
  )
  return r ? { name: r.name, disabled: r.disabled_ms !== null } : null
}

/** Claim a first name: 'ok'; 'mine' = already has one (changing goes through renameName); anything else as in checkName. If two people race for the same name only one wins. */
export async function claimName(ctx: Ctx, accountId: string, raw: string, db: Db | pg.PoolClient = ctx.db): Promise<'ok' | 'mine' | NameCheck> {
  if (await nameOf(db, accountId)) return 'mine'
  const can = await checkName(ctx, raw)
  if (can !== 'available') return can
  const rows = await q(
    db,
    `INSERT INTO public_names (name_key, name, account_id, created_ms) VALUES ($1, $2, $3, $4)
     ON CONFLICT DO NOTHING RETURNING 1 AS x`,
    [nameKey(raw), raw.toLowerCase(), accountId, ctx.now()],
  )
  if (rows.length === 1) return 'ok'
  return (await nameOf(db, accountId)) ? 'mine' : 'taken'
}

export const NAMES_MAX = 3
export const RENAME_EVERY_MS = 365 * 24 * 3600_000

export interface NameState {
  name: string | null
  disabled: boolean
  /** Previously used */
  old: string[]
  /** The moment after which the name can be changed again; null when it can be changed now */
  rename_after_ms: number | null
}
export async function nameState(ctx: Ctx, accountId: string, db: Db | pg.PoolClient = ctx.db): Promise<NameState> {
  const rows = await q<{ name: string; old_ms: string | null; disabled_ms: string | null }>(
    db,
    'SELECT name, old_ms, disabled_ms FROM public_names WHERE account_id = $1 ORDER BY created_ms, name_key',
    [accountId],
  )
  const s = await one<{ renamed_ms: string | null }>(db, 'SELECT renamed_ms FROM id_settings WHERE account_id = $1', [accountId])
  const cur = rows.find((r) => r.old_ms === null)
  const until = s?.renamed_ms == null ? null : Number(s.renamed_ms) + RENAME_EVERY_MS
  return {
    name: cur?.name ?? null,
    disabled: cur !== undefined && cur.disabled_ms !== null,
    old: rows.filter((r) => r.old_ms !== null).map((r) => r.name),
    rename_after_ms: until !== null && until > ctx.now() ? until : null,
  }
}

/**
 * Rename: once a year, keep at most 3, old ones stay theirs. Switching back to a name they used before, or only changing a dot in the middle (li.qin → liqin), does not take an extra slot but still counts as one change.
 * 'none' = no name yet; 'too_soon' = already changed within the year; 'full' = 3 kept already; 'disabled' = the current one is disabled, renaming cannot be used to escape that.
 */
export async function renameName(ctx: Ctx, accountId: string, raw: string): Promise<'ok' | 'none' | 'same' | 'too_soon' | 'full' | 'disabled' | NameCheck> {
  const name = raw.toLowerCase()
  const bad = nameProblem(name)
  if (bad) return bad
  return inTx(ctx, async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`rename:${accountId}`])
    const s = await nameState(ctx, accountId, c)
    if (!s.name) return 'none'
    if (s.disabled) return 'disabled'
    if (s.name === name) return 'same'
    if (s.rename_after_ms !== null) return 'too_soon'
    const now = ctx.now()
    const key = nameKey(name)
    const mine = [s.name, ...s.old].find((n) => nameKey(n) === key)
    if (!mine) {
      if (1 + s.old.length >= NAMES_MAX) return 'full'
      const can = await checkName(ctx, name)
      if (can !== 'available') return can
    }
    if (mine !== s.name) await c.query('UPDATE public_names SET old_ms = $2 WHERE account_id = $1 AND old_ms IS NULL', [accountId, now])
    if (mine) {
      const back = await c.query('UPDATE public_names SET name = $3, old_ms = NULL WHERE account_id = $1 AND name_key = $2 AND disabled_ms IS NULL', [accountId, key, name])
      // The previous name was disabled once: cannot switch back (whole thing rolled back, nothing changed)
      if (back.rowCount !== 1) throw new TakenMidway()
    } else {
      const got = await c.query(
        'INSERT INTO public_names (name_key, name, account_id, created_ms) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
        [key, name, accountId, now],
      )
      // Someone else got there first
      if (got.rowCount !== 1) throw new TakenMidway()
    }
    await c.query(
      'INSERT INTO id_settings (account_id, renamed_ms) VALUES ($1, $2) ON CONFLICT (account_id) DO UPDATE SET renamed_ms = $2',
      [accountId, now],
    )
    return 'ok' as const
  }).catch((e) => {
    if (e instanceof TakenMidway) return 'taken' as const
    throw e
  })
}
class TakenMidway extends Error {}

/**
 * Name → account (current and previously used names both count): returns null when the name does not exist, was deleted, the account is disabled, the name is disabled, or the person lives on another server,
 * always null (the outside world sees one and the same 404). li.qin and liqin open the same person.
 */
export async function accountByPublicName(db: Db | pg.PoolClient, name: string): Promise<string | null> {
  const r = await one<{ account_id: string }>(
    db,
    // Their current name was disabled, so old names stop resolving too (otherwise disabling an impersonating new name would still let the old link find them)
    `SELECT n.account_id FROM public_names n JOIN accounts a ON a.id = n.account_id AND a.status = 'active'
     WHERE n.name_key = $1 AND n.disabled_ms IS NULL
       AND NOT EXISTS (SELECT 1 FROM public_names c WHERE c.account_id = n.account_id AND c.old_ms IS NULL AND c.disabled_ms IS NOT NULL)`,
    [nameKey(name)],
  )
  return r?.account_id ?? null
}
