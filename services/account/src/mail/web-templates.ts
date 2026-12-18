// Five notification e-mails for web visitors (S6a). None carries chat content; the last two links unsubscribe.
// Six languages; same layout as the other mails (page and para in templates.ts). owner is the owner's name (the caller
// stripped . / : @ \), title is the name of the thing.
import { S, P } from './i18n/web-templates.ts'
import { escapeHtml, type MailLang, page, para, type RenderedMail } from './templates.ts'

export type WebMailKind = 'reply' | 'request' | 'ask_accepted' | 'ask_declined' | 'broadcast'

export function renderWebMail(m: {
  kind: WebMailKind
  owner: string
  link: string
  unsubscribeOwner: string
  unsubscribeAll: string
  title: string | null
  lang: MailLang
}): RenderedMail {
  const s = S[m.lang]
  const k = s[m.kind]
  const subject = k.subject(m.owner)
  const body = k.body(m.owner, m.title)
  const a = (url: string, text: string, style: string) => `<a href="${escapeHtml(url)}" style="${style}">${escapeHtml(text)}</a>`
  const text = [
    body,
    ...(k.button ? ['', `${k.button}: ${m.link}`] : []),
    '',
    `${s.offOwner(m.owner)}: ${m.unsubscribeOwner}`,
    `${s.offAll}: ${m.unsubscribeAll}`,
    '',
    s.footer,
    '',
  ].join('\n')
  const button = k.button
    ? `<p style="margin:0 0 16px;">${a(m.link, k.button, 'display:inline-block;padding:12px 24px;border-radius:999px;background:#1c1917;color:#ffffff;text-decoration:none;font-weight:600;')}</p>`
    : ''
  const off = `<p style="margin:32px 0 0;font-size:13px;">${a(m.unsubscribeOwner, s.offOwner(m.owner), 'color:#78716c;')}<br>${a(m.unsubscribeAll, s.offAll, 'color:#78716c;')}</p>`
  return { subject, text, html: page(m.lang, subject, `${para(body)}${button}${off}`, s.footer) }
}

/** The two button styles the product uses: the primary one is solid orange with near-black text; the secondary one is pale orange */
const BTN = 'display:inline-block;padding:12px 28px;border:0;border-radius:999px;font:inherit;font-size:17px;line-height:22px;text-decoration:none;cursor:pointer;'
const MAIN = `${BTN}background:#f28a24;color:#1d1c1a;font-weight:700;`
const SOFT = `${BTN}background:#fbecdd;color:#b4530c;font-weight:600;`
export function renderUnsubscribePage(m: { lang: MailLang; all: boolean; done: boolean }): string {
  const s = P[m.lang]
  const home = `https://openpeas.com${m.lang === 'zh-CN' ? '/zh/' : '/'}`
  const body = m.done
    ? `${para(s.done)}<a href="${home}" rel="noopener noreferrer" style="${SOFT}">${escapeHtml(s.home)}</a>`
    : `${para(m.all ? s.all : s.one)}<form method="post"><button type="submit" style="${MAIN}">${escapeHtml(s.button)}</button></form>`
  return page(m.lang, s.title, body, 'OpenPeas')
}
