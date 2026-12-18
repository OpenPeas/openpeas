// Storage of account profiles.
//   profile_sealed: name and avatar shown to contacts, as ciphertext (the profile key is on both sides' devices, the server cannot decrypt it); only the person and their contacts can fetch it;
//   public_profiles: public profile (only for people who picked a clone address), plaintext, used on web pages, request cards and emails.
import type pg from 'pg'
import type { Ctx } from '../context.ts'
import type { Db } from '../db.ts'
import { one } from '../db.ts'
import { avatarUrl } from '../web/avatar.ts'

export interface SealedProfile {
  version: number
  ciphertext: string
  updated_ms: number
}

/** Store the sealed profile: version must be greater than the existing one (changing the avatar = version + 1). Returns false = version did not increase (two devices uploading at once: the later, older version is rejected). */
export async function putSealed(db: Db, accountId: string, version: number, ciphertext: string, now: number): Promise<boolean> {
  const row = await one(
    db,
    `INSERT INTO profile_sealed (account_id, version, ciphertext, updated_ms) VALUES ($1, $2, $3, $4)
     ON CONFLICT (account_id) DO UPDATE SET version = $2, ciphertext = $3, updated_ms = $4
       WHERE profile_sealed.version < $2
     RETURNING 1 AS ok`,
    [accountId, version, ciphertext, now],
  )
  return row !== undefined
}

export async function getSealed(db: Db | pg.PoolClient, accountId: string): Promise<SealedProfile | null> {
  const row = await one<{ version: number; ciphertext: string; updated_ms: string }>(
    db,
    'SELECT version, ciphertext, updated_ms FROM profile_sealed WHERE account_id = $1',
    [accountId],
  )
  return row ? { version: row.version, ciphertext: row.ciphertext, updated_ms: Number(row.updated_ms) } : null
}

export interface PublicProfile {
  display_name: string
  one_liner: string | null
  has_avatar: boolean
}

export async function putPublic(
  db: Db,
  accountId: string,
  p: { display_name: string; one_liner: string | null; avatar_jpeg_b64: string | null },
  now: number,
): Promise<void> {
  await one(
    db,
    `INSERT INTO public_profiles (account_id, display_name, one_liner, avatar_jpeg_b64, updated_ms) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (account_id) DO UPDATE SET display_name = $2, one_liner = $3, avatar_jpeg_b64 = $4, updated_ms = $5`,
    [accountId, p.display_name, p.one_liner, p.avatar_jpeg_b64, now],
  )
}

export async function getPublic(db: Db | pg.PoolClient, accountId: string): Promise<PublicProfile | null> {
  const row = await one<{ display_name: string; one_liner: string | null; has_avatar: boolean }>(
    db,
    'SELECT display_name, one_liner, avatar_jpeg_b64 IS NOT NULL AS has_avatar FROM public_profiles WHERE account_id = $1',
    [accountId],
  )
  return row ?? null
}

/** Public profile given on request cards and the block list: {display_name, avatar_url}. No avatar_url if no avatar was ever uploaded. */
export async function publicCard(
  ctx: Ctx,
  accountId: string,
): Promise<{ display_name: string; avatar_url?: string } | null> {
  const p = await getPublic(ctx.db, accountId)
  if (!p) return null
  return { display_name: p.display_name, ...(p.has_avatar ? { avatar_url: await avatarUrl(ctx, accountId) } : {}) }
}

/** Fetch accountId's sealed profile; is requester eligible: the person themself, or accountId has a contact row pointing to requester (they added me). */
export async function maySeeSealed(db: Db, requester: string, accountId: string): Promise<boolean> {
  if (requester === accountId) return true
  const row = await one(db, `SELECT 1 FROM contacts WHERE owner_account = $1 AND peer_account = $2 AND state = 'active'`, [
    accountId,
    requester,
  ])
  return row !== undefined
}

/** JPEG header: FF D8 FF. Only the first few bytes are checked, no decoding (decoding and compression were done on the phone). */
export function looksLikeJpeg(b64: string): boolean {
  const head = Buffer.from(b64.slice(0, 8), 'base64')
  return head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff
}

/** Canonical base64 (decodes and re-encodes to exactly the same), so what is stored decodes the same on every client. */
export function canonicalB64(b64: string): boolean {
  return Buffer.from(b64, 'base64').toString('base64') === b64
}
