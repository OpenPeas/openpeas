// Files handed in by web visitors, and files the clone sends to visitors (S6a, architecture-people 10.4, 10.5).
// - A separate directory VISITOR_FILES_DIR (not in the phone-upload blobs, not through the blobs endpoints); each file is encrypted with the web key, and the file name too (name_enc in the database).
// - Names on disk only use our own id vf_...; the file name a visitor writes is never used to build a path.
// - Only images, PDF, text and common documents are accepted, **judged by content, not by extension or Content-Type**; served always as an attachment download, the browser must not sniff the type,
//   and anything that can run scripts (web pages, SVG) is treated as plain text.
// - Anyone on the internet can reach this, so: authentication, conversation lookup and quota (by Content-Length) all happen before reading the body; encrypted and written as it arrives, read and sent as it goes,
//   only one chunk (64 KB) per file in memory at a time; the number of simultaneous transfers is capped per account and for the whole server; transfers that are too slow are cut off.
// - Both directions count toward the owner's total and daily amount, holding the owner's row lock while reserving space; when the disk is low, web files stop first, the phone-upload line is lower and not affected.
// - Deleted after 30 days.
import { createHash } from 'node:crypto'
import { type FileHandle, mkdir, open as openFd, readdir, rm, statfs } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type pg from 'pg'
import type { Ctx } from '../context.ts'
import { one, q, rateHit } from '../db.ts'
import { ApiError, bad, notFound } from '../errors.ts'
import { DAY_MS, rateKey, utcDay } from '../people/common.ts'
import { inTx } from '../people/mailbox.ts'
import { randomId } from '../security/crypto.ts'
import {
  FILES_MIN_FREE_MB_DEFAULT,
  OWNER_FILE_MB_PER_DAY_DEFAULT,
  OWNER_FILES_MB_DEFAULT,
  WEB_FILE_MB_PER_DAY_DEFAULT,
  WEB_FILES_PER_DAY_DEFAULT,
  webOf,
} from './config.ts'
import { FILE_CHUNK, FILE_CHUNK_EXTRA, openChunk, sealChunk, webSeal, webTryOpen } from './vault.ts'

const MB = 1024 * 1024
export const FILE_MAX = 20 * MB
/** Sent by the clone to visitors (half-finished screenshots, material it may send) */
export const OUT_FILE_MAX = 4 * MB
export const FILE_KEEP_MS = 30 * DAY_MS
/** Files in one conversation add up to at most this much (files handed in by blocked people do not count toward the owner's, this cap stops them) */
export const THREAD_FILES_MAX = 512 * MB
/** Reserved space that was never fully received is cleaned up after this long */
export const UPLOAD_STALE_MS = 3600_000
/** Uploading: if no new bytes come for this long, or the transfer has taken this long in total, disconnect (slow uploads can hold quota) */
export const UPLOAD_IDLE_MS = 20_000
export const UPLOAD_MAX_MS = 5 * 60_000
/** Fetching: one transfer may take at most this long */
export const DOWNLOAD_MAX_MS = 10 * 60_000
export const DOWNLOADS_PER_MIN = 120
export const SLOTS_UP: [number, number] = [2, 16]
/** Visitor uploads: 1 at a time per account; at most 4 from the same visitor address regardless of how many accounts (otherwise several accounts uploading slowly could fill up the whole server, L2) */
export const VISITOR_UP_EACH = 1
export const IP_UP_MAX = 4
export const SLOTS_DOWN: [number, number] = [4, 64]
const FILE_ID = /^vf_[a-f0-9]{24}$/

export interface FileRef {
  file_id: string
  name: string
  size: number
  mime: string
}

// ---------------------------------------------------------------- simultaneous transfers

/** Transfers in flight: one gate per account and one for the whole server. Counted in this process's memory (one machine in the first version), reset naturally on restart. */
export class TransferSlots {
  private held = new Map<string, number>()
  total = 0
  /** Bytes being received and not yet written (not visible on disk, subtracted first when computing free space) */
  bytes = 0
  private readonly per: number
  private readonly all: number
  constructor([per, all]: [number, number]) {
    this.per = per
    this.all = all
  }
  /** Take one, returning the release function (calling it several times releases only once); 429 when full */
  take(account: string, bytes = 0, per = this.per): () => void {
    const n = this.held.get(account) ?? 0
    if (n >= per || this.total >= this.all)
      throw new ApiError(429, 'rate_limited', 'Too many simultaneous transfers, try again shortly', 5, { reason: 'busy' })
    this.held.set(account, n + 1)
    this.total += 1
    this.bytes += bytes
    let done = false
    return () => {
      if (done) return
      done = true
      const left = (this.held.get(account) ?? 1) - 1
      if (left > 0) this.held.set(account, left)
      else this.held.delete(account)
      this.total -= 1
      this.bytes -= bytes
    }
  }
}
const slots = new WeakMap<Ctx, { up: TransferSlots; down: TransferSlots; ip: TransferSlots }>()
export function slotsOf(ctx: Ctx): { up: TransferSlots; down: TransferSlots; ip: TransferSlots } {
  let s = slots.get(ctx)
  if (!s) {
    const c = webOf(ctx).slots
    s = { up: new TransferSlots(c?.up ?? SLOTS_UP), down: new TransferSlots(c?.down ?? SLOTS_DOWN), ip: new TransferSlots([IP_UP_MAX, Number.MAX_SAFE_INTEGER]) }
    slots.set(ctx, s)
  }
  return s
}

const dirOf = (ctx: Ctx) => webOf(ctx).filesDir ?? path.resolve('.run-dev/visitor-files')
/** Location on disk: the id format is checked first, then verified not to escape the directory */
function fileOf(ctx: Ctx, id: string): string {
  if (!FILE_ID.test(id)) throw notFound()
  const dir = dirOf(ctx)
  const p = path.join(dir, id)
  if (path.dirname(p) !== path.normalize(dir).replace(/\/$/, '')) throw notFound()
  return p
}

/** File name shown to people: keep only the last segment, strip control characters, invisible characters and path separators, also leading dots; at most 120 characters */
export function cleanFileName(raw: string): string {
  const last = raw.normalize('NFC').split(/[\\/]/).pop() ?? ''
  const name = last
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029<>:"|?*]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
  return [...name].slice(0, 120).join('') || 'file'
}

const starts = (b: Buffer, hex: string, at = 0) => b.subarray(at, at + hex.length / 2).toString('hex') === hex
const ZIP_MARKS = ['[Content_Types].xml', 'word/document', 'xl/workbook', 'ppt/presentation'] as const
const OFFICE = 'application/vnd.openxmlformats-officedocument.'
const refused = () => new ApiError(422, 'limit_reached', 'Only images, PDF, text and common documents are accepted', undefined, { reason: 'kind' })

/** Recognize the type as it arrives, without holding the whole file: look at the header; an Office document is a zip containing word/, xl/ or ppt/; text must be valid UTF-8 as a whole. Rejected ones throw 422 right away. */
export class Sniffer {
  private head: Buffer | null = Buffer.alloc(0)
  private mime: string | null = null
  private mode: 'fixed' | 'zip' | 'text' = 'fixed'
  private tail = ''
  private marks = new Set<string>()
  private text = new TextDecoder('utf-8', { fatal: true })

  push(c: Buffer): void {
    if (this.head) {
      this.head = Buffer.concat([this.head, c])
      if (this.head.length < 16) return
      c = this.head
      this.head = null
      this.decide(c)
    }
    this.feed(c)
  }
  end(): string {
    if (this.head) {
      const c = this.head
      this.head = null
      this.decide(c)
      this.feed(c)
    }
    if (this.mode === 'fixed') return this.mime as string
    if (this.mode === 'text') {
      try {
        this.text.decode()
      } catch {
        throw refused()
      }
      return 'text/plain'
    }
    const has = (m: string) => this.marks.has(m)
    if (has(ZIP_MARKS[0])) {
      if (has(ZIP_MARKS[1])) return `${OFFICE}wordprocessingml.document`
      if (has(ZIP_MARKS[2])) return `${OFFICE}spreadsheetml.sheet`
      if (has(ZIP_MARKS[3])) return `${OFFICE}presentationml.presentation`
    }
    throw refused()
  }
  private decide(b: Buffer): void {
    const brand = b.subarray(8, 12).toString('latin1')
    if (starts(b, 'ffd8ff')) this.mime = 'image/jpeg'
    else if (starts(b, '89504e470d0a1a0a')) this.mime = 'image/png'
    else if (starts(b, '474946383761') || starts(b, '474946383961')) this.mime = 'image/gif'
    else if (starts(b, '52494646') && starts(b, '57454250', 8)) this.mime = 'image/webp'
    else if (starts(b, '66747970', 4) && /^(heic|heix|mif1|msf1|avif)$/.test(brand))
      this.mime = brand === 'avif' ? 'image/avif' : 'image/heic'
    else if (starts(b, '255044462d')) this.mime = 'application/pdf'
    else if (starts(b, 'd0cf11e0a1b11ae1')) this.mime = 'application/msword'
    else if (starts(b, '504b0304')) this.mode = 'zip'
    // Web pages, SVG and scripts also fall into text and are all treated as plain text
    else this.mode = 'text'
  }
  private feed(c: Buffer): void {
    if (this.mode === 'zip') {
      const t = this.tail + c.toString('latin1')
      for (const m of ZIP_MARKS) if (t.includes(m)) this.marks.add(m)
      this.tail = t.slice(-32)
    } else if (this.mode === 'text') {
      let t: string
      try {
        t = this.text.decode(c, { stream: true })
      } catch {
        throw refused()
      }
      if (/[\u0000-\u0008\u000e-\u001a\u001c-\u001f]/.test(t)) throw refused()
    }
  }
}

// ---------------------------------------------------------------- receive

/** The request body stream; a JSON body gives 400 */
export function rawBody(req: FastifyRequest): Readable {
  if (!(req.body instanceof Readable)) throw bad('The request body must be the file itself (Content-Type: application/octet-stream)')
  return req.body
}
/** The size the request header states: missing or malformed gives 400, too big 413, all before reading the body */
export function declaredSize(req: FastifyRequest, max: number): number {
  const h = req.headers['content-length']
  if (typeof h !== 'string' || !/^\d{1,12}$/.test(h)) throw bad('Content-Length is required')
  const n = Number(h)
  if (n === 0) throw bad('The file is empty')
  if (n > max) throw new ApiError(413, 'limit_reached', `A file may be at most ${max / MB} MB`, undefined, { reason: 'too_big' })
  return n
}
/** File name in the request header (encodeURIComponent applied) */
export function headerFileName(req: FastifyRequest): string {
  const h = req.headers['x-file-name']
  if (typeof h !== 'string' || h.length > 1000) return 'file'
  try {
    return decodeURIComponent(h)
  } catch {
    throw bad('X-File-Name must be encoded with encodeURIComponent')
  }
}

/** The id of this upload, reused when resending after a dropped connection (X-Client-Id, same rules as client_id); optional */
export function headerClientId(req: FastifyRequest): string | undefined {
  const h = req.headers['x-client-id']
  if (h === undefined) return undefined
  if (typeof h !== 'string' || !/^[A-Za-z0-9_-]{8,40}$/.test(h)) throw bad('Invalid X-Client-Id format')
  return h
}

/** Reserve a day's bytes (one conditional write, so concurrency never over-grants); false if it cannot be reserved. When c is a transaction connection, a rollback releases it too */
async function takeBytes(db: Ctx['db'] | pg.PoolClient, key: string, size: number, cap: number, now: number): Promise<boolean> {
  const r = await one<{ count: number }>(
    db,
    `INSERT INTO rate_counters (key, window_start_ms, count) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET count = rate_counters.count + $3 WHERE rate_counters.count + $3 <= $4
     RETURNING count`,
    [key, now, size, cap],
  )
  return r !== undefined && r.count <= cap
}
const giveBack = (ctx: Ctx, key: string, n: number) =>
  q(ctx.db, 'UPDATE rate_counters SET count = GREATEST(count - $2, 0) WHERE key = $1', [key, n]).catch(() => [])

/** Whether the visitor can still upload today (counted per person, regardless of recipient): reserve count and size. Returns a function to hand back the reservation if the upload fails */
async function takeVisitorQuota(ctx: Ctx, visitor: string, size: number): Promise<() => Promise<unknown>> {
  const w = webOf(ctx)
  const now = ctx.now()
  const day = `:${utcDay(now)}`
  const over = (sec: number) => new ApiError(429, 'rate_limited', 'Enough files handed in today, try again tomorrow', sec, { reason: 'day' })
  const nKey = rateKey(ctx, 'web-file-d:', visitor, day)
  const bKey = rateKey(ctx, 'web-fileb-d:', visitor, day)
  const n = await rateHit(ctx.db, nKey, w.filesPerDay ?? WEB_FILES_PER_DAY_DEFAULT, DAY_MS, now)
  if (!n.allowed) throw over(n.resetSec)
  if (!(await takeBytes(ctx.db, bKey, size, (w.fileMbPerDay ?? WEB_FILE_MB_PER_DAY_DEFAULT) * MB, now))) {
    await giveBack(ctx, nKey, 1)
    throw over(n.resetSec)
  }
  return () => Promise.all([giveBack(ctx, nKey, 1), giveBack(ctx, bKey, size)])
}

interface Incoming {
  owner: string
  /** Who is uploading: the number of simultaneous transfers is counted per them */
  account: string
  thread: string
  direction: 'from_visitor' | 'to_visitor'
  name: string
  size: number
  /** The visitor's address (the rate limiting key); none when uploaded from the owner's PC */
  ip?: string
  /** Uploaded by a visitor the owner blocked: still accepted (it looks normal to them), does not count toward the owner's amount, and the owner does not see it */
  hidden?: boolean
}

/** Reserve space inside the transaction that locks the owner's row: total (both directions, unfinished ones count), this conversation's amount, today's amount */
async function reserve(ctx: Ctx, o: Incoming): Promise<string> {
  const w = webOf(ctx)
  const full = (why: string) => new ApiError(422, 'limit_reached', why, undefined, { reason: 'full' })
  const dir = dirOf(ctx)
  await mkdir(dir, { recursive: true })
  const fs = await statfs(dir)
  // Subtract what others are receiving and has not yet reached the disk (this one's own is already in bytes)
  const free = Number(fs.bavail) * Number(fs.bsize) - slotsOf(ctx).up.bytes
  if (free < (w.filesMinFreeMb ?? FILES_MIN_FREE_MB_DEFAULT) * MB) throw full('Server space is low, try again later')
  const now = ctx.now()
  const id = randomId('vf')
  const dayKey = rateKey(ctx, 'web-ofb-d:', o.owner, `:${utcDay(now)}`)
  const dayCap = (w.ownerFileMbPerDay ?? OWNER_FILE_MB_PER_DAY_DEFAULT) * MB
  await inTx(ctx, async (c) => {
    await c.query('SELECT 1 FROM accounts WHERE id = $1 FOR NO KEY UPDATE', [o.owner])
    const r = await one<{ mine: string; here: string; today: number | null }>(
      c,
      `SELECT COALESCE(SUM(f.size) FILTER (WHERE NOT f.hidden), 0)::bigint AS mine,
              COALESCE(SUM(f.size) FILTER (WHERE f.thread_id = $2), 0)::bigint AS here,
              (SELECT count FROM rate_counters WHERE key = $3) AS today
       FROM visitor_files f JOIN web_threads t ON t.id = f.thread_id WHERE t.owner_account = $1`,
      [o.owner, o.thread, dayKey],
    )
    if (Number(r?.mine ?? 0) + o.size > (w.ownerFilesMb ?? OWNER_FILES_MB_DEFAULT) * MB)
      throw full('Files are full on this side, try again in a few days')
    if (Number(r?.here ?? 0) + o.size > THREAD_FILES_MAX) throw full('Files in this conversation are full')
    const dayFull = () => new ApiError(429, 'rate_limited', 'Enough files on this side today, try again tomorrow', 3600, { reason: 'owner_day' })
    // A blocked person also sees "full", but it does not use up the owner's count
    if (o.hidden ? (r?.today ?? 0) + o.size > dayCap : !(await takeBytes(c, dayKey, o.size, dayCap, now))) throw dayFull()
    const made = await c.query(
      `INSERT INTO visitor_files (id, thread_id, direction, name_enc, size, hidden, created_ms, expires_ms)
       SELECT $1, t.id, $3, $4, $5, $6, $7, $8 FROM web_threads t WHERE t.id = $2`,
      [id, o.thread, o.direction, webSeal(ctx, o.name), o.size, o.hidden ?? false, now, now + FILE_KEEP_MS],
    )
    if (made.rowCount !== 1) throw notFound()
  })
  return id
}

/** Recognize as it arrives, encrypt and write as it arrives; only counts as received if exactly the stated amount arrives */
async function pour(ctx: Ctx, id: string, size: number, body: Readable): Promise<{ mime: string; sha256: string }> {
  const sniffer = new Sniffer()
  const hash = createHash('sha256')
  const fd = await openFd(fileOf(ctx, id), 'wx', 0o600)
  const began = Date.now()
  const short = () => bad('File was not fully transferred')
  try {
    const it = body.iterator({ destroyOnReturn: false })[Symbol.asyncIterator]()
    let parts: Buffer[] = []
    let have = 0
    let got = 0
    let i = 0
    const flush = async () => {
      if (have === 0) return
      await writeAll(fd, sealChunk(ctx, id, i++, size, Buffer.concat(parts, have)))
      parts = []
      have = 0
    }
    for (;;) {
      const r = await withTimeout(it.next(), Math.min(UPLOAD_IDLE_MS, began + UPLOAD_MAX_MS - Date.now())).catch((e) => {
        throw e instanceof ApiError ? e : short()
      })
      if (r.done) break
      let c = r.value as Buffer
      got += c.length
      if (got > size) throw bad('Larger than Content-Length states')
      sniffer.push(c)
      hash.update(c)
      while (c.length > 0) {
        const take = c.subarray(0, FILE_CHUNK - have)
        parts.push(take)
        have += take.length
        c = c.subarray(take.length)
        if (have === FILE_CHUNK) await flush()
      }
    }
    if (got !== size) throw short()
    const mime = sniffer.end()
    await flush()
    return { mime, sha256: hash.digest('hex') }
  } finally {
    await fd.close()
  }
}
const writeAll = async (fd: FileHandle, b: Buffer) => {
  for (let at = 0; at < b.length; ) at += (await fd.write(b, at)).bytesWritten
}
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new ApiError(400, 'invalid_request', 'Transfer too slow, disconnected')), Math.max(ms, 1))
    p.then(resolve, reject).finally(() => clearTimeout(t))
  })
}

/**
  * Receive one file. The caller has already authenticated and checked the conversation; here the quota is reserved first (simultaneous transfers, today's count, owner's total, disk), and only when all pass does reading the body begin.
  * If it fails: the row, the file on disk and the reserved amounts are all returned; the rest of the body is read and discarded so the other side can see which error it was.
 */
export async function receiveFile(ctx: Ctx, body: Readable, o: Incoming): Promise<FileRef> {
  const name = cleanFileName(o.name)
  let release: (() => void) | undefined
  let releaseIp: (() => void) | undefined
  let refund: (() => Promise<unknown>) | undefined
  let id: string | undefined
  try {
    if (o.ip !== undefined) releaseIp = slotsOf(ctx).ip.take(o.ip)
    release = slotsOf(ctx).up.take(o.account, o.size, o.ip === undefined ? undefined : (webOf(ctx).slots?.up?.[0] ?? VISITOR_UP_EACH))
    if (o.direction === 'from_visitor') refund = await takeVisitorQuota(ctx, o.account, o.size)
    id = await reserve(ctx, { ...o, name })
    const { mime, sha256 } = await pour(ctx, id, o.size, body)
    const done = await q(
      ctx.db,
      'UPDATE visitor_files SET ready = true, mime = $2, sha256 = $3 WHERE id = $1 RETURNING 1 AS x',
      [id, mime, sha256],
    )
    if (done.length !== 1) throw notFound() // The conversation was deleted while receiving
    return { file_id: id, name, size: o.size, mime }
  } catch (e) {
    await refund?.()
    if (id) {
      if (!o.hidden) await giveBack(ctx, rateKey(ctx, 'web-ofb-d:', o.owner, `:${utcDay(ctx.now())}`), o.size)
      await dropFile(ctx, id)
    }
    drain(body)
    throw e
  } finally {
    release?.()
    releaseIp?.()
  }
}
/** If it failed, the rest of the body is read and discarded so the other side can see which error it was; disconnect if it is not done within a minute */
export function drain(body: Readable): void {
  if (body.destroyed || body.readableEnded) return
  const t = setTimeout(() => body.destroy(), 60_000)
  t.unref()
  body.once('close', () => clearTimeout(t))
  body.once('end', () => clearTimeout(t))
  body.on('error', () => {})
  body.resume()
}
/** Received but not used (the message was not sent): delete both the row and the file on disk */
export async function dropFile(ctx: Ctx, id: string): Promise<void> {
  await q(ctx.db, 'DELETE FROM visitor_files WHERE id = $1', [id]).catch(() => [])
  await rm(fileOf(ctx, id), { force: true }).catch(() => {})
}

// ---------------------------------------------------------------- send

/** Files carried in a reply: all must be in this conversation, sent to this visitor and not yet expired */
export async function fileRefs(ctx: Ctx, thread: string, ids: string[]): Promise<FileRef[]> {
  const want = [...new Set(ids)]
  if (want.length === 0) return []
  const rows = await q<{ id: string; name_enc: string; size: number; mime: string }>(
    ctx.db,
    "SELECT id, name_enc, size, mime FROM visitor_files WHERE id = ANY ($1) AND thread_id = $2 AND direction = 'to_visitor' AND ready AND expires_ms > $3",
    [want, thread, ctx.now()],
  )
  if (rows.length !== want.length) throw bad('files contains a file that was not sent to this visitor')
  return want.map((id) => {
    const r = rows.find((x) => x.id === id)!
    return { file_id: r.id, name: webTryOpen(ctx, r.name_enc) ?? 'file', size: r.size, mime: r.mime }
  })
}

interface StoredFile {
  id: string
  name_enc: string
  mime: string
  size: number
}

/** Visitor fetching: ones they handed in themselves, and ones the clone sent them that are already displayed (ones in a line waiting for the owner's approval are not given) */
export async function fileForVisitor(ctx: Ctx, visitor: string, id: string): Promise<StoredFile> {
  const r = await one<StoredFile>(
    ctx.db,
    `SELECT f.id, f.name_enc, f.mime, f.size FROM visitor_files f JOIN web_threads t ON t.id = f.thread_id
     WHERE f.id = $1 AND t.visitor_account = $2 AND f.ready AND f.expires_ms > $3
       AND (f.direction = 'from_visitor'
            OR EXISTS (SELECT 1 FROM web_messages m WHERE m.thread_id = f.thread_id AND m.state = 'shown' AND f.id = ANY (m.file_ids)))`,
    [id, visitor, ctx.now()],
  )
  if (!r) throw notFound()
  return r
}
/** The owner's device fetching: files in their own conversations (both visitor-uploaded and clone-sent; none from visitors while blocked) */
export async function fileForOwner(ctx: Ctx, owner: string, id: string): Promise<StoredFile> {
  const r = await one<StoredFile>(
    ctx.db,
    `SELECT f.id, f.name_enc, f.mime, f.size FROM visitor_files f JOIN web_threads t ON t.id = f.thread_id
     WHERE f.id = $1 AND t.owner_account = $2 AND f.ready AND NOT f.hidden AND f.expires_ms > $3`,
    [id, owner, ctx.now()],
  )
  if (!r) throw notFound()
  return r
}

/**
  * Sending out: read, verify, decrypt and send chunk by chunk, never the whole file in memory; the response only starts if the first chunk decrypts (an unreadable file is a 404, not a half file).
  * Images may be shown in the web page, everything else downloads; the browser must not sniff the type or run it as a web page.
 */
export async function sendFile(ctx: Ctx, reply: FastifyReply, account: string, f: StoredFile): Promise<FastifyReply> {
  const hit = await rateHit(ctx.db, rateKey(ctx, 'web-down-m:', account), DOWNLOADS_PER_MIN, 60_000, ctx.now())
  if (!hit.allowed) throw new ApiError(429, 'rate_limited', 'Fetching too fast, try again shortly', hit.resetSec)
  const release = slotsOf(ctx).down.take(account)
  let fd: FileHandle | undefined
  try {
    fd = await openFd(fileOf(ctx, f.id), 'r').catch(() => {
      throw notFound()
    })
    const file = fd
    const count = Math.ceil(f.size / FILE_CHUNK)
    const chunk = async (i: number): Promise<Buffer> => {
      const want = Math.min(FILE_CHUNK, f.size - i * FILE_CHUNK) + FILE_CHUNK_EXTRA
      const b = Buffer.allocUnsafe(want)
      const { bytesRead } = await file.read(b, 0, want, i * (FILE_CHUNK + FILE_CHUNK_EXTRA))
      if (bytesRead !== want) throw new Error('File is shorter than expected')
      return openChunk(ctx, f.id, i, f.size, b)
    }
    const first = await chunk(0).catch(() => {
      throw notFound('This file cannot be opened')
    })
    const out = Readable.from(
      (async function* () {
        yield first
        for (let i = 1; i < count; i++) yield await chunk(i)
      })(),
      { objectMode: false, highWaterMark: FILE_CHUNK },
    )
    const timer = setTimeout(() => out.destroy(new Error('Sending too slow')), DOWNLOAD_MAX_MS)
    timer.unref()
    out.once('close', () => {
      clearTimeout(timer)
      release()
      void file.close().catch(() => {})
    })
    const name = webTryOpen(ctx, f.name_enc) ?? 'file'
    return reply
      .code(200)
      .header('Content-Type', f.mime === 'text/plain' ? 'text/plain; charset=utf-8' : f.mime)
      .header('Content-Length', String(f.size))
      .header(
        'Content-Disposition',
        `${f.mime.startsWith('image/') ? 'inline' : 'attachment'}; filename="file"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
      )
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .header('Cache-Control', 'private, no-store')
      .send(out)
  } catch (e) {
    release()
    await fd?.close().catch(() => {})
    throw e
  }
}

/** Delete files on disk (the database rows are deleted by the caller, or cascade with the conversation) */
export async function removeThreadFiles(ctx: Ctx, ids: string[]): Promise<void> {
  for (const id of ids) await rm(fileOf(ctx, id), { force: true })
}

/** Account deletion: files in conversations where I am owner or visitor, delete those on disk first (rows cascade with the conversation) */
export async function removeAccountFiles(ctx: Ctx, accountId: string, db: pg.PoolClient): Promise<void> {
  const rows = await q<{ id: string }>(
    db,
    `SELECT f.id FROM visitor_files f JOIN web_threads t ON t.id = f.thread_id WHERE t.owner_account = $1 OR t.visitor_account = $1`,
    [accountId],
  )
  await removeThreadFiles(
    ctx,
    rows.map((r) => r.id),
  )
}

/** Scheduled cleanup: expired ones, reserved-but-never-received ones; ones on disk with no database row (rows were cascade-deleted). Reservation happens before writing to disk, so ones being received are not mistaken for ownerless */
export async function sweepFiles(ctx: Ctx): Promise<number> {
  const gone = await q<{ id: string }>(
    ctx.db,
    'DELETE FROM visitor_files WHERE expires_ms <= $1 OR (NOT ready AND created_ms <= $2) RETURNING id',
    [ctx.now(), ctx.now() - UPLOAD_STALE_MS],
  )
  await removeThreadFiles(
    ctx,
    gone.map((r) => r.id),
  )
  const names = (await readdir(dirOf(ctx)).catch(() => [] as string[])).filter((n) => FILE_ID.test(n))
  if (names.length === 0) return gone.length
  const known = new Set(
    (await q<{ id: string }>(ctx.db, 'SELECT id FROM visitor_files WHERE id = ANY ($1)', [names])).map((r) => r.id),
  )
  const orphans = names.filter((n) => !known.has(n))
  await removeThreadFiles(ctx, orphans)
  return gone.length + orphans.length
}
