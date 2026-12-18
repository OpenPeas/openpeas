// Short-ID mails (docs/architecture-identity.md sections 4 and 5), six languages:
//   renderIdCodeMail     someone from another server claims an ID here; verify the e-mail first
//   renderIdReclaimMail  an ID claimed 90 days ago and never used (no contacts added, app never opened) is reclaimed 30 days later
//   renderIdRecoverCodeMail, renderIdRecoverNoticeMail  all devices lost and the original server gone: take the ID back
//     through the registry using the e-mail it was claimed with; verification code, then
//     "someone is taking back your ID, effective at {time}; if it is not you, cancel here"
// Same layout as the other mails (page and para in templates.ts).
import { S } from './i18n/id-templates.ts'
import { escapeHtml, type MailLang, page, para, type RenderedMail, utcStamp } from './templates.ts'

export function renderIdCodeMail(m: { code: string; ttlMinutes: number; lang: MailLang }): RenderedMail {
  const s = S[m.lang]
  const ttl = s.ttl(m.ttlMinutes)
  const text = `${s.codeLead} ${m.code}\n\n${ttl}\n${s.codeIgnore}\n\n${s.footer}\n`
  const box = `<p style="margin:0 0 16px;font-size:32px;font-weight:600;letter-spacing:6px;font-family:ui-monospace,Menlo,Consolas,monospace;">${escapeHtml(m.code)}</p>`
  return { subject: s.codeSubject, text, html: page(m.lang, s.codeSubject, `${para(s.codeLead)}${box}${para(ttl)}${para(s.codeIgnore)}`, s.footer) }
}

/** url is couchship.com/u/{name} (without https://, so it is not turned into a clickable phishing link) */
export function renderIdReclaimMail(m: { url: string; lang: MailLang }): RenderedMail {
  const s = S[m.lang]
  const lead = s.reclaimLead(m.url)
  const text = `${lead}\n${s.reclaimWhat}\n${s.reclaimKeep}\n\n${s.footer}\n`
  return { subject: s.reclaimSubject, text, html: page(m.lang, s.reclaimSubject, `${para(lead)}${para(s.reclaimWhat)}${para(s.reclaimKeep)}`, s.footer) }
}

/** Take an ID back through the registry using the e-mail it was claimed with: verification code (names the ID; if it was not the owner, someone knows the e-mail and the ID) */
export function renderIdRecoverCodeMail(m: { code: string; name: string; ttlMinutes: number; lang: MailLang }): RenderedMail {
  const s = S[m.lang]
  const ttl = s.ttl(m.ttlMinutes)
  const lead = s.recCodeLead(m.name)
  const text = `${lead}\n\n${m.code}\n\n${ttl}\n${s.recCodeWarn}\n\n${s.footer}\n`
  const box = `<p style="margin:0 0 16px;font-size:32px;font-weight:600;letter-spacing:6px;font-family:ui-monospace,Menlo,Consolas,monospace;">${escapeHtml(m.code)}</p>`
  return { subject: s.recCodeSubject, text, html: page(m.lang, s.recCodeSubject, `${para(lead)}${box}${para(ttl)}${para(s.recCodeWarn)}`, s.footer) }
}

/** E-mail verified, 24-hour wait starts: tell this e-mail, with a cancel link (if it was not the owner, clicking it voids the request) */
export function renderIdRecoverNoticeMail(m: { name: string; until: number; cancelUrl: string; lang: MailLang }): RenderedMail {
  const s = S[m.lang]
  const lead = s.recLead(m.name)
  const when = `${s.recWhen}: ${utcStamp(m.until)}`
  const text = `${lead}\n${when}\n\n${s.recIfNotYou}\n${m.cancelUrl}\n\n${s.footer}\n`
  const link = `<p style="margin:0 0 16px;"><a href="${escapeHtml(m.cancelUrl)}" style="color:#1c1917;font-weight:600;">${escapeHtml(s.recCancel)}</a></p>`
  return { subject: s.recSubject, text, html: page(m.lang, s.recSubject, `${para(lead)}${para(when)}${para(s.recIfNotYou)}${link}`, s.footer) }
}
