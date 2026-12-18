// Format of identity records and "which server I am on" (docs/architecture-identity.md sections 2, 3). Format and verification only, no database;
// the phone apps/mobile/src/people/identity.ts and the computer crates/crypto/src/identity.rs each have a copy,
// all three are checked against docs/protocol/vectors/identity-v1.json; change one and change all three.
import { createHash } from 'node:crypto'
import { canonical, verifyEd25519 } from '../security/crypto.ts'

export const PERSON_ID = /^ps_[a-z2-7]{32}$/
export const DEVICE_KEY_ID = /^dk_[a-z2-7]{32}$/
export const isPersonId = (v: unknown): v is string => typeof v === 'string' && PERSON_ID.test(v)

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'
export function base32(b: Uint8Array): string {
  let out = ''
  let bits = 0
  let acc = 0
  for (const x of b) {
    acc = (acc << 8) | x
    bits += 8
    while (bits >= 5) {
      bits -= 5
      out += ALPHABET[(acc >> bits) & 31]
    }
    acc &= (1 << bits) - 1
  }
  if (bits > 0) out += ALPHABET[(acc << (5 - bits)) & 31]
  return out
}
const sha = (v: string | Uint8Array): Buffer => createHash('sha256').update(v).digest()

/** A number the device can compute itself: dk_ plus the first 32 characters of the hash of the device signing public key. Unchanged when moving to another server */
export const deviceKeyId = (signPubB64: string): string =>
  `dk_${base32(sha(Buffer.from(signPubB64, 'base64'))).slice(0, 32)}`

export interface IdentityRecord {
  type: 'identity.create' | 'identity.rotate' | 'identity.recovery_set' | 'identity.reset'
  schema: 1
  account_sign_pub?: string
  recovery_pub?: string | null
  created_at: string
  /** Only the first record has this */
  nonce?: string
  /** From the second record on */
  person_id?: string
  seq?: number
  prev?: string
  by?: 'account' | 'recovery' | 'server'
  /** by = server: which server signed it, and its public key */
  server?: string
  server_sign_pub?: string
  sig: string
}
export interface HomeRecord {
  type: 'identity.home'
  schema: 1
  person_id: string
  version: number
  server: string
  account_id: string
  identity_seq: number
  issued_at: string
  sig: string
}

const unsigned = (r: object): string => {
  const { sig: _sig, ...rest } = r as { sig?: string }
  return canonical(rest)
}
/** Hash of a record (canonical form without sig); the next record's prev holds it */
export const recordHash = (r: IdentityRecord): string => sha(unsigned(r)).toString('hex')
export const personIdOf = (first: IdentityRecord): string => `ps_${base32(sha(unsigned(first))).slice(0, 32)}`
export const signedText = unsigned

export interface Identity {
  person_id: string
  /** The account public key trusted after each record; the index is seq */
  keys: string[]
  recovery_pub: string | null
  /** seq of the records that were reset by email */
  resets: number[]
}
export const RECORDS_MAX = 100

const isKey = (v: unknown): v is string =>
  typeof v === 'string' && Buffer.from(v, 'base64').length === 32 && Buffer.from(v, 'base64').toString('base64') === v

/** Verify record by record from the first; if any one is wrong the whole chain is rejected and null is returned */
export function verifyIdentity(records: unknown): Identity | null {
  if (!Array.isArray(records) || records.length === 0 || records.length > RECORDS_MAX) return null
  const rs = records as IdentityRecord[]
  if (rs.some((r) => !r || typeof r !== 'object' || r.schema !== 1 || typeof r.sig !== 'string')) return null
  const first = rs[0]
  if (first.type !== 'identity.create' || !isKey(first.account_sign_pub)) return null
  if (first.recovery_pub != null && !isKey(first.recovery_pub)) return null
  if (typeof first.nonce !== 'string' || Buffer.from(first.nonce, 'base64').length !== 16) return null
  if (!verifyEd25519(first.account_sign_pub, unsigned(first), first.sig)) return null
  const person_id = personIdOf(first)
  let key = first.account_sign_pub
  let recovery = first.recovery_pub ?? null
  const keys = [key]
  const resets: number[] = []
  for (let i = 1; i < rs.length; i++) {
    const r = rs[i]
    if (r.person_id !== person_id || r.seq !== i || r.prev !== recordHash(rs[i - 1])) return null
    let signer: string | null = null
    if (r.type === 'identity.recovery_set') {
      if (r.by !== 'account' || (r.recovery_pub !== null && !isKey(r.recovery_pub))) return null
      signer = key
      recovery = r.recovery_pub
    } else if (r.type === 'identity.rotate') {
      if (!isKey(r.account_sign_pub)) return null
      signer = r.by === 'account' ? key : r.by === 'recovery' ? recovery : null
    } else if (r.type === 'identity.reset') {
      if (r.by !== 'server' || !isKey(r.account_sign_pub) || !isKey(r.server_sign_pub) || !isServerOrigin(r.server))
        return null
      signer = r.server_sign_pub
      resets.push(i)
    } else return null
    if (!signer || !verifyEd25519(signer, unsigned(r), r.sig)) return null
    if (r.type !== 'identity.recovery_set') key = r.account_sign_pub as string
    keys.push(key)
  }
  return { person_id, keys, recovery_pub: recovery, resets }
}

/** Server address: https, with a domain, no path; http for local debugging is accepted only for localhost and 127.0.0.1 */
export function isServerOrigin(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 200) return false
  return (
    /^https:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/.test(v) ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(v)
  )
}

/** "Which server I am on": must be signed by the account key trusted after the record at identity_seq; for chains reset by email, keys from before the reset can no longer sign new ones */
export function verifyHome(home: unknown, id: Identity): home is HomeRecord {
  const h = home as HomeRecord
  if (!h || typeof h !== 'object' || h.type !== 'identity.home' || h.schema !== 1 || h.person_id !== id.person_id)
    return false
  if (
    !Number.isSafeInteger(h.version) ||
    h.version < 1 ||
    !isServerOrigin(h.server) ||
    !/^a_[a-f0-9]{24}$/.test(h.account_id)
  )
    return false
  if (!Number.isSafeInteger(h.identity_seq) || typeof h.sig !== 'string') return false
  const key = id.keys[h.identity_seq]
  return key !== undefined && verifyEd25519(key, unsigned(h), h.sig)
}

/**
 * A new version of "which server I am on" is accepted only if signed by the current account key (security review): a replaced old key, or a key swapped out via a revoked recovery code,
 * can no longer be used to change where he is. Moving, registry address changes, and other servers accepting his move all use this; for a home merely carried along as is, use verifyHome.
 */
export function homeByCurrentKey(home: unknown, id: Identity): home is HomeRecord {
  return verifyHome(home, id) && (home as HomeRecord).identity_seq === id.keys.length - 1
}
