// Admin: handle reports about pages made by the clone and public names (clone and contacts A6, architecture-people 13.4, api-admin.md 5.9).
// Only two things: take a page down by id (when reported by several people, one that was replaced by a screenshot can be released), and disable or restore a public name. There is no report list: reports are read in the admin mailbox.
// The reason can only be picked from a few options, no free text: the audit log is append only and survives account deletion, so free text could carry who is who
// (the privacy policy says admin-written notes are not kept after deletion, delete-admin-note.test.ts). By the same logic the log holds no public name, only the account id.
import type { FastifyInstance } from 'fastify'
import { nameKey } from '../clone/names.ts'
import { pageById, type PageRow, pageStates, pageUrl, releasePage, takeDownPage } from '../clone/pages.ts'
import { madePagesReady, readPolicy } from '../clone/policy.ts'
import type { Ctx } from '../context.ts'
import { type Db, one } from '../db.ts'
import { conflict, notFound } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { webOrigin } from '../web/config.ts'
import { type AdminAction, writeAudit } from './audit.ts'
import { requireAdmin } from './session.ts'

const iso = (ms: number | string | null | undefined) => (ms == null ? null : new Date(Number(ms)).toISOString())
const noPage = () => notFound('No such page')

interface LastAction {
  admin_name: string
  action: string
  at_ms: string
  reason: string | null
}
/** Who acted last and why: looked up in the audit log, not stored separately */
const lastAction = (db: Db, accountId: string, actions: AdminAction[], pageId: string | null = null) =>
  one<LastAction>(
    db,
    `SELECT admin_name, action, at_ms, detail->>'reason' AS reason FROM admin_audit
      WHERE account_id = $1 AND action = ANY($2) AND ($3::text IS NULL OR detail->>'page_id' = $3)
      ORDER BY id DESC LIMIT 1`,
    [accountId, actions, pageId],
  )

/** The public-name row in account details; null if never claimed */
export async function publicNameOf(ctx: Ctx, accountId: string) {
  const n = await one<{ name: string; disabled_ms: string | null }>(
    ctx.db,
    // A person can have up to 3 names: this only reports the one currently in use
    'SELECT name, disabled_ms FROM public_names WHERE account_id = $1 AND old_ms IS NULL',
    [accountId],
  )
  if (!n) return null
  const last = n.disabled_ms === null ? undefined : await lastAction(ctx.db, accountId, ['public_name.disabled'])
  const web = webOrigin(ctx)
  return {
    name: n.name,
    url: web ? `${web}/u/${n.name}` : null,
    disabled_at: iso(n.disabled_ms),
    disabled_by: last?.admin_name ?? null,
    disabled_reason: last?.reason ?? null,
  }
}

async function pageView(ctx: Ctx, p: PageRow) {
  // Past the deadline but the scheduled round has not run yet: report it as expired anyway
  const state = (await pageStates(ctx, [p.id])).get(p.id) ?? p.state
  const last =
    state === 'taken_down' ? await lastAction(ctx.db, p.owner_account, ['made_page.taken_down'], p.id) : undefined
  return {
    id: p.id,
    title: p.title,
    kind: p.kind,
    rev: p.rev,
    state,
    // Reported by several different accounts: show only the screenshot for now, until we look
    held: state === 'live' && p.held_ms !== null,
    // The master switch is not on: all pages show only the screenshot; releasing this page still leaves the screenshot
    paused: state === 'live' && (await readPolicy(ctx)).build !== 'on',
    // Whether the outside copy has been swapped yet; if not, the scheduled job swaps it again
    synced: p.synced,
    url: madePagesReady(ctx) ? pageUrl(ctx, p.slug) : null,
    owner_account: p.owner_account,
    created_at: iso(p.created_ms),
    expires_at: iso(p.expires_ms),
    taken_down_at: state === 'taken_down' ? iso(p.updated_ms) : null,
    taken_down_by: last?.admin_name ?? null,
    taken_down_reason: last?.reason ?? null,
  }
}

export function registerCloneAdminRoutes(admin: FastifyInstance, ctx: Ctx): void {
  // ---------- Pages made by the clone ----------
  /** A pg_ id, or the string from the URL (both appear in the email) */
  const findPage = async (id: string): Promise<PageRow> => {
    const p = id.startsWith('pg_')
      ? await pageById(ctx, id)
      : await one<PageRow>(ctx.db, 'SELECT * FROM made_pages WHERE slug = $1', [id])
    if (!p) throw noPage()
    return p
  }

  // Whoever can see the URL can open the page made for others, so record who looked
  admin.get('/admin/api/made-pages/:id', async (req) => {
    const s = await requireAdmin(ctx, req)
    checkInput(req)
    const p = await findPage((req.params as { id: string }).id)
    await writeAudit(ctx.db, {
      adminName: s.username,
      action: 'made_page.viewed',
      accountId: p.owner_account,
      detail: { page_id: p.id },
      ip: ctx.clientIp(req),
      at: ctx.now(),
    })
    return pageView(ctx, p)
  })

  // Take down / release: clone/pages.ts handles swapping the page itself; here we only check whether it may be touched and record one entry.
  // Record first, then act: the other way round, if the action succeeds but the record fails, clicking again only says "already taken down" and one entry would be missing.
  const act = (
    path: 'takedown' | 'release',
    action: AdminAction,
    check: (state: string, held: boolean) => void,
    run: (ctx: Ctx, id: string) => Promise<boolean>,
  ) =>
    admin.post(`/admin/api/made-pages/:id/${path}`, async (req) => {
      const s = await requireAdmin(ctx, req)
      checkInput(req)
      const p = await findPage((req.params as { id: string }).id)
      const state = (await pageStates(ctx, [p.id])).get(p.id) ?? p.state
      check(state, p.held_ms !== null)
      await writeAudit(ctx.db, {
        adminName: s.username,
        action,
        accountId: p.owner_account,
        detail: { page_id: p.id, reason: (req.body as { reason: string }).reason },
        ip: ctx.clientIp(req),
        at: ctx.now(),
      })
      if (!(await run(ctx, p.id))) throw noPage()
      return pageView(ctx, await findPage(p.id))
    })
  act(
    'takedown',
    'made_page.taken_down',
    (state) => {
      if (state === 'taken_down') throw conflict('Already taken down')
    },
    takeDownPage,
  )
  act(
    'release',
    'made_page.released',
    (state, held) => {
      if (state !== 'live') throw conflict('This page is already closed')
      if (!held) throw conflict('This page was not replaced by a screenshot, nothing to release')
    },
    releasePage,
  )

  // ---------- Public names ----------
  // Disable: /u/{name} returns 404 as if the name did not exist, and chat and adding by name stop working; the name stays taken and nobody else can claim it (clone/names.ts).
  const turn = (path: 'disable' | 'enable') =>
    admin.post(`/admin/api/public-names/:name/${path}`, async (req) => {
      const s = await requireAdmin(ctx, req)
      checkInput(req)
      const off = path === 'disable'
      const key = nameKey((req.params as { name: string }).name)
      const now = ctx.now()
      const c = await ctx.db.connect()
      let account: string
      try {
        await c.query('BEGIN')
        const n = await one<{ account_id: string | null; disabled_ms: string | null }>(
          c,
          'SELECT account_id, disabled_ms FROM public_names WHERE name_key = $1 FOR UPDATE',
          [key],
        )
        // Account deleted: the name stays taken and cannot be opened anyway, nothing to disable
        if (!n?.account_id) throw notFound('No account uses this name')
        if ((n.disabled_ms !== null) === off) throw conflict(off ? 'Already disabled' : 'Not disabled')
        account = n.account_id
        await c.query('UPDATE public_names SET disabled_ms = $2 WHERE name_key = $1', [key, off ? now : null])
        await writeAudit(c, {
          adminName: s.username,
          action: off ? 'public_name.disabled' : 'public_name.enabled',
          accountId: account,
          detail: { reason: (req.body as { reason: string }).reason },
          ip: ctx.clientIp(req),
          at: now,
        })
        await c.query('COMMIT')
      } catch (e) {
        await c.query('ROLLBACK').catch(() => {})
        throw e
      } finally {
        c.release()
      }
      return publicNameOf(ctx, account)
    })
  turn('disable')
  turn('enable')
}
