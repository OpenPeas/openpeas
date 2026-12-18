// The "my code": the QR code holds couchship://c/{code}#{account signing public key fingerprint}; the phone builds the fingerprint itself, the server only handles the code.
// Codes are 22 characters (lowercase base32 alphabet, 110 random bits); an account has exactly one valid code at a time; changing the code invalidates the old one immediately.
import { randomBytes } from 'node:crypto'
import type pg from 'pg'
import type { Db } from '../db.ts'
import { one } from '../db.ts'

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'

export function newContactCode(): string {
  const raw = randomBytes(22)
  let out = ''
  for (let i = 0; i < 22; i++) out += ALPHABET[raw[i] & 31]
  return out
}

export interface ContactCode {
  code: string
  created_ms: number
}

/** Get the account's current code, creating one if there is none (two devices asking at once create only one: the unique index of one valid code per account guarantees it). */
export async function currentCode(db: Db, accountId: string, now: number): Promise<ContactCode> {
  for (let i = 0; i < 3; i++) {
    const cur = await one<{ code: string; created_ms: string }>(
      db,
      'SELECT code, created_ms FROM contact_codes WHERE account_id = $1 AND revoked_ms IS NULL',
      [accountId],
    )
    if (cur) return { code: cur.code, created_ms: Number(cur.created_ms) }
    await one(
      db,
      `INSERT INTO contact_codes (code, account_id, created_ms) VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING`,
      [newContactCode(), accountId, now],
    )
  }
  throw new Error('Failed to create code')
}

/** Rotate the code: invalidate the old one and create a new one, in one transaction. */
export async function rotateCode(db: Db, accountId: string, now: number): Promise<ContactCode> {
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    await client.query('SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', [accountId])
    await client.query('UPDATE contact_codes SET revoked_ms = $2 WHERE account_id = $1 AND revoked_ms IS NULL', [
      accountId,
      now,
    ])
    const code = newContactCode()
    await client.query('INSERT INTO contact_codes (code, account_id, created_ms) VALUES ($1, $2, $3)', [
      code,
      accountId,
      now,
    ])
    await client.query('COMMIT')
    return { code, created_ms: now }
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}

/** The account a code belongs to: only if the code is valid and the account is not deactivated. */
export async function accountByCode(db: Db | pg.PoolClient, code: string): Promise<string | null> {
  const row = await one<{ account_id: string }>(
    db,
    `SELECT c.account_id FROM contact_codes c JOIN accounts a ON a.id = c.account_id
     WHERE c.code = $1 AND c.revoked_ms IS NULL AND a.status = 'active'`,
    [code],
  )
  return row?.account_id ?? null
}
