// Mail text: verification codes and login notices, six languages, plain text plus simple HTML.
// The six languages are the ones in the mobile app (apps/mobile/src/i18n/lang.ts): Simplified Chinese, English, Japanese, Korean, French, Spanish; any other language gets English.
// The wording follows the mobile language pack (login.codeSent on the code page, notice.* for login notices).
// The subject never contains the verification code: lock-screen notifications show the subject.
// Every value inserted into the HTML is escaped (device names are chosen by users); no external images, no tracking; the only links are the ones written as plain text.

import { DOWNLOAD, S } from './i18n/templates.ts'

export type MailLang = 'zh-CN' | 'en' | 'ja' | 'ko' | 'fr' | 'es'
export const MAIL_LANGS: readonly MailLang[] = ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']

/** A language tag -> mail language (same rule as the phone's langOf: look at the first two letters, anything else is English). */
export function mailLangOfTag(tag: string): MailLang | null {
  const t = tag.trim().toLowerCase()
  if (t.startsWith('zh')) return 'zh-CN'
  if (t.startsWith('ja')) return 'ja'
  if (t.startsWith('ko')) return 'ko'
  if (t.startsWith('fr')) return 'fr'
  if (t.startsWith('es')) return 'es'
  if (t.startsWith('en')) return 'en'
  return null
}

/**
 * Accept-Language request header -> mail language: by q value from high to low, take the first one we know; if none is known, or the header is missing or malformed, English.
 * Only the first 32 items are read and the header is at most 256 characters (the rest is cut); an item with a malformed q is skipped.
 */
export function mailLangOf(acceptLanguage: string | string[] | undefined): MailLang {
  return mailLangOrNull(acceptLanguage) ?? 'en'
}

/** Same, but returns null when no known language is present (including a missing header): used to decide whether to remember the account's mail language. */
export function mailLangOrNull(acceptLanguage: string | string[] | undefined): MailLang | null {
  const raw = Array.isArray(acceptLanguage) ? acceptLanguage[0] : acceptLanguage
  if (typeof raw !== 'string' || raw.length === 0) return null
  const items = raw
    .slice(0, 256)
    .split(',')
    .slice(0, 32)
    .map((part, i) => {
      const [tag, ...params] = part.split(';')
      let q = 1
      for (const p of params) {
        const m = /^\s*q\s*=\s*([01](?:\.\d{0,3})?)\s*$/i.exec(p)
        if (m) q = Number(m[1])
        else if (/^\s*q\s*=/i.test(p)) q = -1
      }
      return { tag: tag.trim(), q, i }
    })
    .filter((x) => x.q > 0 && x.tag.length > 0 && x.tag.length <= 35)
    .sort((a, b) => b.q - a.q || a.i - b.i)
  for (const x of items) {
    const l = mailLangOfTag(x.tag)
    if (l) return l
  }
  return null
}

export interface RenderedMail {
  subject: string
  text: string
  html: string
}

export type CodeKind = 'signup' | 'reset' | 'link'
export type LoginMethod = 'apple' | 'google' | 'email'

export function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  )
}

// Simple HTML: one column, system fonts, no external resources. Colors follow the product's main color. Also used by people-templates.ts.
export function page(lang: MailLang, title: string, body: string, footer: string): string {
  const htmlLang = lang === 'zh-CN' ? 'zh-CN' : lang
  return [
    '<!doctype html>',
    `<html lang="${htmlLang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`,
    `<title>${escapeHtml(title)}</title></head>`,
    '<body style="margin:0;padding:0;background:#f5f5f4;">',
    "<div style=\"max-width:480px;margin:0 auto;padding:32px 24px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;color:#1c1917;font-size:16px;line-height:1.5;\">",
    '<div style="font-weight:600;font-size:18px;margin-bottom:24px;">CouchShip</div>',
    body,
    `<p style="margin:32px 0 0;color:#78716c;font-size:13px;">${escapeHtml(footer)}</p>`,
    '</div></body></html>',
  ].join('\n')
}

const p = (s: string) => `<p style="margin:0 0 16px;">${escapeHtml(s)}</p>`
/** A paragraph of text (used by people-templates.ts) */
export const para = p

/** Verification code mail. code must be 6 digits (the caller guarantees it). */
export function renderCodeMail(m: { code: string; kind: CodeKind; ttlMinutes: number; lang: MailLang }): RenderedMail {
  const s = S[m.lang]
  const lead = m.kind === 'signup' ? s.signupLead : m.kind === 'link' ? s.linkLead : s.resetLead
  const ignore = m.kind === 'reset' ? s.resetIgnore : s.signupIgnore
  const ttl = s.ttl(m.ttlMinutes)
  const text = `${lead} ${m.code}\n\n${ttl}\n${ignore}\n\n${s.footer}\n`
  const codeBox = `<p style="margin:0 0 16px;font-size:32px;font-weight:600;letter-spacing:6px;font-family:ui-monospace,Menlo,Consolas,monospace;" aria-label="${escapeHtml(s.codeLabel)}">${escapeHtml(m.code)}</p>`
  const html = page(m.lang, s.codeSubject, `${p(lead)}${codeBox}${p(ttl)}${p(ignore)}`, s.footer)
  return { subject: s.codeSubject, text, html }
}

/** Time written as UTC: 2026-11-16 08:05 UTC (the same in every language, no Intl). */
export function utcStamp(ms: number): string {
  const d = new Date(ms)
  const z = (n: number) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${z(d.getUTCMonth() + 1)}-${z(d.getUTCDate())} ${z(d.getUTCHours())}:${z(d.getUTCMinutes())} UTC`
}

/** Login notice mail (the same event as the login push). model is the new phone's name (chosen by the user, already validated by the device-name rules). */
/** hasPassword: add the "now change your password" sentence only if the account has e-mail and password login (Apple and Google sign-in have no password). */
export function renderLoginNoticeMail(m: {
  model: string
  method: LoginMethod | null
  at: number
  lang: MailLang
  hasPassword: boolean
}): RenderedMail {
  const s = S[m.lang]
  const lead = s.noticeLead(m.model, m.method ? s.method[m.method] : null)
  const when = `${s.noticeWhen}: ${utcStamp(m.at)}`
  const gap = m.lang === 'zh-CN' || m.lang === 'ja' ? '' : ' '
  const advice = m.hasPassword ? `${s.noticeIfNotYou}${gap}${s.noticePassword}` : s.noticeIfNotYou
  const text = `${lead}\n${when}\n\n${advice}\n\n${s.footer}\n`
  const html = page(m.lang, s.noticeSubject, `${p(lead)}${p(when)}${p(advice)}`, s.footer)
  return { subject: s.noticeSubject, text, html }
}

export const DOWNLOAD_URL = 'https://openpeas.com/download'
export function renderDownloadMail(m: { lang: MailLang }): RenderedMail {
  const d = DOWNLOAD[m.lang]
  const s = S[m.lang]
  const text = `${d.lead}\n${DOWNLOAD_URL}\n\n${d.after}\n\n${s.footer}\n`
  const html = page(m.lang, d.subject, `${p(d.lead)}${p(DOWNLOAD_URL)}${p(d.after)}`, s.footer)
  return { subject: d.subject, text, html }
}

/** Mail that verifies the sender is who they claim to be (sent by an admin): code is 6 digits. */
export function renderVerifyMail(m: { code: string; ttlMinutes: number; lang: MailLang }): RenderedMail {
  const s = S[m.lang]
  const ttl = s.ttl(m.ttlMinutes)
  const text = `${s.verifyLead} ${m.code}\n\n${ttl}\n${s.verifyIgnore}\n\n${s.footer}\n`
  const codeBox = `<p style="margin:0 0 16px;font-size:32px;font-weight:600;letter-spacing:6px;font-family:ui-monospace,Menlo,Consolas,monospace;">${escapeHtml(m.code)}</p>`
  const html = page(m.lang, s.verifySubject, `${p(s.verifyLead)}${codeBox}${p(ttl)}${p(s.verifyIgnore)}`, s.footer)
  return { subject: s.verifySubject, text, html }
}
