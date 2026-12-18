// Encryption and decryption with the web chat key (WEB_CHAT_VAULT_KEY): chat bodies, purposes, report attachments, visitor files.
// Purposes and report attachments used to (S1) be encrypted with DATA_KEY; they are switched over here too: new writes use the new key, reads try both, so old data can still be read.
// Servers without web keys (no web chat) keep using DATA_KEY.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import type { Ctx } from '../context.ts'
import { vaultDecrypt, vaultEncrypt } from '../security/crypto.ts'
import { webOf } from './config.ts'

const keyOf = (ctx: Ctx): string => webOf(ctx).keys?.vault ?? ctx.config.dataKey

export const webSeal = (ctx: Ctx, text: string): string => vaultEncrypt(keyOf(ctx), text)
export const webSealJson = (ctx: Ctx, v: unknown): string => webSeal(ctx, JSON.stringify(v))

/** Decrypt; if the new key cannot, try DATA_KEY (written before the key change). Throws if neither works. */
export function webOpen(ctx: Ctx, blob: string): string {
  const k = keyOf(ctx)
  try {
    return vaultDecrypt(k, blob)
  } catch (e) {
    if (k === ctx.config.dataKey) throw e
    return vaultDecrypt(ctx.config.dataKey, blob)
  }
}
export const webOpenJson = <T>(ctx: Ctx, blob: string): T => JSON.parse(webOpen(ctx, blob)) as T

/** Returns null if it cannot be decrypted (key changed, revoked, data damaged), does not throw: one bad line must not take down the whole thread */
export function webTryOpen(ctx: Ctx, blob: string): string | null {
  try {
    return webOpen(ctx, blob)
  } catch {
    return null
  }
}

// ---------- Files: written as they arrive, sent as they are read, only one chunk in memory at a time ----------
/** Plaintext size of each chunk */
export const FILE_CHUNK = 64 * 1024
/** Extra per chunk: 12-byte nonce and 16-byte auth tag */
export const FILE_CHUNK_EXTRA = 28
/** Each chunk verifies itself: the associated data holds the file id, chunk number and total size, so swapping files, reordering or truncating cannot be decrypted */
const chunkAad = (id: string, i: number, size: number) => Buffer.from(`${id}|${i}|${size}`, 'utf8')

export function sealChunk(ctx: Ctx, id: string, i: number, size: number, plain: Buffer): Buffer {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', Buffer.from(keyOf(ctx), 'base64'), iv)
  c.setAAD(chunkAad(id, i, size))
  const enc = Buffer.concat([c.update(plain), c.final()])
  return Buffer.concat([iv, c.getAuthTag(), enc])
}
export function openChunk(ctx: Ctx, id: string, i: number, size: number, sealed: Buffer): Buffer {
  const d = createDecipheriv('aes-256-gcm', Buffer.from(keyOf(ctx), 'base64'), sealed.subarray(0, 12))
  d.setAAD(chunkAad(id, i, size))
  d.setAuthTag(sealed.subarray(12, 28))
  return Buffer.concat([d.update(sealed.subarray(28)), d.final()])
}
