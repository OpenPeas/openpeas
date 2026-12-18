// One-time nonce, refresh tokens and revocation on account deletion for Apple and Google sign-in.
//
// nonce (M6): before signing in, the phone asks this server for a nonce (POST /v1/auth/nonce) and computes
//   sha256hex("couchship-idp-v1\n" + this server's address + "\n" + nonce)
// then hands that to Apple / Google to put in the id_token nonce; at sign-in it sends the raw nonce too. The server recomputes it with its own address (ACCOUNT_PUBLIC_URL)
// and lets it through only if it matches, the nonce was issued by itself, has not expired and has not been used (deleted in one step, atomically).
// So an id_token obtained by a malicious "self-hosted server" carries its own address and fails when forwarded to the official server; the same id_token can also be used only once (Q2).
//
// Revocation (App Store review requires revoking the Apple authorization when an account is deleted; Google likewise):
//   at sign-in the phone also hands over a one-time authorization code (Apple's authorization_code, Google's server_auth_code); the server exchanges it for a refresh token,
//   stores it encrypted with DATA_KEY in account_identities.idp_refresh_enc; on account deletion it is moved to idp_revocations (without the account id), revoked after commit,
//   failures are retried by the scheduled cleanup, and after 7 days without success it is given up (one log line).
// Only interfaces from the official documentation:
//   Apple：developer.apple.com/documentation/accountorganizationaldatasharing「Generate and validate tokens」「Revoke tokens」
//          「Creating a client secret」：POST https://appleid.apple.com/auth/oauth2/v2/token、/auth/oauth2/v2/revoke，
//          client_secret is an ES256 JWT (iss=Team ID, aud=https://appleid.apple.com, sub=client_id, max 6 months, we use 5 minutes).
//   Google：developers.google.com/identity/protocols/oauth2/web-server「Exchange authorization code」「Revoking a token」：
//          POST https://oauth2.googleapis.com/token、https://oauth2.googleapis.com/revoke。
// Tokens, authorization codes and nonces are never written to logs.
import { createHash, createPrivateKey, type KeyObject, randomBytes, sign } from 'node:crypto'
import type { Ctx } from '../context.ts'
import { q } from '../db.ts'
import { vaultDecrypt } from '../security/crypto.ts'

export const NONCE_TTL_MS = 10 * 60 * 1000
export const NONCE_PATTERN = /^[A-Za-z0-9_-]{43}$/

/** The nonce handed to Apple / Google: bound to this server's address. The phone computes it with the same formula. */
export function idpNonceClaim(serverOrigin: string, nonce: string): string {
  return createHash('sha256').update(`couchship-idp-v1\n${serverOrigin}\n${nonce}`, 'utf8').digest('hex')
}
export const nonceHash = (nonce: string) => createHash('sha256').update(nonce, 'utf8').digest('hex')
export const newNonce = () => randomBytes(32).toString('base64url')

/**
 * Canonical form of a server address (origin only): lowercase https://host, port 443 omitted, other ports kept, no path and no trailing /.
 * The account service address the phone connects with is written by the same rules.
 */
export function canonicalOrigin(raw: string): string | null {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  if (u.username || u.password || !u.hostname) return null
  return `${u.protocol}//${u.host.toLowerCase()}`
}

// ---------- Talking to Apple and Google ----------

/** Send a form POST. Injectable (tests do not use the network). */
export type IdpHttp = (url: string, form: Record<string, string>) => Promise<{ status: number; body: string }>

const HTTP_TIMEOUT_MS = 5000
const HTTP_MAX_BYTES = 64 * 1024

export const defaultIdpHttp: IdpHttp = async (url, form) => {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), HTTP_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
      signal: ac.signal,
      redirect: 'error',
    })
    const chunks: Buffer[] = []
    let size = 0
    if (res.body) {
      const reader = res.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > HTTP_MAX_BYTES) throw new Error('Response too large')
        chunks.push(Buffer.from(value))
      }
    }
    return { status: res.status, body: Buffer.concat(chunks).toString('utf8') }
  } finally {
    clearTimeout(timer)
    ac.abort()
  }
}

export const APPLE_TOKEN_URL = 'https://appleid.apple.com/auth/oauth2/v2/token'
export const APPLE_REVOKE_URL = 'https://appleid.apple.com/auth/oauth2/v2/revoke'
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
export const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke'

export interface AppleKey {
  teamId: string
  keyId: string
  key: KeyObject
}
export interface GoogleSecret {
  clientId: string
  clientSecret: string
}

/** Read Apple's .p8 (a PEM EC P-256 private key). Throws if invalid (without the content). */
export function appleKeyFromPem(pem: string): KeyObject {
  let key: KeyObject
  try {
    key = createPrivateKey(pem)
  } catch {
    throw new Error('APPLE_PRIVATE_KEY_FILE is not a PEM private key (the .p8 downloaded from the Apple developer console)')
  }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
    throw new Error('APPLE_PRIVATE_KEY_FILE must be an EC P-256 private key (.p8)')
  return key
}

const b64u = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url')

/** Apple's client_secret: an ES256 JWT valid for 5 minutes. */
export function appleClientSecret(k: AppleKey, clientId: string, nowMs: number): string {
  const iat = Math.floor(nowMs / 1000)
  const head = b64u({ alg: 'ES256', kid: k.keyId })
  const body = b64u({ iss: k.teamId, iat, exp: iat + 300, aud: 'https://appleid.apple.com', sub: clientId })
  const sig = sign('sha256', Buffer.from(`${head}.${body}`), { key: k.key, dsaEncoding: 'ieee-p1363' }).toString(
    'base64url',
  )
  return `${head}.${body}.${sig}`
}

export interface Exchanged {
  refreshToken: string
  idToken: string
}

function parseTokens(r: { status: number; body: string }): Exchanged {
  if (r.status !== 200) throw new Error(`Status code ${r.status}`)
  let j: any
  try {
    j = JSON.parse(r.body)
  } catch {
    throw new Error('Response is not JSON')
  }
  if (typeof j?.refresh_token !== 'string' || j.refresh_token.length === 0 || j.refresh_token.length > 4096)
    throw new Error('Response has no refresh token')
  if (typeof j?.id_token !== 'string' || j.id_token.length > 8192) throw new Error('Response has no id_token')
  return { refreshToken: j.refresh_token, idToken: j.id_token }
}

export async function exchangeApple(
  http: IdpHttp,
  k: AppleKey,
  clientId: string,
  code: string,
  nowMs: number,
  /** Code obtained from web sign-in: the redirect address was passed when going to Apple sign-in, and the same one must be passed when exchanging (redirect_uri in Apple's "Generate and validate tokens" docs) */
  redirectUri?: string,
): Promise<Exchanged> {
  return parseTokens(
    await http(APPLE_TOKEN_URL, {
      client_id: clientId,
      client_secret: appleClientSecret(k, clientId, nowMs),
      code,
      grant_type: 'authorization_code',
      ...(redirectUri ? { redirect_uri: redirectUri } : {}),
    }),
  )
}

export async function exchangeGoogle(http: IdpHttp, g: GoogleSecret, code: string): Promise<Exchanged> {
  // The phone's server auth code: redirect_uri is empty (an App installed on a phone has no callback address)
  return parseTokens(
    await http(GOOGLE_TOKEN_URL, {
      client_id: g.clientId,
      client_secret: g.clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: '',
    }),
  )
}

/** Revoke a refresh token. done: revoked, or the other side says the token is already invalid (no retry needed); retry: the other side errored or is unreachable, try again later. */
export async function revokeRefreshToken(
  http: IdpHttp,
  provider: 'apple' | 'google',
  clientId: string,
  token: string,
  creds: { apple?: AppleKey; google?: GoogleSecret },
  nowMs: number,
): Promise<'done' | 'retry' | 'no_credentials'> {
  let r: { status: number; body: string }
  try {
    if (provider === 'apple') {
      if (!creds.apple) return 'no_credentials'
      r = await http(APPLE_REVOKE_URL, {
        client_id: clientId,
        client_secret: appleClientSecret(creds.apple, clientId, nowMs),
        token,
        token_type_hint: 'refresh_token',
      })
    } else {
      r = await http(GOOGLE_REVOKE_URL, { token })
    }
  } catch {
    return 'retry'
  }
  if (r.status === 200) return 'done'
  // 400: the token is already invalid (revoked by the user in Apple ID / Google account, or long expired) -- both docs say an already-invalid token gets "200 or 400 invalid_*"
  if (r.status === 400 && /invalid_(grant|token|request)/.test(r.body)) return 'done'
  return 'retry'
}

// ---------- Revocation queue after deletion ----------

/** Give up if not revoked after 7 days */
export const REVOKE_GIVE_UP_MS = 7 * 24 * 3600 * 1000

/** Process revocations that are due: at most 20 at a time, each independent (one failing does not affect the others). */
export async function processRevocations(ctx: Ctx, warn: (msg: string) => void): Promise<number> {
  const now = ctx.now()
  const rows = await q<{
    id: string
    provider: 'apple' | 'google'
    client_id: string
    token_enc: string
    attempts: number
    created_at_ms: string
  }>(
    ctx.db,
    'SELECT id, provider, client_id, token_enc, attempts, created_at_ms FROM idp_revocations WHERE next_at_ms <= $1 ORDER BY next_at_ms LIMIT 20',
    [now],
  )
  let done = 0
  for (const row of rows) {
    // Take it first: push the next time back; if it cannot be moved, another process just took this one
    const backoff = Math.min(6 * 3600 * 1000, 60_000 * 2 ** Math.min(row.attempts, 10))
    const took = await q(
      ctx.db,
      'UPDATE idp_revocations SET attempts = attempts + 1, next_at_ms = $3 WHERE id = $1 AND attempts = $2 RETURNING id',
      [row.id, row.attempts, now + backoff],
    )
    if (took.length === 0) continue
    let token: string
    try {
      token = vaultDecrypt(ctx.config.dataKey, row.token_enc)
    } catch {
      await q(ctx.db, 'DELETE FROM idp_revocations WHERE id = $1', [row.id])
      warn(`Revoke ${row.provider} sign-in authorization: token cannot be decrypted, giving up on this one`)
      continue
    }
    const r = await revokeRefreshToken(
      ctx.config.idpHttp ?? defaultIdpHttp,
      row.provider,
      row.client_id,
      token,
      { apple: ctx.config.appleKey, google: ctx.config.googleSecret },
      now,
    )
    if (r === 'done') {
      await q(ctx.db, 'DELETE FROM idp_revocations WHERE id = $1', [row.id])
      done++
    } else if (now - Number(row.created_at_ms) >= REVOKE_GIVE_UP_MS) {
      await q(ctx.db, 'DELETE FROM idp_revocations WHERE id = $1', [row.id])
      warn(
        `Revoke ${row.provider} sign-in authorization: no success after 7 days, giving up (${r === 'no_credentials' ? 'Apple key not configured' : 'the other side keeps erroring or is unreachable'})`,
      )
    }
  }
  return done
}
