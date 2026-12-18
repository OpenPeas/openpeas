// SES bounce and complaint notifications (pushed through Amazon SNS): permanently bounced and complaining addresses are recorded in mail_suppressions and never mailed again.
//
// This is the hosted implementation, used only by official hosting: it accepts requests only when SES_EVENTS_TOPIC_ARN is set;
// self-hosted installs leave it unset and this endpoint answers 401 (like a disabled Apple login); nothing depends on AWS.
//
// The endpoint has no login; the credential is the SNS signature (AWS docs "Verifying the signatures of Amazon SNS messages"):
//   - TopicArn must be exactly the configured one;
//   - SigningCertURL must be https://sns.<region>.amazonaws.com/….pem (no redirects, time and size limits, cached by URL);
//   - take the fixed fields for the message type, build the string to sign, and verify Signature with the public key in the certificate (SignatureVersion 1 = SHA1, 2 = SHA256);
//   - a SubscriptionConfirmation, once its signature is verified, is confirmed by a GET to its SubscribeURL (again only sns.<region>.amazonaws.com).
// Anything that fails verification is a 401 unauthenticated (the signature is the credential) without saying which step; a missing topic is also 401. Logs never contain e-mail addresses.
import { createVerify, X509Certificate } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../context.ts'
import { q, rateHit } from '../db.ts'
import { ApiError, bad, unauth } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { keyedHash } from '../security/crypto.ts'

/** Maximum size in bytes of an SNS envelope (an SES bounce event with the original headers is a few KB; leave plenty of room) */
export const SES_EVENTS_BODY_MAX = 256 * 1024
const SNS_HOST = /^sns\.[a-z]{2}(?:-[a-z]+)+-\d\.amazonaws\.com$/
export const TOPIC_ARN = /^arn:aws:sns:[a-z]{2}(?:-[a-z]+)+-\d:\d{12}:[A-Za-z0-9_-]{1,256}$/

/** Fetch the certificate: returns PEM text. Injectable (tests do not use the network). */
export type CertFetch = (url: string) => Promise<string>
/** Confirm the subscription: GET SubscribeURL, a 2xx counts as success. Injectable. */
export type ConfirmFetch = (url: string) => Promise<number>

const FETCH_TIMEOUT_MS = 5000
const CERT_MAX_BYTES = 16 * 1024

async function limitedGet(url: string, maxBytes: number): Promise<{ status: number; body: string }> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(url, { signal: ac.signal, redirect: 'error' })
    const chunks: Buffer[] = []
    let size = 0
    if (res.body) {
      const reader = res.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > maxBytes) throw new Error('Too large')
        chunks.push(Buffer.from(value))
      }
    }
    return { status: res.status, body: Buffer.concat(chunks).toString('utf8') }
  } finally {
    clearTimeout(timer)
    ac.abort()
  }
}

export const defaultCertFetch: CertFetch = async (url) => {
  const r = await limitedGet(url, CERT_MAX_BYTES)
  if (r.status !== 200) throw new Error(`Status code ${r.status}`)
  return r.body
}
export const defaultConfirmFetch: ConfirmFetch = async (url) => (await limitedGet(url, 64 * 1024)).status

/** Accept only addresses under https://sns.<region>.amazonaws.com (no user info, no port). */
export function isSnsUrl(raw: unknown, pathEndsWith?: string): raw is string {
  if (typeof raw !== 'string' || raw.length > 2048) return false
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return false
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !SNS_HOST.test(u.hostname)) return false
  return pathEndsWith ? u.pathname.endsWith(pathEndsWith) : true
}

/** String to sign (the field order AWS documents for each message type; omit the Subject pair if there is none). */
export function stringToSign(m: Record<string, unknown>): string | null {
  const keys =
    m.Type === 'Notification'
      ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type']
      : m.Type === 'SubscriptionConfirmation' || m.Type === 'UnsubscribeConfirmation'
        ? ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type']
        : null
  if (!keys) return null
  let out = ''
  for (const k of keys) {
    const v = m[k]
    if (v === undefined && k === 'Subject') continue
    if (typeof v !== 'string') return null
    out += `${k}\n${v}\n`
  }
  return out
}

/** Pick the addresses to stop mailing from an SES event: permanent bounces and complaints. Transient bounces (mailbox full etc.) do not count. */
export function suppressionsFrom(message: string): { email: string; reason: 'bounce' | 'complaint' }[] {
  let ev: any
  try {
    ev = JSON.parse(message)
  } catch {
    return []
  }
  if (!ev || typeof ev !== 'object') return []
  // Configuration-set events carry eventType, identity notifications carry notificationType; accept both
  const type = ev.eventType ?? ev.notificationType
  const out: { email: string; reason: 'bounce' | 'complaint' }[] = []
  const add = (list: unknown, reason: 'bounce' | 'complaint') => {
    if (!Array.isArray(list)) return
    for (const r of list.slice(0, 100)) {
      const a = typeof r?.emailAddress === 'string' ? r.emailAddress.trim() : ''
      // For the "Name <a@b>" form, take what is inside the angle brackets
      const m = /<([^<>\s]+@[^<>\s]+)>\s*$/.exec(a)
      const email = (m ? m[1] : a).toLowerCase()
      if (email.length > 0 && email.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(email)) out.push({ email, reason })
    }
  }
  if (type === 'Bounce' && ev.bounce?.bounceType === 'Permanent') add(ev.bounce.bouncedRecipients, 'bounce')
  if (type === 'Complaint') add(ev.complaint?.complainedRecipients, 'complaint')
  return out
}

export function registerSesEventRoutes(
  app: FastifyInstance,
  ctx: Ctx,
  opts: { certFetch?: CertFetch; confirmFetch?: ConfirmFetch } = {},
): void {
  const certFetch = opts.certFetch ?? defaultCertFetch
  const confirmFetch = opts.confirmFetch ?? defaultConfirmFetch
  const certs = new Map<string, { pem: string; at: number }>()
  const CERT_TTL_MS = 24 * 3600 * 1000

  async function verified(m: Record<string, unknown>): Promise<boolean> {
    const text = stringToSign(m)
    if (text === null) return false
    if (m.SignatureVersion !== '1' && m.SignatureVersion !== '2') return false
    if (typeof m.Signature !== 'string' || !isSnsUrl(m.SigningCertURL, '.pem')) return false
    // Accept only the fixed AWS certificate file name, so nobody can make us fetch a different path each time
    if (!/^\/SimpleNotificationService-[0-9a-f]{16,64}\.pem$/.test(new URL(m.SigningCertURL).pathname)) return false
    const url = m.SigningCertURL
    let hit = certs.get(url)
    if (!hit || ctx.now() - hit.at > CERT_TTL_MS) {
      try {
        const pem = await certFetch(url)
        // Must be a certificate (not just any public key) and currently valid
        const x = new X509Certificate(pem)
        const now = new Date(ctx.now())
        // Allow 5 minutes of clock skew
        const skew = 5 * 60 * 1000
        if (
          new Date(x.validFrom).getTime() > now.getTime() + skew ||
          new Date(x.validTo).getTime() < now.getTime() - skew
        )
          return false
        hit = { pem, at: ctx.now() }
        if (certs.size > 50) certs.clear()
        certs.set(url, hit)
      } catch {
        return false
      }
    }
    try {
      const v = createVerify(m.SignatureVersion === '1' ? 'RSA-SHA1' : 'RSA-SHA256')
      v.update(text, 'utf8')
      return v.verify(new X509Certificate(hit.pem).publicKey, Buffer.from(m.Signature, 'base64'))
    } catch {
      return false
    }
  }

  app.post('/v1/mail/ses-events', { bodyLimit: SES_EVENTS_BODY_MAX }, async (req, reply) => {
    // SNS pushes with Content-Type text/plain and a JSON body: parse it here and validate the fields as usual (other endpoints answer 400 to text/plain, BE-45)
    if (typeof req.body === 'string') {
      try {
        req.body = JSON.parse(req.body)
      } catch {
        throw bad('Request body must be a JSON object')
      }
    }
    checkInput(req)
    // No topic configured (self-hosted): answer 401 like a disabled Apple login and do nothing
    const topic = ctx.config.sesEventsTopicArn
    if (!topic) throw unauth('This server does not accept SES notifications')
    // Rate limit by source (SNS pushes far fewer per minute; this stops requests with random signatures from making us verify and fetch certificates repeatedly)
    const lim = await rateHit(ctx.db, `ip-ses:${ctx.clientIp(req)}`, 600, 60_000, ctx.now())
    if (!lim.allowed) throw new ApiError(429, 'rate_limited', 'Too many requests', lim.resetSec)
    const m = req.body as Record<string, unknown>
    if (m.TopicArn !== topic) throw unauth('Bad signature')
    if (!(await verified(m))) throw unauth('Bad signature')

    if (m.Type === 'SubscriptionConfirmation') {
      if (!isSnsUrl(m.SubscribeURL)) throw unauth('Bad signature')
      const status = await confirmFetch(m.SubscribeURL).catch(() => 0)
      req.log.info({ ok: status >= 200 && status < 300 }, 'SES bounce notification: confirming SNS subscription')
      if (status < 200 || status >= 300) throw new ApiError(500, 'internal', 'Subscription confirmation failed')
      return reply.code(204).send()
    }
    if (m.Type === 'UnsubscribeConfirmation') return reply.code(204).send()

    const list = suppressionsFrom(String(m.Message))
    const now = ctx.now()
    for (const s of list) {
      await q(
        ctx.db,
        `INSERT INTO mail_suppressions (email_hash, reason, created_at_ms) VALUES ($1, $2, $3)
         ON CONFLICT (email_hash) DO UPDATE SET reason = CASE WHEN EXCLUDED.reason = 'complaint' THEN 'complaint' ELSE mail_suppressions.reason END,
           created_at_ms = EXCLUDED.created_at_ms`,
        [keyedHash(ctx.config.dataKey, s.email), s.reason, now],
      )
    }
    req.log.info({ suppressed: list.length }, 'SES bounce notification')
    return reply.code(204).send()
  })
}
