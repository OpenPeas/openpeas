// Passwords: rules, storage, comparison. Only scrypt from the Node standard library.
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto'

const LOG_N = 15
const R = 8
const P = 1
const KEY_LEN = 64
// N=2^15, r=8 needs 32 MB, which just hits Node's default limit, so it is raised a bit
const MAXMEM = 64 * 1024 * 1024

export const PASSWORD_MIN = 8
export const PASSWORD_MAX = 128

// Common passwords (compared case-insensitively). Not exhaustive, just blocks the most common ones; can be swapped for a larger list later.
const COMMON = new Set([
  '12345678',
  '123456789',
  '1234567890',
  '12345678910',
  '87654321',
  '11111111',
  '00000000',
  '88888888',
  '66666666',
  '11223344',
  '12341234',
  '12121212',
  '147258369',
  '123123123',
  '1qaz2wsx',
  '1q2w3e4r',
  'qwertyui',
  'qwerty123',
  'qwertyuiop',
  'password',
  'password1',
  'password123',
  'passw0rd',
  'iloveyou',
  'abc12345',
  'abcd1234',
  'abcdefgh',
  'a1234567',
  'aa123456',
  'asdfghjk',
  'asdf1234',
  'zxcvbnm1',
  'woaini1314',
  '5201314520',
  'welcome1',
  'sunshine',
  'princess',
  'football',
  'baseball',
  'superman',
  'trustno1',
  'letmein1',
  'whatever',
  'computer',
  'internet',
  'pocketpane',
  'couchship',
  'claudecode',
  'admin123',
  'administrator',
  'changeme',
  'qazwsxedc',
  'q1w2e3r4',
])

export type PasswordProblem = 'too_short' | 'too_long' | 'too_common'

/** Returns the reason if unacceptable, null if acceptable. Length is counted in characters (a CJK character or emoji counts as one). */
export function passwordProblem(pw: string): PasswordProblem | null {
  const len = [...pw].length
  if (len < PASSWORD_MIN) return 'too_short'
  if (len > PASSWORD_MAX) return 'too_long'
  const lower = pw.toLowerCase()
  if (COMMON.has(lower)) return 'too_common'
  // A single character repeated all the way (aaaaaaaa) also counts as common
  if (new Set([...lower]).size === 1) return 'too_common'
  return null
}

function scrypt(pw: string, salt: Buffer, logN: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scryptCb(pw.normalize('NFC'), salt, KEY_LEN, { N: 2 ** logN, r, p, maxmem: MAXMEM }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  )
}

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await scrypt(pw, salt, LOG_N, R, P)
  return ['scrypt', LOG_N, R, P, salt.toString('base64'), key.toString('base64')].join('$')
}

// Also compute one hash when the account does not exist or has no password set, so response times are similar and nobody can probe whether an email is registered
const DUMMY = [
  'scrypt',
  LOG_N,
  R,
  P,
  Buffer.alloc(16).toString('base64'),
  Buffer.alloc(KEY_LEN).toString('base64'),
].join('$')

export async function checkPassword(pw: string, stored: string | null | undefined): Promise<boolean> {
  const parts = (stored ?? DUMMY).split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const [, n, r, p, saltB64, keyB64] = parts as [string, string, string, string, string, string]
  // Accept only the parameter ranges we wrote ourselves, so bad data cannot make scrypt eat the whole machine
  if (Number(n) < 14 || Number(n) > 15 || Number(r) !== 8 || Number(p) !== 1) return false
  const expected = Buffer.from(keyB64, 'base64')
  const got = await scrypt(pw, Buffer.from(saltB64, 'base64'), Number(n), Number(r), Number(p))
  return stored != null && got.length === expected.length && timingSafeEqual(got, expected)
}
