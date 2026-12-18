// How a mailbox is treated when claiming an ID (anti-mass-registration layers 2 and 3): several spellings of one mailbox count as one; public mail providers are not limited per domain; disposable mailboxes are refused.
import { readFileSync } from 'node:fs'

const lines = (file: string): Set<string> =>
  new Set(
    readFileSync(new URL(file, import.meta.url), 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l !== '' && !l.startsWith('#')),
  )
const PUBLIC = lines('public-mail.txt')
const THROWAWAY = lines('throwaway-mail.txt')
const GMAIL = new Set(['gmail.com', 'googlemail.com'])

export const domainOf = (email: string): string => email.slice(email.lastIndexOf('@') + 1).toLowerCase()

/** Form used for comparison: lowercase, with the +suffix removed; for Gmail also remove dots */
export function sameMailbox(email: string): string {
  const at = email.lastIndexOf('@')
  const host = domainOf(email)
  let user = email.slice(0, at).toLowerCase()
  const plus = user.indexOf('+')
  if (plus > 0) user = user.slice(0, plus)
  if (GMAIL.has(host)) return `${user.replace(/\./g, '')}@gmail.com`
  return `${user}@${host}`
}
/** Mailboxes shared by millions of people: not limited per domain */
export const isPublicMail = (domain: string): boolean => PUBLIC.has(domain)
/** Disposable mailboxes: the domain or its parent domain is on the list */
export const isThrowaway = (domain: string): boolean => {
  const parts = domain.split('.')
  return parts.some((_, i) => i < parts.length - 1 && THROWAWAY.has(parts.slice(i).join('.')))
}

// Places where anyone can open subdomains: look one more label. Unlisted ones merge on two labels (this only merges more tightly, never misses)
const SHARED = new Set(
  (
    'co.uk org.uk ac.uk gov.uk me.uk com.au net.au org.au com.br com.cn net.cn org.cn com.hk com.mx com.sg com.tr com.tw co.in co.jp ne.jp or.jp co.kr co.nz co.za com.ar com.co com.my com.ph com.vn co.id co.il co.th in.th com.ua com.pl com.sa com.eg ' +
    'github.io gitlab.io vercel.app netlify.app pages.dev workers.dev web.app firebaseapp.com herokuapp.com onrender.com fly.dev railway.app deno.dev repl.co glitch.me surge.sh ngrok.io ngrok.app ngrok-free.app trycloudflare.com ts.net duckdns.org dyndns.org no-ip.org ddns.net hopto.org nip.io sslip.io azurewebsites.net cloudapp.net blogspot.com'
  ).split(' '),
)
/** Which domain a server counts under: switching subdomains does not help */
export function siteOf(server: string): string {
  return siteOfHost(new URL(server).hostname)
}
/** Which registered domain a domain (of a server or a mailbox) counts under: a@x1.evil.test and a@x2.evil.test are the same */
export function siteOfHost(raw: string): string {
  const host = raw.toLowerCase()
  if (host === 'localhost' || /^[\d.]+$/.test(host)) return host
  const parts = host.split('.')
  const n = SHARED.has(parts.slice(-2).join('.')) ? 3 : 2
  return parts.slice(-n).join('.')
}
