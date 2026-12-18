// E-mail notifications for web visitors (S6a, CC-060):
// only "{name} replied to you" plus a link, no content; not sent if the visitor is looking at the page; at most one "replied to you" per hour for the same owner and visitor;
// "the owner sent a notification to people who visited" at most one per pair per 7 days; one owner has a daily total of e-mails they can trigger; beyond it the message still shows on the web, only no e-mail is sent;
// every e-mail can be unsubscribed in one click (this owner only, or all), no login needed; ones held back and unsent for over a day are not sent late.
// A failure specific to one e-mail (address rejects) is retried after a while and skipped after 3 tries; only the whole mail service failing (cannot connect, cannot log in) stops this round.
// First written to web_mail_queue (in the same transaction as the message), and the scheduled sendDueMail sends when due.
import type pg from 'pg'
import type { Ctx } from '../context.ts'
import { one, q, rateHit } from '../db.ts'
import { isSuppressed } from '../mail/send.ts'
import { SmtpError } from '../mail/smtp.ts'
import { MAIL_LANGS, type MailLang } from '../mail/templates.ts'
import { renderWebMail, type WebMailKind } from '../mail/web-templates.ts'
import { accountMailTo, DAY_MS, HOUR_MS, rateKey, utcDay } from '../people/common.ts'
import { getPublic } from '../profiles/store.ts'
import { nameOf } from '../clone/names.ts'
import { MAILS_PER_DAY_DEFAULT, webOf, webOrigin } from './config.ts'
import { webOpen, webSeal, webTryOpen } from './vault.ts'

/** Only counts as not on the page if it has not fetched new messages for this long */
export const AWAY_MS = 2 * 60_000
export const REPLY_GAP_MS = HOUR_MS
/** If held this long without being sent (the mail service is down), do not send, so recovery does not suddenly send a pile */
export const STALE_MS = DAY_MS
/** For the same owner's notifications, the same visitor gets at most one per this period */
export const BROADCAST_GAP_MS = 7 * DAY_MS
/** How many times one e-mail's own failure is retried; the wait after the first failure, multiplied by 4 each time after */
export const MAIL_TRIES = 3
export const MAIL_RETRY_MS = 5 * 60_000
/** If this many in a row fail to send in one round, stop this round (each one waits for a timeout; do not hold up the scheduled job) */
const FAILS_IN_ROW = 5

/** An e-mail to send: replies and notifications are each merged into one row and counted, everything else gets one row per item */
export async function queueMail(
  ctx: Ctx,
  c: pg.PoolClient,
  m: { visitor: string; owner: string; kind: WebMailKind; ref?: string },
): Promise<void> {
  await c.query(
    `INSERT INTO web_mail_queue (visitor_account, owner_account, kind, ref, first_ms) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (visitor_account, owner_account, kind, ref) DO UPDATE SET count = web_mail_queue.count + 1,
       -- The held lines he already saw on the page and the scheduled job has not yet collected: the new line counts from now, otherwise it would be collected as seen together with them
       first_ms = CASE WHEN web_mail_queue.first_ms < (SELECT t.visitor_seen_ms FROM web_threads t
         WHERE t.owner_account = web_mail_queue.owner_account AND t.visitor_account = web_mail_queue.visitor_account)
         THEN EXCLUDED.first_ms ELSE web_mail_queue.first_ms END`,
    [m.visitor, m.owner, m.kind, m.ref ?? '', ctx.now()],
  )
}

interface QueueRow {
  visitor_account: string
  owner_account: string
  kind: WebMailKind
  ref: string
  first_ms: string
  count: number
  tries: number
}

/** Send the due ones. Returns how many were sent. */
export async function sendDueMail(ctx: Ctx): Promise<number> {
  const now = ctx.now()
  await q(ctx.db, 'DELETE FROM web_mail_queue WHERE first_ms <= $1', [now - STALE_MS])
  // He later looked at the page: no need to send
  await q(
    ctx.db,
    `DELETE FROM web_mail_queue m USING web_threads t
     WHERE t.owner_account = m.owner_account AND t.visitor_account = m.visitor_account AND t.visitor_seen_ms > m.first_ms`,
  )
  // A notification from this owner was already sent to him in the last 7 days: do not send this one (the message is on the web)
  await q(
    ctx.db,
    `DELETE FROM web_mail_queue m USING web_mail_sent s
     WHERE m.kind = 'broadcast' AND s.visitor_account = m.visitor_account AND s.owner_account = m.owner_account AND s.last_broadcast_ms > $1`,
    [now - BROADCAST_GAP_MS],
  )
  const due = await q<QueueRow>(
    ctx.db,
    `SELECT m.* FROM web_mail_queue m LEFT JOIN web_mail_sent s ON s.visitor_account = m.visitor_account AND s.owner_account = m.owner_account
     WHERE m.first_ms <= $1 AND m.next_ms <= $3 AND (m.kind NOT IN ('reply', 'broadcast') OR s.last_ms IS NULL OR s.last_ms <= $2)
     ORDER BY m.first_ms LIMIT 100`,
    [now - AWAY_MS, now - REPLY_GAP_MS, now],
  )
  let sent = 0
  let failed = 0
  // In the same round a "replied to you" or notification was already sent to this pair: the other is not sent
  const mailed = new Set<string>()
  for (const m of due) {
    const pair = `${m.visitor_account}|${m.owner_account}`
    const gapped = m.kind === 'reply' || m.kind === 'broadcast'
    if (gapped && mailed.has(pair)) continue
    // Take it first, then send: running two copies at once, or being cut off halfway, never sends a second e-mail
    const took = await q(
      ctx.db,
      'DELETE FROM web_mail_queue WHERE visitor_account = $1 AND owner_account = $2 AND kind = $3 AND ref = $4 RETURNING 1 AS x',
      [m.visitor_account, m.owner_account, m.kind, m.ref],
    )
    if (took.length !== 1) continue
    try {
      if (await sendOne(ctx, m)) {
        sent += 1
        if (gapped) {
          // "Replied to you" and notifications are both held: one is enough (the links go to the same page), the other is not sent
          mailed.add(pair)
          await q(
            ctx.db,
            "DELETE FROM web_mail_queue WHERE visitor_account = $1 AND owner_account = $2 AND kind IN ('reply', 'broadcast') AND first_ms <= $3",
            [m.visitor_account, m.owner_account, now],
          )
        }
      }
      failed = 0
    } catch (e) {
      const down = e instanceof SmtpError && e.serviceDown
      // The whole service being down does not count as having tried this one; this one's own failure is recorded once, retried after a while, skipped once tries are used up
      const tries = down ? m.tries : m.tries + 1
      if (tries >= MAIL_TRIES) {
        ctx.warn?.(`A notification e-mail to a web visitor (${m.kind}) failed ${MAIL_TRIES} times, giving up`)
      } else {
        // Put it back (with the original time, no more retries after a day); if new ones were just held, merge into them
        await q(
          ctx.db,
          `INSERT INTO web_mail_queue AS w (visitor_account, owner_account, kind, ref, first_ms, count, tries, next_ms)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (visitor_account, owner_account, kind, ref) DO UPDATE SET first_ms = LEAST(w.first_ms, $5),
             count = w.count + $6, tries = GREATEST(w.tries, $7), next_ms = GREATEST(w.next_ms, $8)`,
          [m.visitor_account, m.owner_account, m.kind, m.ref, Number(m.first_ms), m.count, tries, down ? 0 : now + MAIL_RETRY_MS * 4 ** (tries - 1)],
        ).catch(() => {})
        ctx.warn?.(down ? 'Mail service unreachable or login failed, web visitor notification e-mails will be retried next round' : 'A web visitor notification e-mail was not sent, will retry shortly')
      }
      failed += 1
      if (down || failed >= FAILS_IN_ROW) break
    }
  }
  return sent
}

async function sendOne(ctx: Ctx, m: QueueRow): Promise<boolean> {
  const { visitor_account: visitor, owner_account: owner } = m
  const origin = webOrigin(ctx)
  if (!origin || (await optedOut(ctx, visitor, owner))) return false
  if (await one(ctx.db, 'SELECT 1 AS x FROM blocks WHERE owner_account = $1 AND blocked_account = $2', [owner, visitor]))
    return false
  const both = await q<{ id: string; status: string; mail_lang: string | null }>(
    ctx.db,
    'SELECT id, status, mail_lang FROM accounts WHERE id = ANY ($1)',
    [[visitor, owner]],
  )
  if (both.length !== 2 || both.some((a) => a.status !== 'active')) return false
  const name = await nameOf(ctx.db, owner)
  if (!name || name.disabled) return false
  const to = await accountMailTo(ctx.db, ctx.config.dataKey, visitor)
  if (!to || (await isSuppressed(ctx, to))) return false
  const raw = both.find((a) => a.id === visitor)?.mail_lang
  const lang: MailLang = raw && (MAIL_LANGS as readonly string[]).includes(raw) ? (raw as MailLang) : 'en'
  const one_ = unsubscribeLink(ctx, origin, visitor, owner)
  const all = unsubscribeLink(ctx, origin, visitor, null)
  const r = renderWebMail({
    kind: m.kind,
    owner: plainName((await getPublic(ctx.db, owner))?.display_name ?? name.name),
    link: `${origin}/u/${name.name}`,
    unsubscribeOwner: one_,
    unsubscribeAll: all,
    title: m.kind === 'ask_accepted' || m.kind === 'ask_declined' ? await cardTitle(ctx, m.ref) : null,
    lang,
  })
  // This owner has triggered enough e-mails today: do not send (the message is on the web)
  const dayKey = rateKey(ctx, 'web-mail-od:', owner, `:${utcDay(ctx.now())}`)
  if (!(await rateHit(ctx.db, dayKey, webOf(ctx).mailsPerDay ?? MAILS_PER_DAY_DEFAULT, DAY_MS, ctx.now())).allowed) return false
  try {
    await ctx.mailer.send({
      to,
      ...r,
      kind: `web_${m.kind}`,
      lang,
      at: ctx.now(),
      headers: { 'List-Unsubscribe': `<${one_}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    })
  } catch (e) {
    await q(ctx.db, 'UPDATE rate_counters SET count = GREATEST(count - 1, 0) WHERE key = $1', [dayKey]).catch(() => {})
    throw e
  }
  if (m.kind === 'reply' || m.kind === 'broadcast')
    await q(
      ctx.db,
      `INSERT INTO web_mail_sent AS s (visitor_account, owner_account, last_ms, last_broadcast_ms) VALUES ($1, $2, $3, $4)
       ON CONFLICT (visitor_account, owner_account) DO UPDATE SET last_ms = $3, last_broadcast_ms = GREATEST(s.last_broadcast_ms, $4)`,
      [visitor, owner, ctx.now(), m.kind === 'broadcast' ? ctx.now() : 0],
    )
  return true
}

/** The owner's name goes into the subject: strip . / : @ \ so the receiving end does not display it as a link or address (same as the login alert) */
const plainName = (s: string) =>
  s
    .replace(/[./:@\\\r\n]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 30) || 'OpenPeas'

/** The name of that matter (it is in the body, people-notify section 5). If the card is gone or unreadable it is left out and the e-mail is sent anyway */
async function cardTitle(ctx: Ctx, cardId: string): Promise<string | null> {
  const r = await one<{ body_enc: string }>(
    ctx.db,
    'SELECT m.body_enc FROM web_cards k JOIN web_messages m ON m.id = k.message_id WHERE k.card_id = $1',
    [cardId],
  )
  if (!r) return null
  const body = webTryOpen(ctx, r.body_enc)
  if (body === null) return null
  const t = (JSON.parse(body) as { card?: { title?: string } }).card?.title
  return t ? t.slice(0, 60) : null
}

/** This owner replied: can an e-mail reach him? Not if no e-mail is stored, he opted out or unsubscribed. The web page says "we will e-mail you" or "come back later to look" accordingly */
export async function canMail(ctx: Ctx, visitor: string, owner: string): Promise<boolean> {
  const to = webOrigin(ctx) ? await accountMailTo(ctx.db, ctx.config.dataKey, visitor) : null
  return to !== null && !(await isSuppressed(ctx, to)) && !(await optedOut(ctx, visitor, owner))
}

// ---------------------------------------------------------------- unsubscribe

/** Unsubscribe link: the token holds an encrypted "who, which owner to unsubscribe from", needs no login, cannot be altered or guessed by others, and does not reveal the account id. Does not expire (it must always be possible to unsubscribe). */
export function unsubscribeLink(ctx: Ctx, origin: string, visitor: string, owner: string | null): string {
  const t = Buffer.from(webSeal(ctx, JSON.stringify({ v: visitor, o: owner, k: 'unsub' })), 'base64').toString('base64url')
  return `${origin}/w/api/mail/unsubscribe?t=${t}`
}
export function readUnsubscribe(ctx: Ctx, token: string): { visitor: string; owner: string | null } | null {
  try {
    const j = JSON.parse(webOpen(ctx, Buffer.from(token, 'base64url').toString('base64'))) as Record<string, unknown>
    if (j.k !== 'unsub' || typeof j.v !== 'string' || (j.o !== null && typeof j.o !== 'string')) return null
    return { visitor: j.v, owner: j.o }
  } catch {
    return null
  }
}
export async function optOut(ctx: Ctx, visitor: string, owner: string | null): Promise<void> {
  // If the account was already deleted there is nothing to record
  await q(
    ctx.db,
    `INSERT INTO web_mail_optouts (visitor_account, owner_account, created_ms)
     SELECT a.id, $2, $3 FROM accounts a WHERE a.id = $1 AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM accounts o WHERE o.id = $2))
     ON CONFLICT DO NOTHING`,
    [visitor, owner, ctx.now()],
  )
  await q(ctx.db, 'DELETE FROM web_mail_queue WHERE visitor_account = $1 AND ($2::text IS NULL OR owner_account = $2)', [
    visitor,
    owner,
  ])
}
export async function optedOut(ctx: Ctx, visitor: string, owner: string): Promise<boolean> {
  return (
    (await one(
      ctx.db,
      'SELECT 1 AS x FROM web_mail_optouts WHERE visitor_account = $1 AND (owner_account IS NULL OR owner_account = $2) LIMIT 1',
      [visitor, owner],
    )) !== undefined
  )
}
