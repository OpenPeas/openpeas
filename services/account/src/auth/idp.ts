// Identity provider id_token verification (Apple, Google, BE-09). Only RS256; find the public key by kid; check signature, issuer, audience, expiry, iat, nbf and azp.
// Production: keys are fetched from the official URL (OFFICIAL), cached, refreshed with a rate limit when the kid is unknown, and sign-in is rejected (not let through) if they cannot be fetched.
// The audience (Apple bundle ID or service ID, Google client ID) is deployment configuration; if not configured, that sign-in method is not offered.
// Tests and local development: a test key file can be used (IDP_TEST_JWKS, refused at startup in production, see BE-41); signature verification goes through the same code.
import { createPublicKey, type KeyObject, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { unauth } from '../errors.ts'

export type Provider = 'apple' | 'google'

// Official URLs and issuers. Sources:
//   Apple：developer.apple.com「Fetch Apple's public key for verifying token signature」「Verifying a user」，
//          https://appleid.apple.com/.well-known/openid-configuration (issuer, jwks_uri, RS256 only).
//   Google：developers.google.com/identity/openid-connect/openid-connect「Validating an ID token」，
//          https://accounts.google.com/.well-known/openid-configuration (jwks_uri, RS256 only);
//          the issuer appears in two forms (accounts.google.com, https://accounts.google.com).
export const OFFICIAL: Record<Provider, { jwksUrl: string; issuers: string[] }> = {
  apple: { jwksUrl: 'https://appleid.apple.com/auth/keys', issuers: ['https://appleid.apple.com'] },
  google: {
    jwksUrl: 'https://www.googleapis.com/oauth2/v3/certs',
    issuers: ['https://accounts.google.com', 'accounts.google.com'],
  },
}

/** Fetch the key set: returns the status code, Cache-Control and body. Injectable (tests do not use the network). */
export type JwksFetch = (url: string) => Promise<{ status: number; cacheControl: string | null; body: string }>

const FETCH_TIMEOUT_MS = 5000
const MAX_JWKS_BYTES = 64 * 1024

/**
 * The real implementation of fetching the key set: the whole request (connect, wait for headers, read body) is limited to timeoutMs; the body is limited to maxBytes,
 * if Content-Length says it exceeds the limit it is not read, and without a length it is counted as it is read and the connection is dropped at once when exceeded (not fully read into memory); redirects are not followed.
 */
export function makeJwksFetch(o: { timeoutMs: number; maxBytes: number }): JwksFetch {
  return async (url) => {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(new Error('Key set fetch timed out')), o.timeoutMs)
    try {
      const res = await fetch(url, { signal: ac.signal, redirect: 'error' })
      const declared = Number(res.headers.get('content-length') ?? '')
      if (Number.isFinite(declared) && declared > o.maxBytes) throw new Error('Key set too large')
      const chunks: Buffer[] = []
      let size = 0
      if (res.body) {
        const reader = res.body.getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          size += value.byteLength
          if (size > o.maxBytes) throw new Error('Key set too large')
          chunks.push(Buffer.from(value))
        }
      }
      return {
        status: res.status,
        cacheControl: res.headers.get('cache-control'),
        body: Buffer.concat(chunks).toString('utf8'),
      }
    } finally {
      clearTimeout(timer)
      // On error (too large, timeout) drop the connection and stop receiving the other side's data
      ac.abort()
    }
  }
}

export const defaultJwksFetch: JwksFetch = makeJwksFetch({ timeoutMs: FETCH_TIMEOUT_MS, maxBytes: MAX_JWKS_BYTES })

// Cache time: from the max-age of Cache-Control, clamped between 5 minutes and 24 hours; if absent or caching is forbidden (Apple uses no-store) use 1 hour.
const MIN_TTL_MS = 5 * 60 * 1000
const MAX_TTL_MS = 24 * 60 * 60 * 1000
const DEFAULT_TTL_MS = 60 * 60 * 1000
// Two fetches are at least this far apart (unknown kid and a failed last fetch both count), so nobody can use made-up kids to make us hammer the official URL.
export const MIN_REFETCH_MS = 60 * 1000

function ttlFrom(cacheControl: string | null): number {
  const m = /(?:^|,)\s*max-age\s*=\s*(\d+)/i.exec(cacheControl ?? '')
  if (!m) return DEFAULT_TTL_MS
  return Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, Number(m[1]) * 1000))
}

/** Accept only RSA keys for RS256 signatures; anything else (symmetric keys, other algorithms, encryption keys) is never used. */
function parseKeys(body: string): Map<string, KeyObject> {
  const data = JSON.parse(body) as { keys?: unknown }
  const out = new Map<string, KeyObject>()
  if (!data || !Array.isArray(data.keys)) return out
  for (const k of data.keys as Record<string, unknown>[]) {
    if (!k || typeof k !== 'object') continue
    if (k.kty !== 'RSA' || typeof k.kid !== 'string' || typeof k.n !== 'string' || typeof k.e !== 'string') continue
    if (k.alg !== undefined && k.alg !== 'RS256') continue
    if (k.use !== undefined && k.use !== 'sig') continue
    try {
      out.set(k.kid, createPublicKey({ key: { kty: 'RSA', n: k.n, e: k.e }, format: 'jwk' }))
    } catch {
      // Skip bad keys
    }
  }
  return out
}

/** Cache of one official key set. If it cannot be fetched, treat as having no keys (the caller rejects sign-in). */
export class JwksCache {
  private keys = new Map<string, KeyObject>()
  private expiresAt = 0
  private lastAttempt = Number.NEGATIVE_INFINITY
  private inflight: Promise<void> | null = null

  private readonly url: string
  private readonly fetchJwks: JwksFetch
  private readonly now: () => number
  private readonly warn: (msg: string) => void

  constructor(url: string, fetchJwks: JwksFetch, now: () => number, warn: (msg: string) => void) {
    this.url = url
    this.fetchJwks = fetchJwks
    this.now = now
    this.warn = warn
  }

  async keyFor(kid: string): Promise<KeyObject | null> {
    const cached = this.now() < this.expiresAt ? this.keys.get(kid) : undefined
    if (cached) return cached
    // A fetch is already in flight (a cold start, or sign-ins arriving at cache expiry): wait for it to finish and then look, instead of treating it as "just fetched" and rejecting
    if (this.inflight) await this.inflight
    // Expired, or unknown kid: fetch with a rate limit
    else if (this.now() - this.lastAttempt >= MIN_REFETCH_MS) await this.refresh()
    if (this.now() >= this.expiresAt) return null // an expired key set is not used
    return this.keys.get(kid) ?? null
  }

  private refresh(): Promise<void> {
    if (!this.inflight) {
      this.lastAttempt = this.now()
      this.inflight = this.load().finally(() => {
        this.inflight = null
      })
    }
    return this.inflight
  }

  private async load(): Promise<void> {
    try {
      const r = await this.fetchJwks(this.url)
      if (r.status !== 200) throw new Error(`Status code ${r.status}`)
      const keys = parseKeys(r.body)
      if (keys.size === 0) throw new Error('No usable key in the key set')
      this.keys = keys
      this.expiresAt = this.now() + ttlFrom(r.cacheControl)
    } catch (e) {
      // Old keys are not cleared: unexpired ones are still usable; an expired one is never used by keyFor
      this.warn(`Failed to fetch identity provider keys (${this.url}): ${String((e as Error)?.message ?? e).slice(0, 120)}`)
    }
  }
}

export interface VerifiedIdentity {
  subject: string
  /** An invalid format or too long counts as absent (null). Already lowercased. */
  email: string | null
  emailVerified: boolean
  privateRelay: boolean
  /** Google's hd (workspace domain), lowercased; absent, empty or non-string is null. */
  hostedDomain: string | null
  /** The nonce in the id_token: a non-string or one over 200 characters counts as absent */
  nonce: string | null
  /** The audience that matched (which one in the configuration): used as client_id when Apple exchanges the token */
  audience: string
}

// Same format as the email sign-in (EMAIL in routes.ts), at most 254
const IDP_EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/
// iat and nbf allow the other side's clock to be this many seconds ahead of ours (seconds)
export const CLOCK_SKEW_SEC = 60

/**
 * Whether it can be merged automatically into an existing account with the same email:
 * only Google, email verified, and either @gmail.com or with hd (a workspace domain; the email domain must be hd or a subdomain of it) are merged;
 * Apple is never merged; hidden emails are not merged.
 */
export function trustedForMerge(provider: Provider, id: VerifiedIdentity): boolean {
  if (provider !== 'google') return false
  if (!id.email || !id.emailVerified || id.privateRelay) return false
  if (id.email.endsWith('@gmail.com')) return true
  // With hd: the email domain must be hd itself or a subdomain (so someone from another workspace cannot merge in with an email outside their own domain)
  if (id.hostedDomain === null) return false
  const domain = id.email.slice(id.email.lastIndexOf('@') + 1)
  return domain === id.hostedDomain || domain.endsWith(`.${id.hostedDomain}`)
}

export interface IdTokenVerifier {
  verify(token: string, nowMs: number): Promise<VerifiedIdentity>
}

/** Verify an id_token: only RS256, key found by kid; it passes only if signature, issuer, audience, expiry, sub, iat, nbf and azp are all right. */
export function makeVerifier(
  provider: Provider,
  audiences: string[],
  keyFor: (kid: string) => Promise<KeyObject | null>,
): IdTokenVerifier {
  const auds = audiences.filter((a) => a.length > 0)
  if (auds.length === 0) throw new Error('This sign-in method cannot be offered without an audience configured')
  return {
    async verify(token, nowMs) {
      const parts = token.split('.')
      if (parts.length !== 3) throw unauth()
      const [h, p, s] = parts
      let header: any
      let payload: any
      try {
        header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'))
        payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'))
      } catch {
        throw unauth()
      }
      if (!header || !payload || typeof payload !== 'object') throw unauth()
      if (
        header.alg !== 'RS256' ||
        typeof header.kid !== 'string' ||
        header.kid.length === 0 ||
        header.kid.length > 200
      )
        throw unauth()

      const key = await keyFor(header.kid)
      if (!key) throw unauth()
      const ok = verify('sha256', Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'))
      if (!ok) throw unauth()

      if (!OFFICIAL[provider].issuers.includes(payload.iss)) throw unauth()
      const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
      const matched = aud.find((a: unknown) => typeof a === 'string' && auds.includes(a)) as string | undefined
      if (!matched) throw unauth()
      if (typeof payload.exp !== 'number' || payload.exp * 1000 <= nowMs) throw unauth('Credential expired')
      if (typeof payload.sub !== 'string' || payload.sub.length === 0) throw unauth()
      // iat is required (per OIDC) and must not be in the future; nbf, if present, must have been reached. Both allow 60 seconds of clock skew.
      const nowSec = nowMs / 1000
      if (typeof payload.iat !== 'number' || payload.iat > nowSec + CLOCK_SKEW_SEC) throw unauth()
      if (payload.nbf !== undefined && (typeof payload.nbf !== 'number' || payload.nbf > nowSec + CLOCK_SKEW_SEC))
        throw unauth()
      // azp (the authorized client; Google Android sends it, as does the multi-audience case): if present it must be one of the configured audiences
      if (payload.azp !== undefined && !(typeof payload.azp === 'string' && auds.includes(payload.azp))) throw unauth()

      const rawEmail = typeof payload.email === 'string' ? payload.email.toLowerCase() : null
      const email = rawEmail && rawEmail.length <= 254 && IDP_EMAIL.test(rawEmail) ? rawEmail : null
      // Official field: Google uses a boolean, Apple a boolean or the string "true"/"false". Absent means not verified.
      const emailVerified = payload.email_verified === true || payload.email_verified === 'true'
      const privateRelay =
        payload.is_private_email === true ||
        payload.is_private_email === 'true' ||
        (email?.endsWith('@privaterelay.appleid.com') ?? false)
      const hostedDomain = typeof payload.hd === 'string' && payload.hd.length > 0 ? payload.hd.toLowerCase() : null
      const nonce = typeof payload.nonce === 'string' && payload.nonce.length <= 200 ? payload.nonce : null
      return { subject: payload.sub, email, emailVerified, privateRelay, hostedDomain, nonce, audience: matched }
    },
  }
}

export interface VerifierConfig {
  loginMethods?: string[]
  appleClientIds?: string[]
  googleClientIds?: string[]
  idpTestJwks?: string
  idpFetch?: JwksFetch
}

/**
 * Build the verifiers for the sign-in methods enabled by configuration. A method that is not enabled (not listed in LOGIN_METHODS) or has no audience is not installed, and the route returns 401.
 * With a test key file (non-production only, BE-41) use the keys and audiences from the file; otherwise the official key set and the configured audiences.
 */
export function makeVerifiers(
  c: VerifierConfig,
  now: () => number,
  warn: (msg: string) => void,
): Partial<Record<Provider, IdTokenVerifier>> {
  const methods = c.loginMethods ?? ['email']
  const out: Partial<Record<Provider, IdTokenVerifier>> = {}
  const testKeys = c.idpTestJwks
    ? (JSON.parse(readFileSync(c.idpTestJwks, 'utf8')) as Partial<
        Record<Provider, { kid: string; audience: string; jwk: Record<string, string> }>
      >)
    : null
  for (const provider of ['apple', 'google'] as const) {
    if (!methods.includes(provider)) continue
    if (testKeys) {
      const entry = testKeys[provider]
      if (!entry) continue
      const keys = parseKeys(JSON.stringify({ keys: [{ ...entry.jwk, kid: entry.kid }] }))
      out[provider] = makeVerifier(provider, [entry.audience], async (kid) => keys.get(kid) ?? null)
      continue
    }
    const audiences = (provider === 'apple' ? c.appleClientIds : c.googleClientIds) ?? []
    if (audiences.filter(Boolean).length === 0) continue
    const cache = new JwksCache(OFFICIAL[provider].jwksUrl, c.idpFetch ?? defaultJwksFetch, now, warn)
    out[provider] = makeVerifier(provider, audiences, (kid) => cache.keyFor(kid))
  }
  return out
}
