// Small cryptography helpers. Node standard library only.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify,
} from 'node:crypto'

export const sha256hex = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex')
// Keyed hash (HMAC-SHA256), for values that a dictionary could guess, such as emails: without the key it cannot be matched.
export const keyedHash = (keyB64: string, s: string): string =>
  createHmac('sha256', Buffer.from(keyB64, 'base64')).update(s).digest('hex')
export const randomToken = (bytes = 32): string => randomBytes(bytes).toString('base64url')
export const randomId = (prefix: string): string => `${prefix}_${randomBytes(12).toString('hex')}`

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

// Raw 32-byte Ed25519 public key (base64) → KeyObject
const ED_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
export function ed25519Public(rawB64: string) {
  const raw = Buffer.from(rawB64, 'base64')
  if (raw.length !== 32) throw new Error('bad ed25519 key length')
  return createPublicKey({ key: Buffer.concat([ED_SPKI_PREFIX, raw]), format: 'der', type: 'spki' })
}

export function verifyEd25519(rawPubB64: string, message: string | Buffer, sigB64: string): boolean {
  try {
    const sig = Buffer.from(sigB64, 'base64')
    if (sig.length !== 64) return false
    return verify(null, Buffer.from(message), ed25519Public(rawPubB64), sig)
  } catch {
    return false
  }
}

// Canonical JSON with sorted keys. Both sides of a signature use it, so field order does not affect the result.
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

// Data encryption (AES-256-GCM). Format: base64(iv[12] | tag[16] | ciphertext)
export function vaultEncrypt(keyB64: string, plaintext: string): string {
  const key = Buffer.from(keyB64, 'base64')
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, iv)
  const enc = Buffer.concat([c.update(plaintext, 'utf8'), c.final()])
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64')
}

export function vaultDecrypt(keyB64: string, blobB64: string): string {
  const key = Buffer.from(keyB64, 'base64')
  const buf = Buffer.from(blobB64, 'base64')
  const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12))
  d.setAuthTag(buf.subarray(12, 28))
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8')
}
