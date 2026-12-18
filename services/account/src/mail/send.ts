// The kinds of mail that get sent: first check whether the address is on the "do not mail" list (bounces, complaints, mail_suppressions),
// then build the text in the right language and hand it to the sender. Logs never contain e-mail addresses, codes or device names.
import type pg from 'pg'
import type { Ctx } from '../context.ts'
import { one, q } from '../db.ts'
import { keyedHash, vaultDecrypt } from '../security/crypto.ts'
import {
  type CodeKind,
  type LoginMethod,
  MAIL_LANGS,
  type MailLang,
  renderCodeMail,
  renderDownloadMail, renderLoginNoticeMail,
} from './templates.ts'

/** How long a bounced address stays suppressed: afterwards the row is deleted and the next mail is sent; if it still bounces it is recorded again. People whose address got fixed are not cut off for good */
export const BOUNCE_KEEP_MS = 30 * 24 * 3600_000

/** This address bounced (within 30 days) or complained: do not mail it. A complaint is an explicit refusal and does not expire. */
export async function isSuppressed(ctx: Ctx, email: string): Promise<boolean> {
  const row = await one(ctx.db, "SELECT 1 AS x FROM mail_suppressions WHERE email_hash = $1 AND (reason = 'complaint' OR created_at_ms > $2)", [
    keyedHash(ctx.config.dataKey, email.toLowerCase()),
    ctx.now() - BOUNCE_KEEP_MS,
  ])
  return row !== null && row !== undefined
}

/** They entered the code from the mail correctly: this address can receive mail, so the bounce row is deleted (complaints stay) */
export const mailArrived = (ctx: Ctx, emailHash: string) =>
  q(ctx.db, "DELETE FROM mail_suppressions WHERE email_hash = $1 AND reason = 'bounce'", [emailHash])

/** Delete bounce records older than 30 days (scheduled cleanup) */
export const sweepBounces = (ctx: Ctx) =>
  q(ctx.db, "DELETE FROM mail_suppressions WHERE reason = 'bounce' AND created_at_ms <= $1", [ctx.now() - BOUNCE_KEEP_MS])

/** Account deletion: also delete the suppression rows for this account's e-mails (same transaction). Rows for an e-mail that another account also uses are kept */
export async function forgetSuppressions(ctx: Ctx, c: pg.PoolClient, accountId: string): Promise<void> {
  const rows = await q<{ email_hash: string | null; email_enc: string | null }>(
    c,
    'SELECT email_hash, email_enc FROM account_identities WHERE account_id = $1',
    [accountId],
  )
  const hashes = rows.flatMap((r) => {
    if (r.email_hash) return [r.email_hash]
    try {
      return r.email_enc ? [keyedHash(ctx.config.dataKey, vaultDecrypt(ctx.config.dataKey, r.email_enc))] : []
    } catch {
      return [] // cannot be opened (the key was rotated), so we cannot tell which row it is
    }
  })
  await q(
    c,
    `DELETE FROM mail_suppressions s WHERE s.email_hash = ANY ($1)
       AND NOT EXISTS (SELECT 1 FROM account_identities i WHERE i.email_hash = s.email_hash AND i.account_id <> $2)`,
    [hashes, accountId],
  )
}

/**
  * Send a verification code. Returns 'sent'; returns 'suppressed' if the address is on the "do not mail" list (not sent, no error:
  * the endpoint still answers 202 so the response does not reveal that the address bounced, the same anti-enumeration as for "is it registered"). A failed send throws.
 */
export async function sendCodeMail(
  ctx: Ctx,
  m: { to: string; code: string; kind: CodeKind; lang: MailLang; at: number; ttlMinutes: number },
): Promise<'sent' | 'suppressed'> {
  if (await isSuppressed(ctx, m.to)) return 'suppressed'
  const r = renderCodeMail({ code: m.code, kind: m.kind, ttlMinutes: m.ttlMinutes, lang: m.lang })
  await ctx.mailer.send({ to: m.to, ...r, kind: m.kind, lang: m.lang, at: m.at, code: m.code })
  return 'sent'
}

const isLang = (v: unknown): v is MailLang => typeof v === 'string' && (MAIL_LANGS as readonly string[]).includes(v)

/**
  * Login notice mail (the same event as the login push; sent only when a new phone enters an account that already has other devices).
  * Recipient: the e-mail used for e-mail login, else the one verified during Apple or Google sign-in (a relay address counts); if none is stored, nothing is sent. Language is the account's mail_lang, else English.
  * Called after commit; a failure only logs one line (no address) and does not affect sign-up.
 */
export async function sendLoginNoticeMail(
  ctx: Ctx,
  accountId: string,
  phoneId: string,
  warn: (msg: string) => void,
): Promise<void> {
  try {
    const acct = await one<{ mail_lang: string | null }>(ctx.db, 'SELECT mail_lang FROM accounts WHERE id = $1', [
      accountId,
    ])
    if (!acct) return
    const ident = await one<{ email_enc: string; has_password: boolean }>(
      ctx.db,
      `SELECT email_enc, EXISTS (SELECT 1 FROM account_identities WHERE account_id = $1 AND provider = 'email') AS has_password
       FROM account_identities WHERE account_id = $1 AND email_enc IS NOT NULL
       ORDER BY (provider = 'email') DESC, created_at_ms LIMIT 1`,
      [accountId],
    )
    if (!ident) return
    const phone = await one<{ label: string; login_method: string | null; created_at_ms: string }>(
      ctx.db,
      `SELECT d.label, d.created_at_ms,
              (SELECT n.login_method FROM login_notices n WHERE n.phone_device_id = d.id ORDER BY n.seq DESC LIMIT 1) AS login_method
       FROM devices d WHERE d.id = $1 AND d.account_id = $2`,
      [phoneId, accountId],
    )
    if (!phone) return
    const others = await one(
      ctx.db,
      `SELECT 1 FROM devices WHERE account_id = $1 AND id <> $2 AND kind <> 'web' AND status IN ('active', 'disabled') LIMIT 1`,
      [accountId, phoneId],
    )
    if (!others) return
    const to = vaultDecrypt(ctx.config.dataKey, ident.email_enc)
    if (await isSuppressed(ctx, to)) return
    const lang: MailLang = isLang(acct.mail_lang) ? acct.mail_lang : 'en'
    const method: LoginMethod | null =
      phone.login_method === 'apple' || phone.login_method === 'google' || phone.login_method === 'email'
        ? phone.login_method
        : null
    const at = ctx.now()
    // The phone name was chosen by the person logging in: strip . / : @ \ so the receiving client does not render it as a link or an address
    const model =
      phone.label
        .replace(/[./:@\\]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 40) || 'Phone'
    const r = renderLoginNoticeMail({ model, method, at, lang, hasPassword: ident.has_password })
    await ctx.mailer.send({ to, ...r, kind: 'login_notice', lang, at })
  } catch (e) {
    warn(`Login notice mail was not sent: ${String((e as Error)?.message ?? e).slice(0, 120)}`)
  }
}

/**
  * "Send the Mac download link to my e-mail": sent to a stored e-mail of the account (the e-mail login, or the one verified during Apple or Google sign-in);
  * an account with no stored e-mail gets 'no_email' and the phone just shows the URL. Language is the account's mail_lang, else the one from the request headers.
 */
export async function sendDownloadMail(ctx: Ctx, accountId: string, fallback: MailLang): Promise<'sent' | 'no_email' | 'suppressed'> {
  const acct = await one<{ mail_lang: string | null }>(ctx.db, 'SELECT mail_lang FROM accounts WHERE id = $1', [accountId])
  const ident = await one<{ email_enc: string }>(
    ctx.db,
    `SELECT email_enc FROM account_identities WHERE account_id = $1 AND email_enc IS NOT NULL
     ORDER BY (provider = 'email') DESC, created_at_ms LIMIT 1`,
    [accountId],
  )
  if (!ident) return 'no_email'
  const to = vaultDecrypt(ctx.config.dataKey, ident.email_enc)
  if (await isSuppressed(ctx, to)) return 'suppressed'
  const lang: MailLang = acct && isLang(acct.mail_lang) ? acct.mail_lang : fallback
  const r = renderDownloadMail({ lang })
  await ctx.mailer.send({ to, ...r, kind: 'download_link', lang, at: ctx.now() })
  return 'sent'
}
