// Mails used by clone and contacts (S1):
//   renderReportMail        report, sent to the operator mailbox (English only)
//   renderHeldReportsMail   hourly digest of reports that were not sent one by one (operator, English only)
//   renderKeyResetCodeMail  verification code before resetting the contact key (six languages)
//   renderKeyResetMail      "someone is resetting your contact key, effective in 24 hours; cancel here if it is not you" (six languages)
//   renderDeviceAddedMail   "your account has a new device that can receive contact messages" (six languages)
// Same layout as the other mails (page and para in templates.ts).
import { ADDED, R } from './i18n/people-templates.ts'
import { escapeHtml, type MailLang, page, para, type RenderedMail, utcStamp } from './templates.ts'

export const REPORT_REASONS = ['harassment', 'scam', 'impersonation', 'inappropriate', 'other'] as const
export type ReportReason = (typeof REPORT_REASONS)[number]
const REASON_LABEL: Record<ReportReason, string> = {
  harassment: 'Harassment',
  scam: 'Scam',
  impersonation: 'Impersonation',
  inappropriate: 'Inappropriate or offensive content',
  other: 'Other',
}

export interface ReportMailInput {
  report_id: string
  /** account_id null: reported by someone who was not logged in (a page made by a clone); email is what they chose to leave */
  reporter: { account_id: string | null; email: string | null }
  target: { account_id: string; email: string | null }
  reason: ReportReason
  context: { thread?: string; ask_id?: string; page_id?: string; seq?: number }
  /** The report is about a page made by a clone: its title, URL, who it was made for, whether it is still open, which revision, and whether it was already switched to screenshot only */
  page?: { title: string; url: string | null; made_for: string | null; state: string; rev: number; held: boolean }
  note: string | null
  messages: { msg_id: string; text: string; sent_at: string }[]
  at: number
}

const PAGE_NOW = (p: { state: string; held: boolean }): string =>
  p.state === 'live'
    ? p.held
      ? 'Several people reported it; it was already switched to screenshot only, waiting for your review'
      : 'Still open'
    : ({ expired: 'Expired and taken down', deleted: 'Already deleted', taken_down: 'Already taken down' }[p.state] ?? p.state)
const HOW_TO =
  'If it is wrong, take the page down by its page id in the admin console; within 5 minutes at most nobody can open it. If it is fine and was already switched to screenshot only, restore it in the same place.'

export interface HeldThing {
  target: { account_id: string; email: string | null }
  context: { thread?: string; ask_id?: string; page_id?: string }
  /** Present only when the report is about a page made by a clone */
  page: { page_id: string; title: string | null; url: string | null; state: string; held: boolean } | null
  count: number
  /** Number of logged-in reporters; reporters lists at most ten */
  people: number
  reporters: { account_id: string; email: string | null }[]
  reasons: { reason: ReportReason; count: number }[]
  /** Written by the reporters themselves, at most five */
  notes: string[]
  first: string
}
/** Reports that were not sent one by one are combined into one digest mail per hour */
export function renderHeldReportsMail(things: HeldThing[], groups: number, total: number): RenderedMail {
  const subject = `CouchShip report digest: ${groups} item${groups === 1 ? '' : 's'}, ${total} report${total === 1 ? '' : 's'} not sent individually`
  const lead =
    'After 5 mails for the same page in a day, or 100 report mails in total in a day, the remaining reports are combined hourly into one mail like this.'
  const who = (x: { account_id: string; email: string | null }) => `${x.account_id}${x.email ? ` (${x.email})` : ''}`
  const blocks = things.map((p) => [
    ...(p.page
      ? [
          `Page id: ${p.page.page_id}`,
          `Page title: ${p.page.title ?? '(gone)'}`,
          `Page URL: ${p.page.url ?? '(cannot be opened)'}`,
          `Now: ${PAGE_NOW(p.page)}`,
        ]
      : [p.context.ask_id ? `A request: ${p.context.ask_id}` : p.context.thread ? 'The conversation with them' : 'This person']),
    `Reported: ${who(p.target)}`,
    `Not sent individually: ${p.count}, from ${p.people} logged-in people; ${p.reasons.map((r) => `${REASON_LABEL[r.reason]} ${r.count}`).join(', ')}`,
    ...(p.reporters.length ? [`Reporters: ${p.reporters.map(who).join(', ')}${p.people > p.reporters.length ? ' and others' : ''}`] : []),
    ...p.notes.map((n) => `Reporter wrote: ${n}`),
    `Id of the earliest one: ${p.first}`,
  ])
  if (groups > things.length) blocks.push([`${groups - things.length} more are not listed here; see the reports table on the server`])
  const tail = [HOW_TO, 'Delete this mail when done (the copy on the server is deleted automatically after 90 days).']
  const text = `${[lead, ...blocks.flatMap((b) => ['', ...b]), '', ...tail].join('\n')}\n`
  const html = page(
    'en',
    subject,
    `${para(lead)}${blocks.map((b) => `<div style="margin:0 0 16px;padding:8px 12px;border-left:3px solid #d6d3d1;">${b.map(para).join('')}</div>`).join('')}${tail.map(para).join('')}`,
    'This mail was sent automatically by the CouchShip account service.',
  )
  return { subject, text, html }
}

/** Report mail: report id, who reported whom, reason, where it happened, what the reporter wrote, and the messages they chose to attach. Sent to the operator mailbox only; the operator deletes it when done. */
export function renderReportMail(m: ReportMailInput): RenderedMail {
  const who = (x: { account_id: string | null; email: string | null }) =>
    x.account_id === null
      ? x.email
        ? `Not logged in, left e-mail ${x.email}`
        : 'Not logged in, left no e-mail'
      : x.email
        ? `${x.email} (${x.account_id})`
        : x.account_id
  const where = m.context.thread
    ? m.context.seq === undefined
      ? `Conversation (other account ${m.context.thread})`
      : `What a clone said on the web (clone owner ${m.context.thread}, line ${m.context.seq})`
    : m.context.ask_id
      ? `A request (${m.context.ask_id})`
      : m.context.page_id
        ? `A made page (${m.context.page_id})`
        : 'Profile page'
  const subject = `CouchShip report ${m.report_id}: ${REASON_LABEL[m.reason]}`
  const lines = [
    `Report id: ${m.report_id}`,
    `Time: ${utcStamp(m.at)}`,
    `Reporter: ${who(m.reporter)}`,
    `Reported: ${who(m.target)}`,
    `Reason: ${REASON_LABEL[m.reason]}`,
    `Where: ${where}`,
  ]
  if (m.page)
    lines.push(
      `Page id: ${m.context.page_id}`,
      `Page title: ${m.page.title}`,
      `Page URL: ${m.page.url ?? '(this server has no web address now)'}`,
      `Made for: ${m.page.made_for ?? '(account is gone)'}`,
      `Revision: ${m.page.rev}`,
      `Now: ${PAGE_NOW(m.page)}`,
    )
  if (m.note) lines.push(`Reporter wrote: ${m.note}`)
  const tail = [
    ...(m.page ? [HOW_TO] : []),
    'Handle within 24 hours. Disable accounts under "Accounts" in the admin console; delete this mail when done (the copy on the server is deleted automatically after 90 days).',
  ]
  const attachedHead = `The reporter attached ${m.messages.length} message${m.messages.length === 1 ? '' : 's'} (attached only if they ticked it; the decrypted original text):`
  const msgText = m.messages.length
    ? ['', attachedHead, ...m.messages.map((x) => `[${x.sent_at}] ${x.msg_id}\n${x.text}`)]
    : ['', 'The reporter attached no messages.']
  const text = `${[...lines, ...msgText, '', ...tail].join('\n')}\n`
  const msgHtml = m.messages.length
    ? `${para(attachedHead)}${m.messages
        .map(
          (x) =>
            `<blockquote style="margin:0 0 12px;padding:8px 12px;border-left:3px solid #d6d3d1;white-space:pre-wrap;">` +
            `<div style="color:#78716c;font-size:13px;">${escapeHtml(x.sent_at)} · ${escapeHtml(x.msg_id)}</div>${escapeHtml(x.text)}</blockquote>`,
        )
        .join('')}`
    : para('The reporter attached no messages.')
  const html = page('en', subject, `${lines.map(para).join('')}${msgHtml}${tail.map(para).join('')}`, 'This mail was sent automatically by the CouchShip account service.')
  return { subject, text, html }
}

/** Verification code before resetting the contact key. code must be 6 digits (the caller guarantees it). */
export function renderKeyResetCodeMail(m: { code: string; ttlMinutes: number; lang: MailLang }): RenderedMail {
  const s = R[m.lang]
  const ttl = s.ttl(m.ttlMinutes)
  const text = `${s.codeLead} ${m.code}\n\n${ttl}\n${s.codeIgnore}\n\n${s.footer}\n`
  const codeBox = `<p style="margin:0 0 16px;font-size:32px;font-weight:600;letter-spacing:6px;font-family:ui-monospace,Menlo,Consolas,monospace;">${escapeHtml(m.code)}</p>`
  const html = page(m.lang, s.codeSubject, `${para(s.codeLead)}${codeBox}${para(ttl)}${para(s.codeIgnore)}`, s.footer)
  return { subject: s.codeSubject, text, html }
}

/** "Someone is resetting your contact key": deviceName is the name of the device that started it (validated by the device-name rules), until is when it takes effect. */
export function renderKeyResetMail(m: { deviceName: string; until: number; cancelUrl: string; lang: MailLang }): RenderedMail {
  const s = R[m.lang]
  const lead = s.lead(m.deviceName)
  const when = `${s.when}: ${utcStamp(m.until)}`
  const text = `${lead}\n${when}\n\n${s.ifNotYou}\n${m.cancelUrl}\n\n${s.footer}\n`
  const link = `<p style="margin:0 0 16px;"><a href="${escapeHtml(m.cancelUrl)}" style="color:#1c1917;font-weight:600;">${escapeHtml(s.cancel)}</a></p>`
  const html = page(m.lang, s.subject, `${para(lead)}${para(when)}${para(s.ifNotYou)}${link}`, s.footer)
  return { subject: s.subject, text, html }
}

/** deviceName has . / : @ \ removed by the caller (so the receiving client does not render it as a link); if empty, Device is used. */
export function renderDeviceAddedMail(m: { deviceName: string; at: number; lang: MailLang }): RenderedMail {
  const s = ADDED[m.lang]
  const lead = s.lead(m.deviceName || 'Device')
  const when = `${s.when}: ${utcStamp(m.at)}`
  const text = `${lead}\n${when}\n\n${s.ifNotYou}\n\n${s.footer}\n`
  const html = page(m.lang, s.subject, `${para(lead)}${para(when)}${para(s.ifNotYou)}`, s.footer)
  return { subject: s.subject, text, html }
}
