// Request signing between servers (unified ID, architecture-identity 7.1): follows HTTP Message Signatures (RFC 9421), using only a small part:
//   Content-Digest: sha-256=:{SHA-256 of the body, base64}:
//   Signature-Input: sig1=("@method" "@path" "@authority" "content-digest");created={seconds};nonce="{random}";keyid="{sender server address}";alg="ed25519"
//   Signature: sig1=:{Ed25519 signature, base64}:
// What is signed is the "signature base" of RFC 9421 section 2.5. The receiver checks: within 5 minutes, nonce unseen, body hash matches, @authority is itself, and the key published by the keyid server verifies.
import { createHash, randomBytes, sign as edSign } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { verifyEd25519 } from '../security/crypto.ts'

export const SIG_WINDOW_SEC = 300
const COMPONENTS = ['@method', '@path', '@authority', 'content-digest'] as const

export const contentDigest = (body: Buffer): string => `sha-256=:${createHash('sha256').update(body).digest('base64')}:`

function base(o: { method: string; path: string; authority: string; digest: string; params: string }): string {
  return [
    `"@method": ${o.method.toUpperCase()}`,
    `"@path": ${o.path}`,
    `"@authority": ${o.authority.toLowerCase()}`,
    `"content-digest": ${o.digest}`,
    `"@signature-params": ${o.params}`,
  ].join('\n')
}

/** Sender: add the three headers to a request */
export function signRequest(o: {
  method: string
  path: string
  /** The receiver's domain */
  authority: string
  body: Buffer
  keyid: string
  key: KeyObject
  now: number
}): Record<string, string> {
  const digest = contentDigest(o.body)
  const nonce = randomBytes(16).toString('base64url')
  const params = `(${COMPONENTS.map((c) => `"${c}"`).join(' ')});created=${Math.floor(o.now / 1000)};nonce="${nonce}";keyid="${o.keyid}";alg="ed25519"`
  const sig = edSign(null, Buffer.from(base({ method: o.method, path: o.path, authority: o.authority, digest, params })), o.key).toString('base64')
  return { 'content-digest': digest, 'signature-input': `sig1=${params}`, signature: `sig1=:${sig}:` }
}

export interface SigParts {
  keyid: string
  created: number
  nonce: string
}
/** Receiver, step one: split out keyid, time and nonce (signature not yet verified). Returns null if the format is wrong */
export function parseSignature(h: Record<string, string | string[] | undefined>): (SigParts & { params: string; sig: string; digest: string }) | null {
  const input = one(h['signature-input'])
  const sig = one(h.signature)
  const digest = one(h['content-digest'])
  if (!input || !sig || !digest) return null
  const m = /^sig1=(\("@method" "@path" "@authority" "content-digest"\);created=(\d{1,12});nonce="([A-Za-z0-9_-]{16,64})";keyid="(https:\/\/[a-z0-9.-]{1,200})";alg="ed25519")$/.exec(input)
  const s = /^sig1=:([A-Za-z0-9+/]{86}==):$/.exec(sig)
  if (!m || !s || !/^sha-256=:[A-Za-z0-9+/]{43}=:$/.test(digest)) return null
  return { params: m[1], created: Number(m[2]), nonce: m[3], keyid: m[4], sig: s[1], digest }
}
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? (v.length === 1 ? v[0] : undefined) : v)

/** Receiver, step two: time, body hash, signature (whether the nonce was seen is checked by the caller against the database) */
export function verifyRequest(o: {
  parts: NonNullable<ReturnType<typeof parseSignature>>
  method: string
  path: string
  authority: string
  body: Buffer
  keys: string[]
  now: number
}): 'ok' | 'stale' | 'digest' | 'signature' {
  if (Math.abs(Math.floor(o.now / 1000) - o.parts.created) > SIG_WINDOW_SEC) return 'stale'
  if (o.parts.digest !== contentDigest(o.body)) return 'digest'
  const text = base({ method: o.method, path: o.path, authority: o.authority, digest: o.parts.digest, params: o.parts.params })
  return o.keys.some((k) => verifyEd25519(k, text, o.parts.sig)) ? 'ok' : 'signature'
}
