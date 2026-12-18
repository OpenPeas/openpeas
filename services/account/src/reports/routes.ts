// Reports: POST /v1/reports.
// Stores one reports row (the reporter's text and the messages they chose to attach are encrypted with the web chat key (web/vault.ts, DATA_KEY if not configured; old data from before a key change can still be read), deleted after 90 days) and sends an e-mail to the admin mailbox for review.
// Does not check whether the new protocol version was accepted: people who have not accepted it can still report. Answers 202 whether or not the reported account still exists.
// On the web (S6b): POST /w/api/reports. Pages made by a clone can be reported without logging in (pages get forwarded and most viewers have no account), rate limited by visitor address;
// things the clone said in the web chat require login, and the lines the reporter attached are taken by the server from that conversation itself, so they cannot be forged. The reported person never learns who reported.
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../context.ts'
import { accountByPublicName } from '../clone/names.ts'
import { HOLD_REPORTERS, holdPage, pageById, type PageRow, pageUrl } from '../clone/pages.ts'
import { madePagesReady } from '../clone/policy.ts'
import { one, q, rateHit } from '../db.ts'
import { ApiError, bad, notFound, unauth } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { renderHeldReportsMail, REPORT_REASONS, type ReportReason, renderReportMail } from '../mail/people-templates.ts'
import {
  DAY_MS,
  HOUR_MS,
  REPORTS_PER_DAY_DEFAULT,
  reportMailTo,
  accountEmail,
  hitDailyHourly,
  peopleActor,
  peopleOf,
} from '../people/common.ts'
import { canonical, keyedHash, randomId } from '../security/crypto.ts'
import { maybeWebActor, requireWebOn, requireWebWrite } from '../web/auth.ts'
import { saidBetween } from '../web/threads.ts'
import { webSeal, webTryOpen } from '../web/vault.ts'

export const REPORT_BODY_LIMIT = 256 * 1024
/** How long reports are kept on the server (no early deletion on account removal, deleted after 90 days) */
export const REPORT_KEEP_MS = 90 * DAY_MS
/** E-mails that failed to send are retried on cleanup; after this long they are no longer retried (they stay in the database until the 90-day deletion) */
export const REPORT_RETRY_MS = 7 * DAY_MS

/** Reports without login: at most this many per visitor address per hour and per day */
export const ANON_PER_HOUR = 10
export const ANON_PER_DAY = 30
/**
  * At most this many separate e-mails per day for the same version of the same page, so it cannot be used to flood the admin mailbox. Only e-mails that were actually sent count (failures do not), and the count restarts when the page changes.
  * The excess is held back and summarized into one e-mail per hour (mailHeldReports), so no report goes unseen.
 */
export const MAILS_PER_PAGE_DAY = 5

/** At most this many separate report e-mails per day (pages, people and messages all count). The excess is merged into one e-mail per hour so no report goes unseen (L2) */
export const MAILS_PER_DAY = 100
/** The same person reporting the same thing counts once within this period: the same id is returned and no e-mail is sent */
export const SAME_REPORT_MS = DAY_MS

/** When the key was changed or revoked, the items that cannot be decrypted get this text and the e-mail is still sent */
const LOST = '(unreadable)'

interface ReportBody {
  target_account: string
  reason: string
  note?: string
  context: { thread?: string; ask_id?: string; page_id?: string; seq?: number }
  attach_messages?: { msg_id: string; text: string; sent_at: string }[]
}
type Attached = NonNullable<ReportBody['attach_messages']>

// Attached messages are the decrypted chat text: keep newlines and tabs, strip other control characters (this item is collected by display in http-input)
const cleanText = (s: string): string => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')

/** Send the report e-mail; on success mark mailed = true. If it cannot be sent only log it (retried on cleanup). */
export async function mailReport(ctx: Ctx, reportId: string): Promise<boolean> {
  const to = reportMailTo(ctx)
  if (!to) return false
  const row = await one<{
    reporter_account: string | null
    reporter_email_enc: string | null
    target_account: string
    reason: ReportReason
    context: string
    note_enc: string | null
    attached_enc: string | null
    created_ms: string
  }>(ctx.db, 'SELECT * FROM reports WHERE id = $1 AND NOT mailed', [reportId])
  if (!row) return false
  try {
    const key = ctx.config.dataKey
    const attached = row.attached_enc ? webTryOpen(ctx, row.attached_enc) : '[]'
    const context = JSON.parse(row.context) as ReportBody['context']
    const page = context.page_id ? await pageById(ctx, context.page_id) : undefined
    const r = renderReportMail({
      report_id: reportId,
      reporter: row.reporter_account
        ? { account_id: row.reporter_account, email: await accountEmail(ctx.db, key, row.reporter_account) }
        : { account_id: null, email: row.reporter_email_enc ? (webTryOpen(ctx, row.reporter_email_enc) ?? LOST) : null },
      target: { account_id: row.target_account, email: await accountEmail(ctx.db, key, row.target_account) },
      reason: row.reason,
      context,
      ...(page
        ? {
            page: {
              title: page.title,
              url: madePagesReady(ctx) ? pageUrl(ctx, page.slug) : null,
              made_for: page.visitor_account,
              state: page.state,
              rev: page.rev,
              held: page.held_ms !== null,
            },
          }
        : {}),
      note: row.note_enc ? (webTryOpen(ctx, row.note_enc) ?? LOST) : null,
      messages: attached === null ? [{ msg_id: '', text: LOST, sent_at: '' }] : JSON.parse(attached),
      at: Number(row.created_ms),
    })
    await ctx.mailer.send({ to, ...r, kind: 'report', lang: 'zh-CN', at: ctx.now() })
    await q(ctx.db, 'UPDATE reports SET mailed = true WHERE id = $1', [reportId])
    return true
  } catch {
    ctx.warn?.(`E-mail for report ${reportId} was not sent, retrying on cleanup`)
    return false
  }
}

/** Store one and send the e-mail (retried by the schedule if it fails). For a reported page: once enough distinct accounts reported the same version, replace it with a screenshot-only view; if too many e-mails are going out, hold them back and summarize the next day */
async function store(
  ctx: Ctx,
  r: {
    reporter: string | null
    email?: string | null
    target: string
    reason: string
    context: ReportBody['context']
    note?: string
    messages: Attached
  },
): Promise<string> {
  const id = randomId('rpt')
  const note = r.note?.trim() || null
  const found = r.context.page_id ? await pageById(ctx, r.context.page_id) : undefined
  const page = found?.owner_account === r.target ? found : undefined
  // Same thing = same person, same place, same page version, same attached lines
  const said = r.messages.map((m) => m.msg_id).sort()
  const key = r.reporter ? keyedHash(ctx.config.dataKey, canonical({ k: 'report', by: r.reporter, target: r.target, context: r.context, rev: page?.rev ?? null, said })) : null
  if (key) {
    const same = await one<{ id: string }>(ctx.db, 'SELECT id FROM reports WHERE same_key = $1 AND created_ms > $2 LIMIT 1', [key, ctx.now() - SAME_REPORT_MS])
    if (same) return same.id
  }
  await q(
    ctx.db,
    `INSERT INTO reports (id, reporter_account, reporter_email_enc, target_account, reason, context, note_enc, attached_enc, page_rev, created_ms, same_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      id,
      r.reporter,
      r.email ? webSeal(ctx, r.email) : null,
      r.target,
      r.reason,
      canonical(r.context),
      note ? webSeal(ctx, note) : null,
      r.messages.length ? webSeal(ctx, JSON.stringify(r.messages)) : null,
      page?.rev ?? null,
      ctx.now(),
      key,
    ],
  )
  // The one that reaches enough distinct accounts and has just replaced the page is always sent separately; for the others, check how many were sent for this page today
  const how = page ? await pageReported(ctx, page) : 'mail'
  if (how === 'hold' || (how === 'mail' && (await mailsToday(ctx)) >= MAILS_PER_DAY)) {
    await q(ctx.db, 'UPDATE reports SET held = true WHERE id = $1', [id])
    return id
  }
  await mailReport(ctx, id)
  return id
}
/** Whether this one gets its own e-mail. Once enough distinct accounts reported, the page is first replaced with a screenshot-only view, and this one is always sent */
async function pageReported(ctx: Ctx, page: PageRow): Promise<'must' | 'mail' | 'hold'> {
  const r = await one<{ people: string; mails: string }>(
    ctx.db,
    `SELECT count(DISTINCT reporter_account) AS people, count(*) FILTER (WHERE mailed AND NOT held AND created_ms > $3) AS mails
     FROM reports WHERE context = $1 AND page_rev = $2`,
    [canonical({ page_id: page.id }), page.rev, ctx.now() - DAY_MS],
  )
  if (Number(r?.people ?? 0) >= HOLD_REPORTERS && (await holdPage(ctx, page.id, page.rev))) return 'must'
  return Number(r?.mails ?? 0) < MAILS_PER_PAGE_DAY ? 'mail' : 'hold'
}

/** How many were sent separately in the last 24 hours */
async function mailsToday(ctx: Ctx): Promise<number> {
  const r = await one<{ n: string }>(ctx.db, 'SELECT count(*) AS n FROM reports WHERE mailed AND NOT held AND created_ms > $1', [ctx.now() - DAY_MS])
  return Number(r?.n ?? 0)
}

const HOUR_KEY = 'report-digest:'
/** Held-back reports that were not sent separately are summarized into at most one e-mail per hour (web/sweep.ts checks every minute): how many, who each is, what reason. If it fails, retry in the next minute */
export async function mailHeldReports(ctx: Ctx): Promise<boolean> {
  const to = reportMailTo(ctx)
  if (!to) return false
  type Row = { id: string; context: string; target_account: string; reason: ReportReason; reporter_account: string | null; note_enc: string | null; created_ms: string }
  const rows = await q<Row>(
    ctx.db,
    'SELECT id, context, target_account, reason, reporter_account, note_enc, created_ms FROM reports WHERE held AND NOT mailed ORDER BY created_ms LIMIT 5000',
  )
  if (rows.length === 0) return false
  // One e-mail per hour: only send if the slot for this hour was won
  const now = ctx.now()
  const took = await q(
    ctx.db,
    `INSERT INTO rate_counters (key, window_start_ms, count) VALUES ($1, $2, 1)
     ON CONFLICT (key) DO UPDATE SET window_start_ms = $2 WHERE rate_counters.window_start_ms <= $2::bigint - $3::bigint RETURNING 1 AS x`,
    [HOUR_KEY, now, HOUR_MS],
  )
  if (took.length === 0) return false
  const key = ctx.config.dataKey
  const groups = new Map<string, Row[]>()
  for (const r of rows) {
    const k = `${r.target_account} ${r.context}`
    groups.set(k, [...(groups.get(k) ?? []), r])
  }
  const things = []
  // At most 200 items are listed in the e-mail; beyond that only the count is written (the ids are all in the database)
  for (const list of [...groups.values()].slice(0, 200)) {
    const first = list[0]
    const context = JSON.parse(first.context) as ReportBody['context']
    const page = context.page_id ? await pageById(ctx, context.page_id) : undefined
    const by = [...new Set(list.flatMap((r) => (r.reporter_account ? [r.reporter_account] : [])))]
    things.push({
      target: { account_id: first.target_account, email: await accountEmail(ctx.db, key, first.target_account) },
      context,
      page: context.page_id
        ? {
            page_id: context.page_id,
            title: page?.title ?? null,
            url: page && madePagesReady(ctx) ? pageUrl(ctx, page.slug) : null,
            state: page?.state ?? 'deleted',
            held: page ? page.held_ms !== null : false,
          }
        : null,
      count: list.length,
      reporters: await Promise.all(by.slice(0, 10).map(async (a) => ({ account_id: a, email: await accountEmail(ctx.db, key, a) }))),
      people: by.length,
      reasons: REPORT_REASONS.map((k) => ({ reason: k, count: list.filter((r) => r.reason === k).length })).filter((x) => x.count > 0),
      notes: list.flatMap((r) => (r.note_enc ? [webTryOpen(ctx, r.note_enc) ?? LOST] : [])).slice(0, 5),
      first: first.id,
    })
  }
  try {
    await ctx.mailer.send({ to, ...renderHeldReportsMail(things, groups.size, rows.length), kind: 'report', lang: 'zh-CN', at: now })
  } catch {
    await q(ctx.db, 'DELETE FROM rate_counters WHERE key = $1', [HOUR_KEY]).catch(() => [])
    ctx.warn?.('Held report summary was not sent, retrying shortly')
    return false
  }
  await q(ctx.db, 'UPDATE reports SET mailed = true WHERE id = ANY ($1)', [rows.map((r) => r.id)])
  return true
}

interface WebReportBody {
  reason: string
  context: { page_id?: string; owner?: string; seq?: number }
  note?: string
  email?: string | null
  attach_seqs?: number[]
}
// The four reasons on the web (CC-138): indecent or scary content / impersonating someone / scam or phishing / none of these, write your own; the app's extra "harassment" reason is accepted too
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/

export function registerWebReportRoutes(app: FastifyInstance, ctx: Ctx): void {
  app.post('/w/api/reports', async (req, reply) => {
    requireWebOn(ctx)
    requireWebWrite(ctx, req)
    checkInput(req)
    const b = req.body as WebReportBody
    if (!(REPORT_REASONS as readonly string[]).includes(b.reason))
      throw bad('reason must be harassment, scam, impersonation, inappropriate or other')
    const { page_id, owner, seq } = b.context
    if ((page_id === undefined) === (owner === undefined)) throw bad('context needs exactly one source: page_id or owner')
    if (seq !== undefined && !owner) throw bad('context.seq must be given together with owner')
    if (b.attach_seqs?.length && !owner) throw bad('attach_seqs is only allowed when reporting chat messages')
    const email = b.email?.trim() || null
    if (email && !EMAIL.test(email)) throw bad('email is not a valid address')
    const me = await maybeWebActor(ctx, req)
    if (!me && owner) throw unauth()
    if (me)
      await hitDailyHourly(ctx, {
        prefix: 'report-',
        accountId: me.account_id,
        perDay: peopleOf(ctx).reportsPerDay ?? REPORTS_PER_DAY_DEFAULT,
        code: 'rate_limited',
        message: 'Too many reports today, try again tomorrow',
      })
    else {
      const ip = ctx.clientIp(req)
      for (const [k, n, ms] of [['ip-report-h:', ANON_PER_HOUR, HOUR_MS], ['ip-report-d:', ANON_PER_DAY, DAY_MS]] as const) {
        const hit = await rateHit(ctx.db, `${k}${ip}`, n, ms, ctx.now())
        if (!hit.allowed) throw new ApiError(429, 'rate_limited', 'Too many reports, try again later', hit.resetSec)
      }
    }
    const who = { reporter: me?.account_id ?? null, email: me ? null : email, reason: b.reason, note: b.note }
    if (page_id) {
      const page = await pageById(ctx, page_id)
      if (!page) throw notFound('Page not found')
      const id = await store(ctx, { ...who, target: page.owner_account, context: { page_id }, messages: [] })
      return reply.code(202).send({ report_id: id })
    }
    const target = await accountByPublicName(ctx.db, owner!)
    if (!target) throw notFound()
    const messages = await saidBetween(ctx, target, me!.account_id, [...(seq === undefined ? [] : [seq]), ...(b.attach_seqs ?? [])])
    const id = await store(ctx, { ...who, target, context: { thread: target, ...(seq === undefined ? {} : { seq }) }, messages })
    return reply.code(202).send({ report_id: id })
  })
}

export function registerReportRoutes(app: FastifyInstance, ctx: Ctx): void {
  app.post('/v1/reports', { bodyLimit: REPORT_BODY_LIMIT }, async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const body = req.body as ReportBody
    if (!(REPORT_REASONS as readonly string[]).includes(body.reason))
      throw bad('reason must be harassment, scam, impersonation, inappropriate or other')
    if (body.target_account === actor.account_id) throw bad('Cannot report yourself')
    if (Object.keys(body.context).length > 1) throw bad('context takes at most one source')
    const messages = (body.attach_messages ?? []).map((m) => ({ msg_id: m.msg_id, text: cleanText(m.text), sent_at: m.sent_at }))
    await hitDailyHourly(ctx, {
      prefix: 'report-',
      accountId: actor.account_id,
      perDay: peopleOf(ctx).reportsPerDay ?? REPORTS_PER_DAY_DEFAULT,
      code: 'rate_limited',
      message: 'Too many reports today, try again tomorrow',
    })
    const id = await store(ctx, { reporter: actor.account_id, target: body.target_account, reason: body.reason, context: body.context, note: body.note, messages })
    return reply.code(202).send({ report_id: id })
  })
}
