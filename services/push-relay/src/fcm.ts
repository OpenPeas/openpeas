// Android push: FCM HTTP v1 (architecture-people 11.2).
// Always data only (no notification), priority high: the app receives the data, fetches from the mailbox, decrypts, and posts the notification on its own channel;
// if it cannot fetch, it uses the default text in data (title and body are the fixed sentences from texts.ts, carrying no content).
// Auth: the Firebase project's service-account JSON (client_email, private_key, project_id); a JWT signed with the private key is exchanged for an OAuth access token, cached for 50 minutes.
// Without a service account nothing is sent (result disabled). Delivery on real devices has not been tested.
import { createPrivateKey, type KeyObject, sign } from 'node:crypto'
import type { SendResult } from './apns.ts'

export interface FcmConfig {
  projectId: string
  clientEmail: string
  privateKeyPem: string
}

/** One message to FCM: all values in data must be strings (an FCM requirement) */
export interface FcmMessage {
  token: string
  data: Record<string, string>
  /** Seconds, FCM allows at most 28 days; 1 day for the four contact kinds, 10 minutes for the original five (same expiry as APNs) */
  ttlSec: number
}

export interface FcmSender {
  send(m: FcmMessage): Promise<SendResult>
}

/** No service account configured: nothing is sent */
export class NoFcm implements FcmSender {
  async send(): Promise<SendResult> {
    return 'disabled'
  }
}

/** Read the service-account JSON (the file generated under "Service accounts" in the Firebase console). Throws if invalid; the error carries no content. */
export function fcmConfigFromJson(raw: string): FcmConfig {
  let j: Record<string, unknown>
  try {
    j = JSON.parse(raw) as Record<string, unknown>
  } catch {
    throw new Error('FCM service account is not JSON')
  }
  const projectId = j.project_id
  const clientEmail = j.client_email
  const privateKeyPem = j.private_key
  if (typeof projectId !== 'string' || !/^[a-z0-9-]{4,64}$/.test(projectId)) throw new Error('FCM service account is missing project_id')
  if (typeof clientEmail !== 'string' || !clientEmail.includes('@')) throw new Error('FCM service account is missing client_email')
  if (typeof privateKeyPem !== 'string') throw new Error('FCM service account is missing private_key')
  try {
    createPrivateKey(privateKeyPem)
  } catch {
    throw new Error('FCM service account private_key cannot be parsed')
  }
  return { projectId, clientEmail, privateKeyPem }
}

const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const FCM_HOST = 'https://fcm.googleapis.com'
/** How long before the access token is exchanged again (Google issues 1 hour) */
export const FCM_TOKEN_REUSE_MS = 50 * 60_000

/**
 * How FCM results are interpreted (https://firebase.google.com/docs/reference/fcm/rest/v1/ErrorCode):
 * only a revoked token itself counts as gone (the relay deletes the registration): 404, or error code UNREGISTERED.
 * Anything else (400 INVALID_ARGUMENT is mostly a bad request body, 403 SENDER_ID_MISMATCH is a wrong project, 429, 5xx) counts as failed and is not deleted,
 * so one misconfiguration cannot wipe every token.
 */
export function fcmOutcome(status: number, errorCode: string): SendResult {
  if (status === 200) return 'sent'
  if (status === 404 || errorCode === 'UNREGISTERED') return 'gone'
  return 'failed'
}

export class HttpFcm implements FcmSender {
  private key: KeyObject
  private access: { token: string; at: number } | null = null
  private c: FcmConfig
  private o: { host?: string; tokenUrl?: string; timeoutMs?: number; now: () => number; log: (msg: string) => void }
  constructor(
    c: FcmConfig,
    o: { host?: string; tokenUrl?: string; timeoutMs?: number; now: () => number; log: (msg: string) => void },
  ) {
    this.c = c
    this.o = o
    this.key = createPrivateKey(c.privateKeyPem)
  }

  private async fetchJson(url: string, init: RequestInit): Promise<{ status: number; body: Record<string, unknown> }> {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), this.o.timeoutMs ?? 10_000)
    try {
      const r = await fetch(url, { ...init, signal: ctl.signal })
      const text = await r.text()
      let body: Record<string, unknown> = {}
      try {
        body = text ? (JSON.parse(text) as Record<string, unknown>) : {}
      } catch {
        body = {}
      }
      return { status: r.status, body }
    } finally {
      clearTimeout(timer)
    }
  }

  /** OAuth access token: obtained by signing a JWT (RS256) with the service account's private key, cached for 50 minutes */
  private async bearer(): Promise<string | null> {
    const now = this.o.now()
    if (this.access && now - this.access.at < FCM_TOKEN_REUSE_MS) return this.access.token
    const tokenUrl = this.o.tokenUrl ?? TOKEN_URL
    const enc = (x: object) => Buffer.from(JSON.stringify(x)).toString('base64url')
    const iat = Math.floor(now / 1000)
    const head = enc({ alg: 'RS256', typ: 'JWT' })
    const claims = enc({ iss: this.c.clientEmail, scope: SCOPE, aud: tokenUrl, iat, exp: iat + 3600 })
    const sig = sign('sha256', Buffer.from(`${head}.${claims}`), this.key).toString('base64url')
    const r = await this.fetchJson(tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: `${head}.${claims}.${sig}`,
      }).toString(),
    })
    const token = r.body.access_token
    if (r.status !== 200 || typeof token !== 'string') {
      this.o.log(`fcm access token exchange failed: status ${r.status}`)
      return null
    }
    this.access = { token, at: now }
    return token
  }

  async send(m: FcmMessage): Promise<SendResult> {
    try {
      const bearer = await this.bearer()
      if (!bearer) return 'failed'
      const host = this.o.host ?? FCM_HOST
      const r = await this.fetchJson(`${host}/v1/projects/${this.c.projectId}/messages:send`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
        body: JSON.stringify({
          message: { token: m.token, data: m.data, android: { priority: 'HIGH', ttl: `${m.ttlSec}s` } },
        }),
      })
      // Access token rejected: exchange again next time
      if (r.status === 401) this.access = null
      const err = (r.body.error ?? {}) as { details?: { errorCode?: string }[] }
      const code = (err.details ?? []).map((d) => d.errorCode ?? '').find((c) => c) ?? ''
      const out = fcmOutcome(r.status, code)
      if (out !== 'sent') this.o.log(`fcm ${out}: status ${r.status} ${code}`)
      return out
    } catch (e) {
      this.o.log(`fcm failed: ${(e as Error).name}`)
      return 'failed'
    }
  }
}
