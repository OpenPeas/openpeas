// Google's real-phone check (Play Integrity, standard request): the build is one Google Play recognizes, running on a Google-certified phone, and is bound to the name being claimed this time.
// https://developer.android.com/google/play/integrity/standard、/verdicts
// "How many IDs this phone has claimed" cannot be counted on Android: Google's device recall was still in beta in 2026-12 and needs Google Play billing to apply, which we do not have. We rely on email and the other layers.
// With no service account configured, Android phones cannot claim yet (the answer is "this phone cannot claim an ID for now"). Not tried on a real phone.
import { createPrivateKey, type KeyObject, sign } from 'node:crypto'

export interface PlayConfig {
  /** The two fields we use from the service account's JSON key */
  clientEmail: string
  privateKeyPem: string
  packageName: string
}
export type HttpLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ status: number; json(): Promise<unknown> }>

const SCOPE = 'https://www.googleapis.com/auth/playintegrity'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
/** How old a result may be at most */
const FRESH_MS = 10 * 60_000
const b64u = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url')

export function playConfigFrom(json: string, packageName: string): PlayConfig {
  let j: { client_email?: unknown; private_key?: unknown }
  try {
    j = JSON.parse(json)
  } catch {
    throw new Error('PLAY_INTEGRITY_KEY_FILE must be a Google service account JSON')
  }
  if (typeof j.client_email !== 'string' || typeof j.private_key !== 'string')
    throw new Error('PLAY_INTEGRITY_KEY_FILE must contain client_email and private_key')
  createPrivateKey(j.private_key)
  return { clientEmail: j.client_email, privateKeyPem: j.private_key, packageName }
}

export class PlayIntegrity {
  private key: KeyObject
  private c: PlayConfig
  private now: () => number
  private http: HttpLike
  private access: { token: string; until: number } | null = null
  constructor(c: PlayConfig, now: () => number, http: HttpLike = fetch as unknown as HttpLike) {
    this.c = c
    this.key = createPrivateKey(c.privateKeyPem)
    this.now = now
    this.http = http
  }
  private async token(): Promise<string> {
    if (this.access && this.access.until > this.now()) return this.access.token
    const iat = Math.floor(this.now() / 1000)
    const data = `${b64u({ alg: 'RS256', typ: 'JWT' })}.${b64u({ iss: this.c.clientEmail, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 })}`
    const jwt = `${data}.${sign('sha256', Buffer.from(data), this.key).toString('base64url')}`
    const r = await this.http(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }).toString(),
      signal: AbortSignal.timeout(10_000),
    })
    const j = (await r.json()) as { access_token?: string; expires_in?: number }
    if (r.status !== 200 || !j.access_token) throw new Error(`Google token request returned ${r.status}`)
    this.access = { token: j.access_token, until: this.now() + Math.max(60, (j.expires_in ?? 3600) - 120) * 1000 }
    return this.access.token
  }

  /** requestHash: the string the phone sent when it asked for this result. strong: accept only the highest tier (hardware-backed and recent system update) */
  async verify(integrityToken: string, requestHash: string, strong: boolean): Promise<{ ok: true } | { ok: false; why: string }> {
    const no = (why: string) => ({ ok: false as const, why })
    const r = await this.http(
      `https://playintegrity.googleapis.com/v1/${encodeURIComponent(this.c.packageName)}:decodeIntegrityToken`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${await this.token()}`, 'content-type': 'application/json' },
        body: JSON.stringify({ integrity_token: integrityToken }),
        signal: AbortSignal.timeout(10_000),
      },
    )
    // 4xx means this result is invalid; 5xx and rate limiting are Google's side
    if (r.status >= 400 && r.status < 500 && r.status !== 429 && r.status !== 401 && r.status !== 403) return no('token')
    if (r.status !== 200) throw new Error(`Play Integrity ${r.status}`)
    const v = ((await r.json()) as { tokenPayloadExternal?: Record<string, any> }).tokenPayloadExternal
    const req = v?.requestDetails
    if (req?.requestPackageName !== this.c.packageName || req?.requestHash !== requestHash) return no('binding')
    const age = this.now() - Number(req.timestampMillis)
    if (!(Math.abs(age) <= FRESH_MS)) return no('old')
    if (v?.appIntegrity?.appRecognitionVerdict !== 'PLAY_RECOGNIZED' || v.appIntegrity.packageName !== this.c.packageName) return no('app')
    const labels: unknown = v.deviceIntegrity?.deviceRecognitionVerdict
    if (!Array.isArray(labels) || !labels.includes(strong ? 'MEETS_STRONG_INTEGRITY' : 'MEETS_DEVICE_INTEGRITY')) return no('device')
    return { ok: true }
  }
}
