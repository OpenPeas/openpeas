// Chunked staging for files sent from the phone. Ciphertext only; the key lives in the end-to-end envelope, so the server never sees it.
// The phone uploads chunks (PUT), the PC fetches them (GET) and deletes after verifying (DELETE); only active devices of the same account may touch them; auto-deleted after 24 hours.
// Chunks are stored on disk (config.blobDir), not in memory.

import { peerGetRaw } from '../peer/servers.ts'
import { mkdir, readdir, readFile, rm, stat, statfs, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import { requireDeviceActor } from '../auth/actor.ts'
import { BLOB_ACCOUNT_QUOTA_DEFAULT_MB } from '../config.ts'
import type { Ctx } from '../context.ts'
import { type Db, one, q, rateHit } from '../db.ts'
import { ApiError, bad as badRequest, conflict, forbidden, notFound } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { keyedHash } from '../security/crypto.ts'

/** Files sent by people on other servers: per account, at most this many chunks per minute are fetched on their behalf (a chunk is at most 2 MB) */
export const FAR_BLOB_PARTS_PER_MIN = 120

export const BLOB_ID = /^b_[a-f0-9]{24}$/
export const PART_MAX = 1024 * 1024 + 64 // 1 MB plaintext plus nonce and auth tag
export const MAX_PARTS = 100 // At most 100 MB per file; 1 MB chunks make exactly 100 chunks, indexes 0-99, no slack
export const BLOB_TTL_MS = 24 * 3600_000
// Total staged per account (BE-27): config.blobAccountQuotaBytes, env BLOB_ACCOUNT_QUOTA_MB, default 1024 MB
const quotaOf = (ctx: Ctx) => ctx.config.blobAccountQuotaBytes ?? BLOB_ACCOUNT_QUOTA_DEFAULT_MB * 1024 * 1024

const rootOf = (ctx: Ctx) => ctx.config.blobDir ?? path.resolve('.run-dev/blobs')
// Disk low-water mark for the whole server (many accounts filling the disk together): below this much free space on the chunk disk, no new chunks are accepted
export const BLOB_MIN_FREE_DEFAULT_MB = 1024
async function diskTooFull(ctx: Ctx, incoming: number): Promise<boolean> {
  const minFree = (ctx.config.blobMinFreeMb ?? BLOB_MIN_FREE_DEFAULT_MB) * 1024 * 1024
  const root = rootOf(ctx)
  await mkdir(root, { recursive: true })
  const fs = await statfs(root)
  return Number(fs.bavail) * Number(fs.bsize) - incoming < minFree
}
function dirOf(ctx: Ctx, blobId: string) {
  return path.join(rootOf(ctx), blobId)
}

function ids(params: any): { blobId: string; index: number | null } {
  const blobId = String(params.blob ?? '')
  if (!BLOB_ID.test(blobId)) throw badRequest('Invalid blob_id')
  if (params.index === undefined) return { blobId, index: null }
  const index = Number(params.index)
  if (!Number.isInteger(index) || index < 0 || index >= MAX_PARTS) throw badRequest('Invalid chunk index')
  return { blobId, index }
}

export async function sweepExpiredBlobs(ctx: Ctx): Promise<number> {
  const rows = await q<any>(ctx.db, 'DELETE FROM blobs WHERE expires_at_ms < $1 RETURNING blob_id', [ctx.now()])
  for (const r of rows) await rm(dirOf(ctx, r.blob_id), { recursive: true, force: true })
  return rows.length
}

// On account deletion: delete the account's staged chunks (records and files on disk) together (BE-47). Deleting the account row cascades the blobs rows, but not the files on disk.
// db: when called inside a transaction (account deletion, BE-45), pass the transaction's connection.
export async function deleteAccountBlobs(
  ctx: Ctx,
  accountId: string,
  db: Db | pg.PoolClient = ctx.db,
): Promise<number> {
  const rows = await q<any>(db, 'DELETE FROM blobs WHERE account_id = $1 RETURNING blob_id', [accountId])
  for (const r of rows) await rm(dirOf(ctx, r.blob_id), { recursive: true, force: true })
  return rows.length
}

// Chunk directories on disk with no database record (left over from earlier account deletions, or when a record delete raced with an upload): delete them (BE-47 scheduled cleanup).
// Only touches directories whose names look like a blob_id. List the directories first, then query the DB: an upload inserts the record before creating the directory, so a freshly uploaded directory already has its record when we query.
export async function sweepOrphanBlobDirs(ctx: Ctx): Promise<number> {
  const names = (await readdir(rootOf(ctx)).catch(() => [] as string[])).filter((n) => BLOB_ID.test(n))
  if (names.length === 0) return 0
  const known = new Set(
    (await q<any>(ctx.db, 'SELECT blob_id FROM blobs WHERE blob_id = ANY($1)', [names])).map((r) => r.blob_id),
  )
  let n = 0
  for (const name of names) {
    if (known.has(name)) continue
    await rm(dirOf(ctx, name), { recursive: true, force: true })
    n += 1
  }
  return n
}

// Run fn in a transaction: on error roll back and rethrow as is; the connection is always returned to the pool.
async function inTx(ctx: Ctx, fn: (client: pg.PoolClient) => Promise<void>): Promise<void> {
  const client = await ctx.db.connect()
  try {
    await client.query('BEGIN')
    await fn(client)
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw e
  } finally {
    client.release()
  }
}

export function registerBlobRoutes(app: FastifyInstance, ctx: Ctx): void {
  app.put('/v1/blobs/:blob/:index', { bodyLimit: Math.ceil(PART_MAX * 1.4) + 1024 }, async (req, reply) => {
    const actor = await requireDeviceActor(ctx, req)
    checkInput(req)
    // Phone to PC, and also PC to phone (the phone opens the original image on the PC). Either side may only add chunks to files it uploaded itself
    if (actor.device.kind !== 'phone' && actor.device.kind !== 'pc') throw forbidden('This device cannot upload files')
    const { blobId, index } = ids(req.params)
    const data = (req.body as any)?.data
    if (typeof data !== 'string') throw badRequest('Missing data')
    const buf = Buffer.from(data, 'base64')
    // Accept only canonical base64 (with padding): Buffer.from silently skips unknown characters, so decoding and re-encoding must give exactly the input (BE-45)
    if (buf.toString('base64') !== data) throw badRequest('data is not canonical base64')
    if (buf.length === 0 || buf.length > PART_MAX) throw badRequest('Chunk too large')
    await sweepExpiredBlobs(ctx)
    if (await diskTooFull(ctx, buf.length))
      throw new ApiError(422, 'limit_reached', 'Server staging space is full, wait for the PC to fetch and retry')
    const now = ctx.now()
    // Per-account staged total (BE-27): lock the account row, then compute the total, write to disk and account inside the lock, so concurrent uploads of the same account cannot exceed it. Lock order: account, then chunk.
    const accountId = actor.account_id as string
    const over = async (client: pg.PoolClient, delta: number) => {
      const [{ total }] = await q<any>(
        client,
        'SELECT COALESCE(SUM(bytes), 0)::bigint AS total FROM blobs WHERE account_id = $1 AND expires_at_ms >= $2',
        [accountId, now],
      )
      if (delta > 0 && Number(total) + delta > quotaOf(ctx))
        throw new ApiError(422, 'limit_reached', 'Too many staged files for this account, wait for the PC to fetch and retry')
    }
    // Step 1 (new files only): commit the (empty, 0-byte) record on its own, then create the directory.
    // This way the record is already visible when the directory appears, so the orphan-directory sweep (sweepOrphanBlobDirs) can rely on "insert record before creating directory" and never deletes chunks being uploaded.
    const [existing] = await q<any>(ctx.db, 'SELECT 1 FROM blobs WHERE blob_id = $1', [blobId])
    if (!existing) {
      await inTx(ctx, async (client) => {
        await client.query('SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', [accountId])
        const [again] = await q<any>(client, 'SELECT 1 FROM blobs WHERE blob_id = $1', [blobId])
        if (again) return // Another chunk of the same file created it first; step 2 checks whether it is ours
        await over(client, buf.length) // If this chunk does not fit, do not create the record
        await q(
          client,
          'INSERT INTO blobs (blob_id, account_id, uploader_device, created_at_ms, expires_at_ms) VALUES ($1, $2, $3, $4, $5)',
          [blobId, accountId, actor.device_id, now, now + BLOB_TTL_MS],
        )
      })
    }
    // Step 2: lock the account, then lock this record (FOR UPDATE); inside the locks check the total, write to disk, account and commit.
    // DELETE also locks the account first, and the scheduled cleanup waits for the record lock when deleting records, so neither the record nor the directory can be removed by others while writing to disk.
    // If the disk write fails the whole thing rolls back (a leftover half-written directory is removed by the scheduled cleanup).
    await inTx(ctx, async (client) => {
      await client.query('SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', [accountId])
      const [row] = await q<any>(
        client,
        'SELECT account_id, uploader_device, created_at_ms, expires_at_ms FROM blobs WHERE blob_id = $1 FOR UPDATE',
        [blobId],
      )
      if (!row) throw notFound('File not found') // Deleted after step 1 (by the PC, or expired)
      if (row.account_id !== accountId || row.uploader_device !== actor.device_id) throw forbidden('This file was not uploaded by you')
      const dir = dirOf(ctx, blobId)
      const file = path.join(dir, String(index))
      const old = await stat(file).catch(() => null)
      // Re-uploading the same chunk overwrites it; account by the size difference
      const delta = buf.length - (old?.size ?? 0)
      // Already sent (deadline was extended): must not grow any more, otherwise one could send an empty file first and then stuff it, bypassing the one-day quota
      if (delta > 0 && Number(row.expires_at_ms) - Number(row.created_at_ms) > BLOB_TTL_MS) throw conflict('This file was already sent and cannot grow')
      await over(client, delta)
      await ctx.config.blobPutHook?.('before_write', blobId)
      await mkdir(dir, { recursive: true })
      await writeFile(file, buf)
      await q(client, 'UPDATE blobs SET parts = parts + $2, bytes = bytes + $3 WHERE blob_id = $1', [
        blobId,
        old ? 0 : 1,
        delta,
      ])
      await ctx.config.blobPutHook?.('before_commit', blobId)
    })
    return reply.code(200).send({ blob_id: blobId, index, size: buf.length })
  })

  app.get('/v1/blobs/:blob/:index', async (req, reply) => {
    const actor = await requireDeviceActor(ctx, req)
    checkInput(req)
    const { blobId, index } = ids(req.params)
    // Devices of the same account can fetch; for files sent by contacts (people and contacts S2, architecture-people 3.7): the inbox entry that references the file recorded a grant (blob_grants) for the recipient account,
    // so the recipient account's devices can fetch it too. Upload and delete stay owner-only. No permission looks the same as not found (404).
    const [row] = await q<any>(
      ctx.db,
      `SELECT account_id, expires_at_ms,
              EXISTS (SELECT 1 FROM blob_grants g WHERE g.blob_id = b.blob_id AND g.account_id = $2) AS granted
       FROM blobs b WHERE blob_id = $1`,
      [blobId, actor.account_id],
    )
    if (!row) {
      // Sent by someone on another server (unified ID): the file is on their server, this server signs the request to fetch it and hands it to the device unchanged
      const far = await one<{ origin: string; person: string }>(
        ctx.db,
        `SELECT pb.origin, i.person_id AS person FROM peer_blobs pb JOIN people_identities i ON i.account_id = pb.account_id
         WHERE pb.blob_id = $1 AND pb.account_id = $2`,
        [blobId, actor.account_id],
      )
      if (!far) throw notFound('File not found')
      // Each chunk needs a connection to another server: limit the count per account
      const hit = await rateHit(ctx.db, `blob-far:${keyedHash(ctx.config.dataKey, actor.account_id)}`, FAR_BLOB_PARTS_PER_MIN, 60_000, ctx.now())
      if (!hit.allowed) throw new ApiError(429, 'rate_limited', 'Fetching too often, try again later', hit.resetSec)
      const r = await peerGetRaw(ctx, far.origin, `/v1/peer/blobs/${blobId}/${index}/${far.person}`).catch(() => null)
      if (!r) throw new ApiError(503, 'unreachable', 'The other server is unreachable, try again later')
      if (r.status !== 200) throw notFound('File not found')
      return reply.code(200).send({ blob_id: blobId, index, data: r.body.toString('base64') })
    }
    if ((row.account_id !== actor.account_id && !row.granted) || Number(row.expires_at_ms) < ctx.now())
      throw notFound('File not found')
    const buf = await readFile(path.join(dirOf(ctx, blobId), String(index))).catch(() => null)
    if (!buf) throw notFound('Chunk not found')
    return reply.code(200).send({ blob_id: blobId, index, data: buf.toString('base64') })
  })

  app.delete('/v1/blobs/:blob', async (req, reply) => {
    const actor = await requireDeviceActor(ctx, req)
    checkInput(req)
    const { blobId } = ids(req.params)
    // Like upload, lock the account row first (BE-27): chunks being written finish and commit before deletion; the directory is also deleted inside the lock, so nobody can recreate it under the same id before it is gone.
    await inTx(ctx, async (client) => {
      await client.query('SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', [actor.account_id])
      const rows = await q<any>(client, 'DELETE FROM blobs WHERE blob_id = $1 AND account_id = $2 RETURNING blob_id', [
        blobId,
        actor.account_id,
      ])
      if (!rows.length) throw notFound('File not found')
      await rm(dirOf(ctx, blobId), { recursive: true, force: true })
    })
    return reply.code(204).send()
  })
}

/** The raw bytes of one chunk; null if missing (used when another server fetches, peer/routes.ts) */
export async function readBlobPart(ctx: Ctx, blobId: string, index: number): Promise<Buffer | null> {
  if (!Number.isSafeInteger(index) || index < 0) return null
  return readFile(path.join(dirOf(ctx, blobId), String(index))).catch(() => null)
}
