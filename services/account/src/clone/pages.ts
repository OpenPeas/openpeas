// Small games, web pages and intro pages the clone builds on the spot (S6b; architecture-people 10.6, 10.7, 14.3, 15.6, protocol-people 8.5; endpoints in api-account.md 2.17):
// the computer submits a page → checked by page-check.ts → wrapped in the outer page (page-shell.ts) → stored for a separate domain (page-store.ts). Expiry after 30 days, deletion by the owner or the person themself, and takedown by us all turn it into the "taken down" page.
// Counting: the per-person total and the all-visitors daily total are decided here (the computer counts first so no quota is wasted); failed builds are counted separately; editing the same page does not count.
// The database is the source of truth and the public copy is written from it (sync): a failed write is remembered and retried on a schedule, never blocking others.
// Every version is a new file: written first, then swapped in within a short transaction, never holding row locks while waiting on storage.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { randomBytes } from 'node:crypto'
import type pg from 'pg'
import type { Ctx } from '../context.ts'
import { one, q, rateHit } from '../db.ts'
import { ApiError, bad, conflict, forbidden, notFound } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { DAY_MS, HOUR_MS, peopleActor, rateKey, requireTerms, utcDay } from '../people/common.ts'
import { inTx } from '../people/mailbox.ts'
import { canonicalB64, looksLikeJpeg } from '../profiles/store.ts'
import { randomId } from '../security/crypto.ts'
import { maybeWebActor, requireWebOn, webActor } from '../web/auth.ts'
import { FILES_MIN_FREE_MB_DEFAULT, webOf, webOrigin } from '../web/config.ts'
import { PageChecker } from './page-check-pool.ts'
import { type GoneWhy, PAGE_CACHE, type PageOwner, renderGone, renderPage, shellHeaders } from './page-shell.ts'
import { DirStore, type PageStore, S3Store } from './page-store.ts'
import { clonePolicy, type ClonePolicy, madePagesReady, readPolicy } from './policy.ts'
import { cloneState } from './settings.ts'

export const PAGE_KINDS = ['game', 'page', 'intro'] as const
export type PageKind = (typeof PAGE_KINDS)[number]
/** How long a link lives */
export const PAGE_KEEP_MS = 30 * DAY_MS
/** How long the taken-down page is kept, after which it is deleted entirely (opening it again shows the page without an owner card) */
export const GONE_KEEP_MS = 365 * DAY_MS
/** Failed builds (an invisible cap, 9.8 step 6, 14.3): once reached, today's quota counts as used up */
export const FAILED_PER_VISITOR = 3
export const FAILED_PER_DAY = 20
/** Maximum edits per page: edits do not count against the quota, so they must not go on forever */
export const REVISE_MAX = 20
/** Maximum page submissions per owner per hour (including ones that failed the check): checking and storing cost effort */
export const PUBLISH_PER_HOUR = 60
/** Server-fixed caps; whatever the owner sets, even "unlimited", stays below them: pages per owner per day, live pages in total, total bytes (wrapped pages plus screenshots) */
export const OWNER_PAGES_DAY = 50
export const OWNER_PAGES_MAX = 300
export const OWNER_BYTES_MAX = 200 * 1024 * 1024
/** When this many different accounts report the same version, it is switched to screenshot-only until someone reviews it */
export const HOLD_REPORTERS = 3
/** While a page waits for review, pages this owner builds or edits afterwards also get screenshot only (deleting and rebuilding cannot get around it, L2); at most this long if nobody handles it */
export const HELD_SHADOW_MS = 7 * DAY_MS
/** Request body: a 512 KB page grows in JSON, plus a screenshot */
export const PAGE_BODY_LIMIT = 3 * 1024 * 1024
/** Maximum screenshot size in bytes (JPEG, 720 wide) */
export const SHOT_MAX = 400 * 1024
const SLUG = /^[a-f0-9]{32}$/

type State = 'live' | GoneWhy
export interface PageRow {
  id: string
  slug: string
  owner_account: string
  visitor_account: string | null
  kind: PageKind
  title: string
  rev: number
  client_id: string | null
  file: string
  bytes: number
  held_ms: string | null
  cleared_rev: number
  view: 'page' | 'shot'
  has_shot: boolean
  state: State
  ver: number
  synced: boolean
  tries: number
  created_ms: string
  updated_ms: string
  expires_ms: string
}

const stores = new WeakMap<Ctx, PageStore>()
/** Where pages are stored; null if not configured or if the URL is on the same site as the main one */
export function pageStore(ctx: Ctx): PageStore | null {
  const cfg = ctx.config.clone?.pages?.store
  if (!cfg || !madePagesReady(ctx)) return null
  let s = stores.get(ctx)
  if (!s) {
    s = 'dir' in cfg ? new DirStore(cfg.dir) : new S3Store(cfg)
    stores.set(ctx, s)
  }
  return s
}
const checkers = new WeakMap<Ctx, PageChecker>()
const checkerOf = (ctx: Ctx): PageChecker => {
  let c = checkers.get(ctx)
  if (!c) checkers.set(ctx, (c = new PageChecker(ctx.config.clone?.check)))
  return c
}
const origin = (ctx: Ctx) => ctx.config.clone!.pages!.origin
export const pageUrl = (ctx: Ctx, slug: string): string => `${origin(ctx)}/p/${slug}`
/** The public copy (only exists in the bucket), the wrapped version, and that version's screenshot */
const outKey = (slug: string) => `p/${slug}`
const pageKey = (file: string) => `v/${file}`
const shotKey = (file: string) => `s/${file}`
const random32 = () => randomBytes(16).toString('hex')
const HTML = 'text/html; charset=utf-8'

/** The owner shown in the byline and on the card. null if the account is gone or disabled; if no public name was ever set the address is used */
async function ownerOf(ctx: Ctx, account: string): Promise<PageOwner | null> {
  const r = await one<{ display_name: string | null; avatar: string | null; name: string | null }>(
    ctx.db,
    `SELECT p.display_name, p.avatar_jpeg_b64 AS avatar, n.name FROM accounts a
     LEFT JOIN public_profiles p ON p.account_id = a.id
     LEFT JOIN public_names n ON n.account_id = a.id AND n.disabled_ms IS NULL
     WHERE a.id = $1 AND a.status = 'active'`,
    [account],
  )
  const name = r?.display_name ?? r?.name
  if (!r || !name) return null
  const web = webOrigin(ctx)
  return { name, publicName: r.name, chatUrl: r.name && web ? `${web}/u/${r.name}` : null, avatarB64: r.avatar }
}

/** The owner used for the byline: if no name was ever set (no public profile and no address), use the clone's name, and failing that write CouchShip. Used for publishing and for later switching to a screenshot, so a missing name never prevents switching */
async function signer(ctx: Ctx, account: string): Promise<PageOwner> {
  const o = await ownerOf(ctx, account)
  if (o) return o
  const s = await cloneState(ctx, account)
  return { name: s?.clone_name || 'CouchShip', publicName: null, chatUrl: null, avatarB64: null }
}

async function shell(ctx: Ctx, id: string, title: string, owner: PageOwner, content: Parameters<typeof renderPage>[0]['content']) {
  const web = webOrigin(ctx)
  // u: the owner's public name, used on the report page ("{owner} will not know who reported") and to return to the chat after deleting; omitted if no address was set
  const reportUrl = web ? `${web}/u/report?page=${id}${owner.publicName ? `&u=${owner.publicName}` : ''}` : null
  return Buffer.from(renderPage({ title, owner, reportUrl, content }), 'utf8')
}

// ---------------------------------------------------------------- publish

export interface PublishInput {
  visitor_account: string
  kind: string
  title: string
  html: string
  /** Which page to edit (the page_id given last time): does not count against the quota, the URL stays, and it is kept another 30 days */
  revises?: string | null
  /** Failed builds since the last report */
  failed_attempts: number
  /** The finished screenshot (JPEG): used when the master switch is set to "screenshots only"; then it is required */
  shot_jpeg_b64?: string
  client_id?: string
  /** Name of the person it is built for: when their name happens to be a listed word (Dick), the places where the name is written do not count */
  visitor_name?: string
}

/** Whether the owner's clone may build things for this person: they are chatting on the web or are in the contacts; blocked people are not allowed */
async function canMakeFor(ctx: Ctx, owner: string, visitor: string): Promise<boolean> {
  return (
    (await one(
      ctx.db,
      `SELECT 1 AS x FROM accounts a WHERE a.id = $2 AND a.status = 'active' AND a.id <> $1
         AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.owner_account = $1 AND b.blocked_account = $2)
         AND (EXISTS (SELECT 1 FROM web_threads t WHERE t.owner_account = $1 AND t.visitor_account = $2 AND t.state = 'open')
              OR EXISTS (SELECT 1 FROM contacts c WHERE c.owner_account = $1 AND c.peer_account = $2))`,
      [owner, visitor],
    )) !== undefined
  )
}

interface Limits {
  build_per_visitor: number | null
  build_daily_limit: number | null
}
interface Used {
  mine: number
  mineFailed: number
  all: number
  allFailed: number
  /** Extra builds the owner gave this person individually: up to this many in total (allowOneMore) */
  allowed: number
}
async function used(db: Ctx['db'] | pg.PoolClient, owner: string, visitor: string, day: string): Promise<Used> {
  const r = await one<Record<keyof Used, string | null>>(
    db,
    `SELECT (SELECT sum(builds_total) FROM clone_counters WHERE owner_account = $1 AND visitor_account = $2) AS mine,
            (SELECT failed_builds FROM clone_counters WHERE owner_account = $1 AND visitor_account = $2 AND day = $3) AS "mineFailed",
            (SELECT builds FROM clone_daily WHERE owner_account = $1 AND day = $3) AS "all",
            (SELECT failed_builds FROM clone_daily WHERE owner_account = $1 AND day = $3) AS "allFailed",
            (SELECT allowed FROM clone_build_allowed WHERE owner_account = $1 AND visitor_account = $2) AS allowed`,
    [owner, visitor, day],
  )
  return { mine: Number(r?.mine ?? 0), mineFailed: Number(r?.mineFailed ?? 0), all: Number(r?.all ?? 0), allFailed: Number(r?.allFailed ?? 0), allowed: Number(r?.allowed ?? 0) }
}
type Which = 'visitor' | 'day' | 'storage'
/** How many this person may have in total: the owner's setting and the individual extras, whichever is larger. null = unlimited */
const theirs = (u: Used, s: Limits) => (s.build_per_visitor === null ? null : Math.max(s.build_per_visitor, u.allowed))
interface Over {
  which: 'visitor' | 'day'
  /** When day: whether only this person has too many failed builds today, or nobody can build any more. The computer records it accordingly: the former blocks only this person */
  scope?: 'visitor' | 'all'
}
/** Can one more be built. which: visitor = this person's total is used up; day = today's is used up (including too many failed builds, and the server-fixed 50 pages per day) */
function overQuota(u: Used, s: Limits): Over | null {
  const most = theirs(u, s)
  if (most !== null && u.mine >= most) return { which: 'visitor' }
  if (u.all >= Math.min(s.build_daily_limit ?? OWNER_PAGES_DAY, OWNER_PAGES_DAY) || u.allFailed >= FAILED_PER_DAY) return { which: 'day', scope: 'all' }
  return u.mineFailed >= FAILED_PER_VISITOR ? { which: 'day', scope: 'visitor' } : null
}
const QUOTA_WORDS: Record<Which, string> = { visitor: 'Build limit for this person reached', day: "Today's build limit reached", storage: 'Storage for built pages is full, delete some first' }
const quotaError = (o: Over | { which: Which }) => new ApiError(403, 'build_quota', QUOTA_WORDS[o.which], undefined, { ...o })
/** Whether this owner's live pages can hold this many more bytes. except: the page being edited, its old copy does not count. Call inside the transaction that locks the owner's row for today */
async function roomFor(c: pg.PoolClient, owner: string, bytes: number, except: string | null): Promise<void> {
  const r = await one<{ n: string; bytes: string | null }>(
    c,
    "SELECT count(*) AS n, sum(bytes) AS bytes FROM made_pages WHERE owner_account = $1 AND state = 'live' AND id IS DISTINCT FROM $2",
    [owner, except],
  )
  if (Number(r?.n ?? 0) >= OWNER_PAGES_MAX || Number(r?.bytes ?? 0) + bytes > OWNER_BYTES_MAX) throw quotaError({ which: 'storage' })
}

/** Claim both rows before locking: the all-visitors row first, then this person's row, the same order as the chat quota (takeTalkQuota in settings.ts) */
async function lockCounters(c: pg.PoolClient, owner: string, visitor: string, day: string): Promise<void> {
  await c.query('INSERT INTO clone_daily (owner_account, day) VALUES ($1, $2) ON CONFLICT DO NOTHING', [owner, day])
  await c.query('SELECT 1 FROM clone_daily WHERE owner_account = $1 AND day = $2 FOR UPDATE', [owner, day])
  await c.query('INSERT INTO clone_counters (owner_account, visitor_account, day) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [
    owner,
    visitor,
    day,
  ])
  await c.query('SELECT 1 FROM clone_counters WHERE owner_account = $1 AND visitor_account = $2 AND day = $3 FOR UPDATE', [owner, visitor, day])
}
const count = async (c: pg.PoolClient, owner: string, visitor: string, day: string, built: number, failed: number) => {
  await c.query('UPDATE clone_daily SET builds = builds + $3, failed_builds = failed_builds + $4 WHERE owner_account = $1 AND day = $2', [
    owner,
    day,
    built,
    failed,
  ])
  await c.query(
    'UPDATE clone_counters SET builds_total = builds_total + $4, failed_builds = failed_builds + $5 WHERE owner_account = $1 AND visitor_account = $2 AND day = $3',
    [owner, visitor, day, built, failed],
  )
}

export interface Published {
  page_id: string
  page_kind: PageKind
  url: string
  title: string
  expires_ms: number
  /** How many more builds this person can have; null = unlimited */
  builds_left: number | null
}
async function published(ctx: Ctx, p: PageRow): Promise<Published> {
  return {
    page_id: p.id,
    page_kind: p.kind,
    url: pageUrl(ctx, p.slug),
    title: p.title,
    expires_ms: Number(p.expires_ms),
    builds_left: p.visitor_account ? await buildsLeft(ctx, p.owner_account, p.visitor_account) : null,
  }
}
/** How many more builds this person can still get from the clone (e.g. "you can still ask me for 2 more"): null if the owner set no limit */
export async function buildsLeft(ctx: Ctx, owner: string, visitor: string): Promise<number | null> {
  const s = await cloneState(ctx, owner)
  if (!s || s.build_per_visitor === null) return null
  const u = await used(ctx.db, owner, visitor, utcDay(ctx.now()))
  return Math.max(0, theirs(u, s)! - u.mine)
}

/**
 * Owner approves: allow this person one more build individually (16.18 item 47). Adds one on top of how many they have already built; the owner's "total per person" and everyone else's stay unchanged.
 * Approving the same thing again (client_id) does not give an extra one. The daily total still applies. Returns how many they can still build (null = unlimited).
 */
export async function allowOneMore(
  ctx: Ctx,
  actor: { account_id: string; device_id: string },
  m: { visitor_account: string; client_id: string },
): Promise<{ builds_left: number | null }> {
  const owner = actor.account_id
  const visitor = m.visitor_account
  const s = await cloneState(ctx, owner)
  if (!s?.awake || s.home_device_id !== actor.device_id) throw new ApiError(409, 'not_home', 'The clone does not live on this computer')
  if (!(await canMakeFor(ctx, owner, visitor))) throw new ApiError(404, 'unreachable', 'Not chatting with this person')
  if (s.build_per_visitor !== null) {
    const day = utcDay(ctx.now())
    await inTx(ctx, async (c) => {
      await lockCounters(c, owner, visitor, day)
      const u = await used(c, owner, visitor, day)
      const next = Math.max(u.mine, theirs(u, s)!) + 1
      await c.query(
        `INSERT INTO clone_build_allowed (owner_account, visitor_account, allowed, client_id, updated_ms) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (owner_account, visitor_account) DO UPDATE SET allowed = $3, client_id = $4, updated_ms = $5
           WHERE clone_build_allowed.client_id <> $4`,
        [owner, visitor, next, m.client_id, ctx.now()],
      )
    })
  }
  return { builds_left: await buildsLeft(ctx, owner, visitor) }
}

export async function publishPage(ctx: Ctx, actor: { account_id: string; device_id: string }, m: PublishInput): Promise<Published> {
  const owner = actor.account_id
  const store = pageStore(ctx)
  const policy = await clonePolicy(ctx, true)
  if (!store || policy.build === 'off') throw new ApiError(403, 'builds_off', 'Building on the spot is off')
  const s = await cloneState(ctx, owner)
  if (!s?.awake || s.home_device_id !== actor.device_id) throw new ApiError(409, 'not_home', 'The clone does not live on this computer')
  if (!s.online) throw new ApiError(409, 'offline', 'The clone is offline')
  if (!(PAGE_KINDS as readonly string[]).includes(m.kind)) throw bad('kind must be game, page or intro')
  const kind = m.kind as PageKind
  if (!s.builds_enabled_kinds.split(',').includes(kind)) throw new ApiError(403, 'builds_off', 'The owner has not allowed the clone to build this kind')
  const visitor = m.visitor_account
  if (!(await canMakeFor(ctx, owner, visitor))) throw new ApiError(404, 'unreachable', 'Not chatting with this person')
  if (m.shot_jpeg_b64 !== undefined) {
    if (!canonicalB64(m.shot_jpeg_b64) || !looksLikeJpeg(m.shot_jpeg_b64)) throw bad('shot_jpeg_b64 must be a JPEG image')
    if (Buffer.byteLength(m.shot_jpeg_b64, 'base64') > SHOT_MAX) throw bad('shot_jpeg_b64 is too large')
  }

  // Resend after a dropped connection: the previous attempt already succeeded, return the same result
  if (m.client_id) {
    const done = await one<PageRow>(ctx.db, 'SELECT * FROM made_pages WHERE owner_account = $1 AND client_id = $2', [owner, m.client_id])
    if (done) return published(ctx, done)
  }
  const now = ctx.now()
  const hour = await rateHit(ctx.db, rateKey(ctx, 'page-pub-h:', owner), PUBLISH_PER_HOUR, HOUR_MS, now)
  if (!hour.allowed) throw new ApiError(429, 'rate_limited', 'Submitting too often, try again shortly', hour.resetSec)

  const old = m.revises
    ? await one<PageRow>(ctx.db, 'SELECT * FROM made_pages WHERE id = $1 AND owner_account = $2', [m.revises, owner])
    : undefined
  if (m.revises) {
    if (!old || old.visitor_account !== visitor) throw notFound('Page to edit not found')
    if (old.kind !== kind) throw conflict('The page to edit is a different kind')
    if (old.state !== 'live' || Number(old.expires_ms) <= now) throw conflict('The page to edit has been taken down')
    if (old.held_ms !== null) throw conflict('This page was reported, wait until we have reviewed it before editing')
    if (old.rev >= REVISE_MAX) throw quotaError({ which: 'visitor' })
  }
  const day = utcDay(now)
  const full = old ? null : overQuota(await used(ctx.db, owner, visitor, day), s)
  if (full) throw quotaError(full)
  if (policy.build === 'screenshot_only' && !m.shot_jpeg_b64) throw new ApiError(409, 'shot_required', 'Only screenshots are shown now, include a screenshot')

  const problems = await checkerOf(ctx).check(m.title, m.html, m.visitor_name)
  if (problems.length > 0) {
    if (m.failed_attempts > 0)
      await inTx(ctx, async (c) => {
        await lockCounters(c, owner, visitor, day)
        await count(c, owner, visitor, day, 0, m.failed_attempts)
      })
    throw new ApiError(422, 'page_check_failed', problems.map((p) => p.say).join('；'), undefined, {
      reasons: problems.map((p) => p.reason),
      details: problems,
    })
  }

  const shot = m.shot_jpeg_b64 ? Buffer.from(m.shot_jpeg_b64, 'base64') : null
  const id = old?.id ?? randomId('pg')
  const slug = old?.slug ?? random32()
  const file = random32()
  const sign = await signer(ctx, owner)
  const page = await shell(ctx, id, m.title, sign, { html: m.html })
  const bytes = page.length + (shot?.length ?? 0)
  if (!(await store.room(bytes, (webOf(ctx).filesMinFreeMb ?? FILES_MIN_FREE_MB_DEFAULT) * 1024 * 1024)))
    throw new ApiError(422, 'limit_reached', 'Server storage is nearly full, try again later')
  // They have another page that was reported and awaits review: newly built and edited pages also get screenshot only
  const waits = await one(
    ctx.db,
    "SELECT 1 AS x FROM made_pages WHERE owner_account = $1 AND held_ms > $2 AND state <> 'taken_down' AND id IS DISTINCT FROM $3 LIMIT 1",
    [owner, now - HELD_SHADOW_MS, old?.id ?? null],
  )
  const view = policy.build === 'on' && !waits ? 'page' : 'shot'
  const keys = [pageKey(file), shotKey(file), ...(old || store.serves ? [] : [outKey(slug)])]
  const undo = () => Promise.all(keys.map((k) => store.del(k).catch(() => {})))
  /** Store first, then touch the database: the transaction below locks the owner's row for today (chat uses it too) and this page's row, so it must not hold locks while waiting on storage */
  try {
    await Promise.all([
      store.put(pageKey(file), page, HTML, 'live'),
      shot && store.put(shotKey(file), shot, 'image/jpeg', 'live'),
      // New page: the public copy is stored first too, nobody knows the URL yet. An edited page's copy is stored after the swap (sync)
      !old &&
        !store.serves &&
        store.put(outKey(slug), view === 'page' ? page : await shell(ctx, id, m.title, sign, { jpegB64: m.shot_jpeg_b64 ?? null }), HTML, 'live'),
    ])
  } catch (e) {
    await undo()
    ctx.warn?.(`clone page ${id} was not stored: ${(e as Error)?.name === 'Error' ? (e as Error).message.slice(0, 80) : (e as Error)?.name}`)
    throw new ApiError(503, 'internal', 'Page was not stored, try again shortly')
  }
  let row: PageRow
  const trash: string[] = []
  try {
    row = await inTx(ctx, async (c) => {
      await lockCounters(c, owner, visitor, day)
      await roomFor(c, owner, bytes, old?.id ?? null)
      if (!old) {
        const over = overQuota(await used(c, owner, visitor, day), s)
        if (over) throw quotaError(over)
        await count(c, owner, visitor, day, 1, m.failed_attempts)
        return (await one<PageRow>(
          c,
          `INSERT INTO made_pages (id, slug, owner_account, visitor_account, kind, title, client_id, file, bytes, view, has_shot, created_ms, updated_ms, expires_ms)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12, $13) RETURNING *`,
          [id, slug, owner, visitor, kind, m.title, m.client_id ?? null, file, bytes, view, shot !== null, now, now + PAGE_KEEP_MS],
        ))!
      }
      // Swap: while it was being stored it may have been deleted, taken down, reported or edited again; check everything once more here
      const cur = await one<PageRow>(c, 'SELECT * FROM made_pages WHERE id = $1 FOR UPDATE', [id])
      if (cur?.state !== 'live') throw conflict('The page to edit has been taken down')
      if (cur.held_ms !== null) throw conflict('This page was reported, wait until we have reviewed it before editing')
      if (cur.rev >= REVISE_MAX) throw quotaError({ which: 'visitor' })
      if (m.failed_attempts > 0) await count(c, owner, visitor, day, 0, m.failed_attempts)
      trash.push(...(await throwAway(ctx, c, cur)))
      return (await one<PageRow>(
        c,
        `UPDATE made_pages SET title = $2, rev = rev + 1, client_id = $3, file = $4, bytes = $5, has_shot = $6, updated_ms = $7, expires_ms = $8,
           ver = ver + 1, synced = false, next_ms = 0, tries = 0 WHERE id = $1 RETURNING *`,
        [id, m.title, m.client_id ?? null, file, bytes, shot !== null, now, now + PAGE_KEEP_MS],
      ))!
    })
  } catch (e) {
    await undo()
    // The same client_id arrived twice at once: the later one returns the page the first created
    if (m.client_id && (e as { code?: string }).code === '23505') {
      const done = await one<PageRow>(ctx.db, 'SELECT * FROM made_pages WHERE owner_account = $1 AND client_id = $2', [owner, m.client_id])
      if (done) return published(ctx, done)
    }
    throw e
  }
  if (old) {
    // The public copy is written from the new data; a failed write is retried on a schedule (for a minute or two the old version is still visible)
    await sync(ctx, id)
    await emptyTrash(ctx, trash)
  }
  return published(ctx, row)
}

// ---------------------------------------------------------------- public copy

/**
 * Whether this page was built or edited during the period "the owner has another page that was reported and awaits review" (m is its row, $1 is now minus HELD_SHADOW_MS).
 * If the owner deletes the reported page themself it still counts as waiting; once we take it down or clear it, it no longer does.
 */
const SHADOWED = `EXISTS (SELECT 1 FROM made_pages h WHERE h.owner_account = m.owner_account AND h.id <> m.id AND h.held_ms IS NOT NULL
  AND h.state <> 'taken_down' AND h.held_ms > $1 AND m.updated_ms >= h.held_ms)`
type Shown = Pick<PageRow, 'state' | 'held_ms'> & { shadowed: boolean }
/** Fetch a page together with whether it should be screenshot-only */
const shownRow = (ctx: Ctx, by: 'id' | 'slug', v: string) =>
  one<PageRow & { shadowed: boolean }>(ctx.db, `SELECT m.*, ${SHADOWED} AS shadowed FROM made_pages m WHERE m.${by} = $2`, [ctx.now() - HELD_SHADOW_MS, v])

/** What this page should look like from outside: clickable, screenshot only, or taken down */
const wanted = (policy: ClonePolicy, p: Shown): 'page' | 'shot' | GoneWhy =>
  p.state !== 'live' ? p.state : policy.build === 'on' && p.held_ms === null && !p.shadowed ? 'page' : 'shot'

/** Produce the whole page as it should be. If the screenshot cannot be fetched, treat it as missing: during an emergency stop it is better to write "this page cannot be opened now" than to leave a clickable one */
async function bodyOf(ctx: Ctx, store: PageStore, p: PageRow, as: ReturnType<typeof wanted>): Promise<Buffer> {
  if (as === 'page') {
    const b = await store.get(pageKey(p.file))
    if (b) return b
  }
  if (as === 'page' || as === 'shot') {
    const shot = p.has_shot ? await store.get(shotKey(p.file)).catch(() => null) : null
    return shell(ctx, p.id, p.title, await signer(ctx, p.owner_account), { jpegB64: shot?.toString('base64') ?? null })
  }
  return Buffer.from(renderGone(as, await ownerOf(ctx, p.owner_account)), 'utf8')
}

/** This version's file is no longer needed: record it in the delete list (in the same transaction as the row update), returns where it is */
async function throwAway(ctx: Ctx, c: Ctx['db'] | pg.PoolClient, p: Pick<PageRow, 'file' | 'slug'>, all = false): Promise<string[]> {
  const keys = [pageKey(p.file), shotKey(p.file), ...(all ? [outKey(p.slug)] : [])]
  await c.query('INSERT INTO made_page_trash (key, created_ms) SELECT k, $2 FROM unnest($1::text[]) k ON CONFLICT DO NOTHING', [keys, ctx.now()])
  return keys
}
/** When to try again after a failed write: starts at one minute, doubles each time, at most one hour. Pages that urgently need switching to a screenshot wait at most one minute */
const later = (now: number, tries: number, urgent = false) => now + (urgent ? 60_000 : Math.min(60_000 * 2 ** Math.min(tries, 8), HOUR_MS))

const lines = new WeakMap<Ctx, Map<string, Promise<unknown>>>()
/**
 * Write the public copy into the state the database says. One page at a time; if the database changed meanwhile (different ver), write again, so what remains is always the latest.
 * Returns false if the write failed (remembered, retried on a schedule). The local directory renders on demand and only needs to delete unneeded files.
 */
export function sync(ctx: Ctx, id: string): Promise<boolean> {
  let m = lines.get(ctx)
  if (!m) lines.set(ctx, (m = new Map()))
  const turn = (m.get(id) ?? Promise.resolve()).then(() => syncOne(ctx, id))
  const held = turn.catch(() => false)
  m.set(id, held)
  void held.then(() => m.get(id) === held && m.delete(id))
  return turn
}
async function syncOne(ctx: Ctx, id: string): Promise<boolean> {
  const store = pageStore(ctx)
  if (!store) return false
  for (let i = 0; i < 5; i++) {
    const p = await shownRow(ctx, 'id', id)
    if (!p) return false
    const as = wanted(await readPolicy(ctx), p)
    const gone = as !== 'page' && as !== 'shot'
    if (p.synced && (gone || p.view === as)) return true
    try {
      if (!store.serves) await store.put(outKey(p.slug), await bodyOf(ctx, store, p, as), HTML, gone ? 'gone' : 'live')
      if (gone) await Promise.all([store.del(pageKey(p.file)), store.del(shotKey(p.file))])
    } catch {
      await q(ctx.db, 'UPDATE made_pages SET tries = tries + 1, next_ms = $2 WHERE id = $1', [id, later(ctx.now(), p.tries, as === 'shot')])
      ctx.warn?.(`clone page ${id} was not swapped in, will retry on schedule`)
      return false
    }
    const done = await q(
      ctx.db,
      `UPDATE made_pages SET synced = true, tries = 0, next_ms = 0${gone ? ', has_shot = false, bytes = 0' : ', view = $3'} WHERE id = $1 AND ver = $2 RETURNING 1 AS x`,
      gone ? [id, p.ver] : [id, p.ver, as],
    )
    if (done.length > 0) return true
  }
  return false
}

// ---------------------------------------------------------------- take down

const CHANGED = 'ver = ver + 1, synced = false, next_ms = 0, tries = 0'
async function close(ctx: Ctx, id: string, state: GoneWhy): Promise<boolean> {
  const rows = await q(
    ctx.db,
    `UPDATE made_pages SET state = $2, updated_ms = $3, ${CHANGED} WHERE id = $1 AND (state = 'live' OR ($2 = 'taken_down' AND state <> 'taken_down')) RETURNING 1 AS x`,
    [id, state, ctx.now()],
  )
  if (rows.length === 0) return false
  await sync(ctx, id)
  return true
}

/** We take a page down (admin console A6 calls it with the number from the report email). Returns false if there is no such page; taking down an already taken-down page still returns true. Expired and deleted pages can also be changed to taken down */
export async function takeDownPage(ctx: Ctx, id: string): Promise<boolean> {
  if (!(await one(ctx.db, 'SELECT 1 AS x FROM made_pages WHERE id = $1', [id]))) return false
  await close(ctx, id, 'taken_down')
  return true
}
/** The same version was reported by several different accounts (reports/routes.ts): switch to screenshot-only until someone reviews it. Does nothing, returning false, if already switched or if this version was reviewed and cleared */
export async function holdPage(ctx: Ctx, id: string, rev: number): Promise<boolean> {
  const rows = await q(
    ctx.db,
    `UPDATE made_pages SET held_ms = $2, ${CHANGED} WHERE id = $1 AND state = 'live' AND rev = $3 AND held_ms IS NULL AND cleared_rev < rev RETURNING 1 AS x`,
    [id, ctx.now(), rev],
  )
  if (rows.length === 0) return false
  await sync(ctx, id)
  return true
}
/** Reviewed and fine, release (called by admin console A6): the clickable version is restored; this version is not switched automatically on later reports, and edited versions count again. Returns false if there is no such page */
export async function releasePage(ctx: Ctx, id: string): Promise<boolean> {
  const rows = await q(ctx.db, `UPDATE made_pages SET held_ms = NULL, cleared_rev = rev, ${CHANGED} WHERE id = $1 RETURNING 1 AS x`, [id])
  if (rows.length === 0) return false
  await sync(ctx, id)
  return true
}

/** Account deletion, in the same transaction as deleting the account (15.6): everything my clone built is deleted; intro pages written for me are deleted too; games and pages other people's clones built for me are theirs and stay until they expire. Files are deleted after commit */
export async function trashAccountPages(ctx: Ctx, c: pg.PoolClient, account: string): Promise<string[]> {
  const rows = await q<PageRow>(c, "DELETE FROM made_pages WHERE owner_account = $1 OR (visitor_account = $1 AND kind = 'intro') RETURNING *", [account])
  const out: string[] = []
  for (const r of rows) out.push(...(await throwAway(ctx, c, r, true)))
  return out
}
/** A visitor deleted their conversation with this owner: the intro page the clone wrote for them is deleted with it (the delete button is in that conversation); other built things stay until they expire. Files are deleted after commit */
export async function trashIntroPages(ctx: Ctx, c: pg.PoolClient, owner: string, visitor: string): Promise<string[]> {
  const rows = await q<PageRow>(c, "DELETE FROM made_pages WHERE owner_account = $1 AND visitor_account = $2 AND kind = 'intro' RETURNING *", [owner, visitor])
  const out: string[] = []
  for (const r of rows) out.push(...(await throwAway(ctx, c, r, true)))
  return out
}
/** Delete unneeded files; only deletes these (regardless of whether it is time to retry) */
export async function emptyTrash(ctx: Ctx, only?: string[]): Promise<number> {
  const store = pageStore(ctx)
  if (!store || only?.length === 0) return 0
  const rows = await q<{ key: string; tries: number }>(
    ctx.db,
    only
      ? 'SELECT key, tries FROM made_page_trash WHERE key = ANY ($1)'
      : 'SELECT key, tries FROM made_page_trash WHERE next_ms <= $1 ORDER BY next_ms LIMIT 500',
    [only ?? ctx.now()],
  )
  let n = 0
  await each(rows, async (r) => {
    try {
      await store.del(r.key)
      await q(ctx.db, 'DELETE FROM made_page_trash WHERE key = $1', [r.key])
      n++
    } catch {
      await q(ctx.db, 'UPDATE made_page_trash SET tries = tries + 1, next_ms = $2 WHERE key = $1', [r.key, later(ctx.now(), r.tries)])
    }
  })
  if (n < rows.length) ctx.warn?.(`clone pages: ${rows.length - n} unneeded files were not deleted, will retry on schedule`)
  return n
}

/** How many run at once: during an emergency stop thousands of pages still switch quickly, and one stuck page does not block others */
async function each<T>(list: T[], f: (x: T) => Promise<unknown>): Promise<void> {
  const rest = [...list]
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let x = rest.shift(); x !== undefined; x = rest.shift()) await f(x)
    }),
  )
}
/** A round runs at most this long (real time), the rest continues next round */
const TICK_MAX_MS = 4 * 60_000

const homePut = new WeakSet<PageStore>()
const ticking = new WeakMap<Ctx, Promise<void>>()
/**
 * Once a minute, and immediately when the master switch changes (webTick in web/sweep.ts): expire pages, take down those of disabled owners, and reconcile the public copy with the database.
 * When the master switch is not on (screenshots only, or off), every clickable page is switched to a screenshot; when it is flipped back they are switched back to clickable. If the previous round has not finished, wait for it; rounds do not overlap.
 */
export function tickPages(ctx: Ctx): Promise<void> {
  const now = ticking.get(ctx)
  if (now) return now
  const p = tick(ctx).finally(() => ticking.delete(ctx))
  ticking.set(ctx, p)
  return p
}
async function tick(ctx: Ctx): Promise<void> {
  const store = pageStore(ctx)
  if (!store) return
  const now = ctx.now()
  // Mistyped URL or fully deleted: the CDN uses this page to stand in
  if (!store.serves && !homePut.has(store)) {
    await store.put('gone', Buffer.from(renderGone('expired', null), 'utf8'), HTML, 'gone').then(
      () => homePut.add(store),
      () => ctx.warn?.('page bucket is not writable'),
    )
  }
  await q(ctx.db, `UPDATE made_pages SET state = 'expired', updated_ms = $1, ${CHANGED} WHERE state = 'live' AND expires_ms <= $1`, [now])
  await q(
    ctx.db,
    `UPDATE made_pages p SET state = 'taken_down', updated_ms = $1, ${CHANGED}
     FROM accounts a WHERE a.id = p.owner_account AND a.status <> 'active' AND p.state = 'live'`,
    [now],
  )
  const began = Date.now()
  const seen = new Set<string>()
  while (Date.now() - began < TICK_MAX_MS) {
    const on = (await readPolicy(ctx)).build === 'on'
    const due = (
      await q<{ id: string }>(
        ctx.db,
        `SELECT m.id FROM made_pages m WHERE m.next_ms <= $2
           AND (NOT m.synced OR (m.state = 'live' AND m.view <> CASE WHEN $3 AND m.held_ms IS NULL AND NOT ${SHADOWED} THEN 'page' ELSE 'shot' END))
         ORDER BY m.next_ms, m.id LIMIT 200`,
        [now - HELD_SHADOW_MS, now, on],
      )
    ).filter((r) => !seen.has(r.id))
    if (due.length === 0) break
    for (const r of due) seen.add(r.id)
    await each(due, (r) => sync(ctx, r.id).catch(() => false))
  }
  await emptyTrash(ctx)
}

/** Follows the site-wide scheduled cleanup: pages taken down for a full year are deleted entirely; old unregistered files in the directory (stored but never swapped in, and not deleted either) */
export async function sweepPages(ctx: Ctx): Promise<void> {
  const now = ctx.now()
  const old = await q<PageRow>(ctx.db, "DELETE FROM made_pages WHERE state <> 'live' AND synced AND updated_ms <= $1 RETURNING *", [now - GONE_KEEP_MS])
  for (const r of old) await throwAway(ctx, ctx.db, r, true)
  const store = pageStore(ctx)
  if (!store) return
  // File times are real time, not the test clock
  const stray = await store.strays(Date.now() - HOUR_MS)
  if (stray.length === 0) return
  const files = [...new Set(stray.map((k) => k.slice(2)))]
  const known = new Set((await q<{ file: string }>(ctx.db, 'SELECT file FROM made_pages WHERE file = ANY ($1)', [files])).map((r) => r.file))
  for (const k of stray) if (!known.has(k.slice(2))) await store.del(k).catch(() => {})
}

// ---------------------------------------------------------------- for other places

/** The "it's built" card (web/threads.ts): only if the page was built by this owner for this visitor and is still live; the name, URL and expiry are filled in by the server */
export async function cardPage(ctx: Ctx, owner: string, visitor: string, id: string): Promise<Published> {
  const p = await one<PageRow>(
    ctx.db,
    "SELECT * FROM made_pages WHERE id = $1 AND owner_account = $2 AND visitor_account = $3 AND state = 'live'",
    [id, owner, visitor],
  )
  if (!p || !pageStore(ctx)) throw notFound('Page not found')
  return published(ctx, p)
}
/** Whether these pages are still live (used by the web card to change appearance): id → live / expired / deleted / taken_down; pages that are gone entirely are not included */
export async function pageStates(ctx: Ctx, ids: string[]): Promise<Map<string, State>> {
  if (ids.length === 0) return new Map()
  const rows = await q<{ id: string; state: State; expires_ms: string }>(ctx.db, 'SELECT id, state, expires_ms FROM made_pages WHERE id = ANY ($1)', [ids])
  return new Map(rows.map((r) => [r.id, shownState(ctx, r)]))
}
/** reported: this page was reported; other_reported: their other page awaits review; paused: we stopped on-the-spot building entirely */
const shown = (policy: ClonePolicy, p: Shown) => {
  const view = wanted(policy, p) === 'page' ? 'page' : 'shot'
  return { view, shot_why: view === 'page' ? null : p.held_ms !== null ? 'reported' : p.shadowed ? 'other_reported' : 'paused' }
}
const shownState = (ctx: Ctx, p: Pick<PageRow, 'state' | 'expires_ms'>): State =>
  p.state === 'live' && Number(p.expires_ms) <= ctx.now() ? 'expired' : p.state
/** For reporting */
export const pageById = (ctx: Ctx, id: string) => one<PageRow>(ctx.db, 'SELECT * FROM made_pages WHERE id = $1', [id])

// ---------------------------------------------------------------- endpoints

/** Public: how many opens per minute per visitor address (same tier as the card data) */
const PUBLIC_PER_MIN = 120

export function registerPageRoutes(app: FastifyInstance, ctx: Ctx): void {
  const idOf = (req: FastifyRequest) => (req.params as { id: string }).id
  const publicHit = async (req: FastifyRequest) => {
    const r = await rateHit(ctx.db, `ip-web:${ctx.clientIp(req)}`, PUBLIC_PER_MIN, 60_000, ctx.now())
    if (!r.allowed) throw new ApiError(429, 'rate_limited', 'Too many requests', r.resetSec)
  }

  app.post('/v1/clone/pages', { bodyLimit: PAGE_BODY_LIMIT }, async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    if (actor.device.kind !== 'pc') throw forbidden('Only a computer can submit pages')
    checkInput(req)
    await requireTerms(ctx, actor.account_id)
    const b = req.body as PublishInput
    return reply.code(201).send(await publishPage(ctx, actor, { ...b, title: b.title.trim() }))
  })

  // The owner tapped "let it build" on the phone: the clone's home computer adds one more build individually for this person
  app.post('/v1/clone/builds/allow', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    if (actor.device.kind !== 'pc') throw forbidden('Only a computer can grant one more build')
    checkInput(req)
    await requireTerms(ctx, actor.account_id)
    return reply.code(200).send(await allowOneMore(ctx, actor, req.body as { visitor_account: string; client_id: string }))
  })

  // "Built things": any of the owner's devices. Expired ones are listed too (marked as taken down), and deleted or taken-down ones are listed for a year, so people can see why they are gone
  app.get('/v1/clone/pages', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const rows = await q<PageRow & { visitor_name: string | null; shadowed: boolean }>(
      ctx.db,
      `SELECT m.*, p.display_name AS visitor_name, ${SHADOWED} AS shadowed FROM made_pages m LEFT JOIN public_profiles p ON p.account_id = m.visitor_account
       WHERE m.owner_account = $2 ORDER BY m.created_ms DESC, m.id LIMIT 200`,
      [ctx.now() - HELD_SHADOW_MS, actor.account_id],
    )
    const on = pageStore(ctx) !== null
    const policy = await clonePolicy(ctx)
    return reply.code(200).send({
      items: rows.map((p) => {
        const state = shownState(ctx, p)
        return {
          page_id: p.id,
          kind: p.kind,
          title: p.title,
          url: on && state === 'live' ? pageUrl(ctx, p.slug) : null,
          state,
          // What is publicly seen now; for screenshot-only ones, say why: someone reported it and we switched first, or we stopped on-the-spot building entirely
          ...(state === 'live' ? shown(policy, p) : {}),
          visitor_account: p.visitor_account,
          visitor_name: p.visitor_name,
          rev: p.rev,
          created_ms: Number(p.created_ms),
          expires_ms: Number(p.expires_ms),
        }
      }),
    })
  })
  app.delete('/v1/clone/pages/:id', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const p = await pageById(ctx, idOf(req))
    // The owner deletes what their clone built; a contact deletes their own intro page in the app (CC-032, same rule as on the web)
    const mine = p?.owner_account === actor.account_id
    if (!p || !(mine || p.visitor_account === actor.account_id)) throw notFound()
    if (!mine && p.kind !== 'intro') throw forbidden('Only your own intro page can be deleted by you')
    await close(ctx, p.id, 'deleted')
    return reply.code(204).send()
  })

  // Needed by the report page and by deleting your own page: its title and whose clone built it. Deleted, taken-down and expired pages are the same as never existing (looking up by number reveals no title). Signed in and it is your own intro page: can_delete is true
  app.get('/w/api/pages/:id', async (req, reply) => {
    checkInput(req)
    requireWebOn(ctx)
    await publicHit(req)
    const p = await pageById(ctx, idOf(req))
    const state = p && shownState(ctx, p)
    if (!p || state !== 'live') throw notFound()
    const owner = await ownerOf(ctx, p.owner_account)
    const me = await maybeWebActor(ctx, req)
    return reply
      .code(200)
      .header('Cache-Control', 'no-store')
      .send({
        page_id: p.id,
        title: p.title,
        kind: p.kind,
        state,
        owner_name: owner?.name ?? null,
        chat_url: owner?.chatUrl ?? null,
        can_delete: p.kind === 'intro' && me !== null && me.account_id === p.visitor_account,
      })
  })
  app.delete('/w/api/pages/:id', async (req, reply) => {
    const me = await webActor(ctx, req, true)
    checkInput(req)
    const p = await pageById(ctx, idOf(req))
    if (!p || p.visitor_account !== me.account_id) throw notFound()
    if (p.kind !== 'intro') throw forbidden('Only your own intro page can be deleted by you')
    await close(ctx, p.id, 'deleted')
    return reply.code(204).send()
  })

  app.addHook('onClose', () => checkers.get(ctx)?.close())

  // ---------- self-hosted, stored in a local directory: the account service serves it on that separate domain ----------
  const own = ctx.config.clone?.pages && madePagesReady(ctx) ? new URL(ctx.config.clone.pages.origin).host : null
  const onPagesHost = (req: FastifyRequest) => own !== null && req.headers.host?.toLowerCase() === own
  // That domain serves pages only, no endpoints at all
  app.addHook('onRequest', async (req) => {
    if (onPagesHost(req) && !req.url.startsWith('/p/')) throw notFound('Endpoint not found')
  })
  const sendPage = (reply: FastifyReply, status: number, body: string | Buffer) => {
    for (const [k, v] of Object.entries(shellHeaders(webOrigin(ctx)))) reply.header(k, v)
    return reply.code(status).header('Content-Type', HTML).header('Cache-Control', PAGE_CACHE).send(body)
  }
  app.get('/p/:slug', async (req, reply) => {
    checkInput(req)
    const store = pageStore(ctx)
    if (!onPagesHost(req) || !store?.serves) throw notFound('Endpoint not found')
    const { slug } = req.params as { slug: string }
    const p = SLUG.test(slug) ? await shownRow(ctx, 'slug', slug) : undefined
    if (!p) return sendPage(reply, 404, renderGone('expired', null))
    const state = shownState(ctx, p)
    // Serve on demand: once the master switch flips or a report arrives, the next open shows the screenshot
    const body = await bodyOf(ctx, store, p, wanted(await clonePolicy(ctx), { ...p, state }))
    return sendPage(reply, state === 'live' ? 200 : 410, body)
  })
}
