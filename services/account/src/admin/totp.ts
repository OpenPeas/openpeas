// Two-step verification codes (RFC 6238 TOTP: HMAC-SHA1, 6 digits, 30-second step) and recovery codes.
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'

export const TOTP_STEP_SEC = 30
export const TOTP_DIGITS = 6
/** How many steps either side are accepted */
export const TOTP_WINDOW = 1

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export function base32(buf: Buffer): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of buf) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31]
  return out
}

export function newTotpSecret(): Buffer {
  return randomBytes(20)
}

/** The 6-digit code of a given step */
export function hotp(secret: Buffer, counter: number): string {
  const msg = Buffer.alloc(8)
  msg.writeBigUInt64BE(BigInt(counter))
  const h = createHmac('sha1', secret).update(msg).digest()
  const off = h[h.length - 1] & 0x0f
  const n = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3]
  return String(n % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0')
}

export const stepAt = (nowMs: number) => Math.floor(nowMs / 1000 / TOTP_STEP_SEC)

/** If the code is right, return the step it belongs to (one step either side counts); otherwise null. The comparison does not short-circuit on characters. */
export function matchTotp(secret: Buffer, code: string, nowMs: number): number | null {
  if (!/^\d{6}$/.test(code)) return null
  const now = stepAt(nowMs)
  let hit: number | null = null
  for (let d = -TOTP_WINDOW; d <= TOTP_WINDOW; d++) {
    const want = Buffer.from(hotp(secret, now + d))
    if (timingSafeEqual(want, Buffer.from(code)) && hit === null) hit = now + d
  }
  return hit
}

export function otpauthUri(issuer: string, username: string, secret: Buffer): string {
  const label = encodeURIComponent(`${issuer}:${username}`)
  return `otpauth://totp/${label}?secret=${base32(secret)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`
}

const RC = 'abcdefghjkmnpqrstuvwxyz23456789'
/** 10 recovery codes, xxxx-xxxx, with easily misread characters 0 o 1 l i removed */
export function newRecoveryCodes(n = 10): string[] {
  const one = () => Array.from({ length: 8 }, () => RC[randomInt(0, RC.length)]).join('')
  return Array.from({ length: n }, () => {
    const s = one()
    return `${s.slice(0, 4)}-${s.slice(4)}`
  })
}
export const recoveryHash = (code: string) =>
  createHash('sha256').update(code.trim().toLowerCase(), 'utf8').digest('hex')
