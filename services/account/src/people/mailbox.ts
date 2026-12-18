// Person-to-person mailbox (clone and contacts S2, architecture-people section 3, protocol-people sections 2, 8, api-account.md 2.15):
//   POST /v1/people/send          send one item (chat / ask / contact / self); a 200 {seq, server_ms} reply means delivered
//   GET  /v1/people/inbox         fetch this device's share (after, limit)
//   POST /v1/people/inbox/ack     confirm receipt (upto_seq): this device's share is deleted, and an entry whose shares were all fetched is deleted
//   POST /v1/people/retract       retract (within two minutes + 30 seconds grace): shares not yet fetched are deleted, file grants withdrawn
// The server sees only the few things in the table in section 0.3 (who sent to whom, kind, push class, size, when); envelope contents are ciphertext, stored and returned unchanged, never decrypted or signature-checked.
// Numbering: one mailbox_counters row per recipient account, incremented in the same transaction (row lock), strictly increasing per account with no gaps (a V1 pitfall).
// One item is stored in two places: one under the other account (one share per device of theirs), one under my own account (one share per my other device, to_account holds the other party), with the same server_ms.
// Deduplication: (recipient account, sender account, msg_id) is unique; resending the same item does not store it again and returns the original seq (3.9).
import { enqueue, flushOutbox } from '../peer/outbox.ts'
import { myCard, remoteServerOf } from '../peer/people.ts'
import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { Ctx } from '../context.ts'
import { PEOPLE_CAP } from '../contacts/blocks.ts'
import { cloneHomeAway } from '../clone/settings.ts'
import { one, q } from '../db.ts'
import { ApiError, bad, conflict } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { BLOB_TTL_MS } from '../blobs/routes.ts'
import { pushToDevices, type PushKind } from '../push/push.ts'
import { DAY_MS, peopleActor, requireTerms, utcDay } from './common.ts'
import { IN_ACCOUNT_SQL } from './device-removed.ts'
import { deviceKeyId } from './identity-format.ts'
import { byLocalDevice, PERSON_CAP, personsOf } from './ids.ts'
import { listedWithSameKeys, liveListed, registeredReceivers } from './receivers.ts'
import { ring } from './doorbell.ts'
import { pendingDevices } from './keys.ts'
import { inTx } from './tx.ts'
import { bumpDaily, FILE_BYTES_PREFIX, hitDeviceRate, sendLimits, takeBytes } from './limits.ts'

/** Request body limit for sending (architecture 15.1 item 1: 39 shares x at most 77 KiB each, about 3 MB with field names) */
export const SEND_BODY_LIMIT = 3 * 1024 * 1024
/** Max characters of a base64 envelope per share (77 KiB) */
export const COPY_B64_MAX = 77 * 1024
/** The other party's list has at most 20 devices; my own list minus the sending device has at most 19 */
export const COPIES_MAX = 20
export const SELF_COPIES_MAX = 19
/** An item not fully fetched is kept at most 30 days (once at least one device confirmed), hard limit 90 days (3.5) */
export const MAILBOX_KEEP_MS = 30 * DAY_MS
export const MAILBOX_HARD_MS = 90 * DAY_MS
/** "Forget me" counts only once the owner's computer has really deleted it: a phone fetching it does not count, it waits for the computer; if the computer never comes online, kept for one year at most (CC-018) */
export const FORGET_HARD_MS = 365 * DAY_MS
/** Retract: the sender judges the two minutes, the server adds 30 seconds of grace by server_ms (3.8) */
export const RETRACT_MS = 2 * 60_000 + 30_000
/** After a device is removed, how long the new list may take at most; beyond that the account pauses person-to-person messages (4.3 step 7) */
export const REMOVED_LIST_GRACE_MS = 10 * 60_000
/** Files used by contacts are kept 30 days when first referenced; after all mailbox entries referencing them have been fetched they are kept 7 more days (so the other side can download later) */
export const PEOPLE_BLOB_TTL_MS = 30 * DAY_MS
export const PEOPLE_BLOB_AFTER_FETCH_MS = 7 * DAY_MS
/** Only to my own other devices: kept 7 days (other devices may be off for days) */
export const SELF_BLOB_TTL_MS = 7 * DAY_MS
/** An account may newly reference at most this many contact files per day (sent to others plus sent to itself, combined) (L2) */
export const PEOPLE_FILES_PER_DAY = 500 * 1024 * 1024
/** Max items per inbox fetch */
export const INBOX_PAGE_MAX = 100

export { inTx }

export type MailKind = 'chat' | 'ask' | 'contact' | 'self'
export type PushClass = 'people_msg' | 'contact_request' | 'people_decide' | 'people_event' | 'none'
const KINDS: readonly MailKind[] = ['chat', 'ask', 'contact', 'self']
/**
 * Which push class each kind may carry (11.1, 3.3): contact_request is sent only by the server itself (an add-person request arrived, the other side accepted), clients cannot carry it;
 * contact does not push; self carries people_decide / people_event only for cards (self.notice) a computer sends to its own phone.
 */
export const PUSH_OK: Record<MailKind, readonly PushClass[]> = {
  chat: ['people_msg', 'none'],
  ask: ['people_decide', 'people_event', 'none'],
  contact: ['none'],
  self: ['none', 'people_decide', 'people_event'],
}

interface SendBody {
  to_account: string
  msg_id: string
  kind: string
  device_list_version: number
  copies: Record<string, string>
  self_copies?: Record<string, string>
  blob_ids?: string[]
  push_class: string
  ask_ref?: string
}
interface ListDevice {
  device_id: string
  caps: string[]
  box_pub?: string
  sign_pub?: string
}

/** The account's latest device list (only version and each device's id and capabilities); null if there is no list yet */
export async function latestList(db: Ctx['db'] | pg.PoolClient, accountId: string) {
  const row = await one<{ version: number; body: string }>(
    db,
    'SELECT version, body FROM people_device_lists WHERE account_id = $1 ORDER BY version DESC LIMIT 1',
    [accountId],
  )
  if (!row) return null
  const list = JSON.parse(row.body) as { devices: ListDevice[] }
  return { version: Number(row.version), devices: list.devices }
}

const withCaps = (devices: ListDevice[], caps: string[]) =>
  devices.filter((d) => caps.every((c) => d.caps.includes(c))).map((d) => d.device_id)
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x))

/** 409 stale_device_list: the sender refetches the list, verifies the signature and resends (3.9). version is the other party's (or my own if self) current version */
const stale = (version: number, extra: Record<string, unknown> = {}) =>
  new ApiError(409, 'stale_device_list', 'The other party\'s devices changed, fetch the device list again before sending', undefined, { version, ...extra })
/** Blocked, the other party deleted me, the other party disabled, or never a contact: always this one message (2.5, 13.1 item 7) */
const unreachable = () => new ApiError(404, 'unreachable', 'The other party cannot receive your messages right now')

/**
 * The envelope gets only a light check (the ciphertext is not looked at and the signature not verified, that is the receiver's job): it is a JSON object whose msg_id, kind, sender account, sender device and recipient device match.
 * to_account is not checked: the envelope for my own device names the other party (to_account in the AAD of protocol-people section 2).
 */
function openEnvelope(
  b64: string,
  where: string,
  want: { v: number; msg_id: string; kind: string; from_account: string; from_device: string; to_device: string },
): string {
  const raw = Buffer.from(b64, 'base64')
  if (raw.toString('base64') !== b64) throw bad(`${where} is not canonical base64`)
  let env: Record<string, unknown>
  try {
    env = JSON.parse(raw.toString('utf8')) as Record<string, unknown>
  } catch {
    throw bad(`${where} is not JSON`)
  }
  if (typeof env !== 'object' || env === null || Array.isArray(env)) throw bad(`${where} must be a JSON object`)
  for (const [k, v] of Object.entries(want)) if (env[k] !== v) throw bad(`${k} in ${where} does not match`)
  return raw.toString('utf8')
}

/**
 * Envelope version: 2 = contains person ids ps_… and the devices' own ids dk_… (architecture-identity section 7.2), 1 = local a_…, d_….
 * Every share of one message must be the same version; the other party's devices must also understand it (capabilities people/2, people/1)
 */
function envelopeVersion(b64: string): 1 | 2 {
  try {
    return (JSON.parse(Buffer.from(b64, 'base64').toString('utf8')) as { v?: unknown }).v === 2 ? 2 : 1
  } catch {
    return 1
  }
}

/** Both are still contacts (each has a row), nobody blocked anybody, the other party is not disabled: deliverable */
export async function reachable(ctx: Ctx, me: string, peer: string): Promise<boolean> {
  const row = await one<{ ok: boolean }>(
    ctx.db,
    `SELECT (a.status = 'active')
        AND EXISTS (SELECT 1 FROM contacts WHERE owner_account = $1 AND peer_account = $2)
        AND EXISTS (SELECT 1 FROM contacts WHERE owner_account = $2 AND peer_account = $1)
        AND NOT EXISTS (SELECT 1 FROM blocks WHERE (owner_account = $1 AND blocked_account = $2)
                                              OR (owner_account = $2 AND blocked_account = $1)) AS ok
     FROM accounts a WHERE a.id = $2`,
    [me, peer],
  )
  return row?.ok === true
}

/**
 * My latest list still contains a device that was "really removed (revoked) more than 10 minutes ago": pause person-to-person messages until a new list is signed on another device (4.3 step 7).
 * Devices disabled by the schedule for expired credentials (disabled: a computer off for a day, a phone unopened for a day) are still in the account and do not count as removed.
 * The removal time is recorded in devices.removed_ms (a device that logged out first, with its contacts registration already withdrawn, and is removed later also gets the 10-minute grace);
 * the scheduled cleanup clears it after one day, and a cleared value counts as "removed long ago", beyond 10 minutes. devices.account_id is not cleared on removal, so it can still be found by account.
 */
async function listOutdated(ctx: Ctx, accountId: string, ids: string[]): Promise<boolean> {
  if (ids.length === 0) return false
  const row = await one(
    ctx.db,
    `SELECT 1 AS x FROM devices d
     WHERE d.id = ANY ($1) AND d.account_id = $2 AND d.status = 'revoked' AND COALESCE(d.removed_ms, 0) <= $3 LIMIT 1`,
    [ids, accountId, ctx.now() - REMOVED_LIST_GRACE_MS],
  )
  return row !== undefined
}

export async function nextSeq(db: pg.PoolClient, accountId: string): Promise<number> {
  const r = await db.query<{ next_seq: string }>(
    'UPDATE mailbox_counters SET next_seq = next_seq + 1 WHERE account_id = $1 RETURNING next_seq',
    [accountId],
  )
  return Number(r.rows[0].next_seq)
}

/** Store one item. sealedBy: server = sealed by the server for a web visitor (web/deliver.ts); empty from = the sender account was already deleted (web.forget_me), no foreign key */
export async function storeItem(
  db: pg.PoolClient,
  o: {
    account: string
    seq: number
    msgId: string
    sealedBy?: 'e2e' | 'server'
    from: string | null
    fromDevice: string
    to: string
    kind: MailKind
    pushClass: string
    size: number
    serverMs: number
    /** Max retention; 90 days if not given; longer ones are deleted only after those shares are fetched by the computer (sweepMailbox) */
    keepMs?: number
    copies: [string, string][]
  },
): Promise<void> {
  await db.query(
    `INSERT INTO mailbox_items (account_id, seq, msg_id, from_account, from_device, to_account, kind, sealed_by, push_class,
       size, copies_total, server_ms, expires_ms)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $13, $8, $9, $10, $11, $12)`,
    [
      o.account,
      o.seq,
      o.msgId,
      o.from,
      o.fromDevice,
      o.to,
      o.kind,
      o.pushClass,
      o.size,
      o.copies.length,
      o.serverMs,
      o.serverMs + (o.keepMs ?? MAILBOX_HARD_MS),
      o.sealedBy ?? 'e2e',
    ],
  )
  for (const [device, body] of o.copies)
    await db.query('INSERT INTO mailbox_copies (account_id, seq, device_id, body) VALUES ($1, $2, $3, $4)', [
      o.account,
      o.seq,
      device,
      body,
    ])
}

/** After sending: doorbell and push (errors are only logged one line and do not affect the already returned "delivered") */
export async function afterSend(
  ctx: Ctx,
  o: {
    me: string
    to: string
    kind: MailKind
    pushClass: string
    askRef?: string
    target: { seq: number; devices: string[] } | null
    mine: { seq: number; devices: string[] } | null
  },
): Promise<void> {
  if (o.target) await ring(ctx, o.to, { t: 'inbox', seq: o.target.seq }, o.target.devices)
  if (o.mine) await ring(ctx, o.me, { t: 'inbox', seq: o.mine.seq }, o.mine.devices)
  if (!o.target || o.pushClass === 'none') return
  // people_msg rings only if the recipient set notify to all for the sender; decisions and muted show only a count (11.3). people_decide and people_event cannot be turned off
  if (o.pushClass === 'people_msg') {
    const c = await one<{ notify: string; quiet_by_clone: boolean }>(
      ctx.db,
      'SELECT notify, quiet_by_clone FROM contacts WHERE owner_account = $1 AND peer_account = $2',
      [o.to, o.me],
    )
    // Exception (S6a): the notification level was lowered by the computer while the clone is receptionist, but that computer is now off or asleep and the clone cannot answer, so every sentence rings as usual;
    // when the computer is back, it follows what the computer set. The owner's own "mute message notifications" is untouched
    if (c?.notify !== 'all' && !(c?.quiet_by_clone && (await cloneHomeAway(ctx, o.to)))) return
  }
  // Push only to phones that registered the contacts capability and received this item (old versions would not understand it, section 12); the push carries only ids, not who sent it (11.1)
  const phones = await q<{ id: string }>(
    ctx.db,
    `SELECT id FROM devices WHERE id = ANY ($1) AND account_id = $2 AND kind = 'phone' AND status IN ${IN_ACCOUNT_SQL}`,
    [o.target.devices, o.to],
  )
  const data: Record<string, string> = { seq: String(o.target.seq) }
  if (o.askRef) data.ask = o.askRef
  await pushToDevices(
    ctx,
    o.to,
    phones.map((p) => p.id),
    { kind: o.pushClass as PushKind, args: {}, data },
    o.me,
  )
}

export async function sendMessage(
  ctx: Ctx,
  actor: { account_id: string; device_id: string },
  b: SendBody,
): Promise<{ seq: number; server_ms: number }> {
  const me = actor.account_id
  const dev = actor.device_id
  const kind = b.kind as MailKind
  if (!KINDS.includes(kind)) throw bad('kind must be chat, ask, contact or self')
  const isSelf = kind === 'self'
  // Enforced by the server (3.3, security helper item 11): self can be sent only to oneself, and nothing else can be sent to oneself
  if (isSelf && b.to_account !== me) throw bad('to_account must be yourself when kind is self')
  if (!isSelf && b.to_account === me) throw bad('Sending to yourself needs kind=self')
  if (!PUSH_OK[kind].includes(b.push_class as PushClass)) throw bad(`push_class cannot be ${b.push_class} when kind is ${kind}`)
  const version = envelopeVersion(Object.values(b.copies)[0] ?? '')
  const cap = version === 2 ? PERSON_CAP : PEOPLE_CAP
  const myList = await latestList(ctx.db, me)
  const myPendingRows = await pendingDevices(ctx, me, { devices: (myList?.devices ?? []) as never })
  const peerList = isSelf ? null : await latestList(ctx.db, b.to_account)
  // Unified ID: the recipient is on another server (this server only has his stand-in): the envelope is queued in peer_outbox and sent over, nothing is stored here
  const remote = isSelf ? null : await remoteServerOf(ctx.db, b.to_account)
  if (remote && version !== 2) throw new ApiError(409, 'needs_update', 'The other party is on another server, send with the new version')
  // Version 2 is keyed by dk_…: replace with local device ids per the list, and use local ids from here on
  if (version === 2) {
    const mineKnown = [...(myList?.devices ?? []), ...myPendingRows]
    b = {
      ...b,
      copies: byLocalDevice(b.copies, isSelf ? mineKnown : (peerList?.devices ?? [])),
      ...(b.self_copies ? { self_copies: byLocalDevice(b.self_copies, mineKnown) } : {}),
    }
  }
  const selfCopies = Object.entries(b.self_copies ?? {})
  if (isSelf && selfCopies.length > 0) throw bad('self_copies must be empty when kind is self')
  if (b.ask_ref !== undefined && kind !== 'ask' && kind !== 'self') throw bad('ask_ref is allowed only when kind is ask or self')
  const copies = Object.entries(b.copies)
  if (copies.length === 0) throw bad('copies must not be empty')
  if (copies.some(([d]) => d === dev) || selfCopies.some(([d]) => d === dev)) throw bad('No share is needed for the sending device itself')
  if (selfCopies.some(([d]) => b.copies[d] !== undefined)) throw bad('The same device appears in both copies and self_copies')
  const blobIds = [...new Set(b.blob_ids ?? [])]

  const limits = await sendLimits(ctx, ctx.db, me)
  await hitDeviceRate(ctx, dev, limits.devicePerMinute)
  // A resend (the 200 was not received) is recognized first: return the original number directly, skipping the list checks (if the other party's list changed meanwhile, no 409 stale_device_list)
  const early = await one<{ to_account: string; seq: string; server_ms: string }>(
    ctx.db,
    'SELECT to_account, seq, server_ms FROM mailbox_sent WHERE from_account = $1 AND msg_id = $2',
    [me, b.msg_id],
  )
  if (early) {
    if (early.to_account !== b.to_account) throw conflict('msg_id was already used')
    return { seq: Number(early.seq), server_ms: Number(early.server_ms) }
  }

  // My own list: the sending device must be in it (the other party verifies signatures against the list); for self it may also be a newly "registered but not yet in the list" device (self.device.join)
  const myPending = myPendingRows.map((d) => d.device_id)
  const myCapable = withCaps(myList?.devices ?? [], [cap])
  // "In the list" also requires matching keys: a device re-registered with a new key after logout has the old key in the list, so it counts as "registered but not yet in the list" and may send only self
  const listed = await listedWithSameKeys(ctx.db, me, myList?.devices ?? [], dev, cap)
  if (!listed && !(isSelf && myPending.includes(dev)))
    throw new ApiError(409, 'device_not_listed', 'This device is not in your device list yet, allow it from another device first')

  if (!isSelf) {
    if (await listOutdated(ctx, me, (myList?.devices ?? []).map((d) => d.device_id)))
      throw new ApiError(409, 'device_list_outdated', 'A device was removed, confirm on another device before sending')
    if (!(await reachable(ctx, me, b.to_account))) throw unreachable()
    const need = kind === 'ask' ? [cap, 'ask/1'] : [cap]
    const expected = peerList ? withCaps(peerList.devices, need) : []
    // The other party's list has devices that can receive contact messages, but none can receive now (all logged out, or re-keyed after logging out and not in a new list yet):
    // reply 404 exactly like the other four unreachable cases, ahead of update checks, list version, envelope and files, so sending an old version number reveals no difference
    const peopleListed = (peerList?.devices ?? []).filter((d) => d.caps.includes(PEOPLE_CAP))
    if (peopleListed.length > 0 && !remote) {
      const live = await liveListed(ctx.db, b.to_account, peopleListed, PEOPLE_CAP)
      if (live.size === 0 || (expected.length > 0 && !expected.some((d) => live.has(d)))) throw unreachable()
    }
    if (expected.length === 0) throw new ApiError(409, 'needs_update', 'The other party can receive only after updating CouchShip')
    if (b.device_list_version !== peerList!.version) throw stale(peerList!.version)
    if (!sameSet(copies.map(([d]) => d), expected)) throw stale(peerList!.version)
    // My own shares: not one of my other capable devices in the list may be missing; extras may only be "registered but not yet in the list"
    const mustMine = myCapable.filter((d) => d !== dev)
    const mayMine = new Set([...mustMine, ...myPending.filter((d) => d !== dev)])
    const sc = selfCopies.map(([d]) => d)
    if (!mustMine.every((d) => sc.includes(d)) || !sc.every((d) => mayMine.has(d)))
      throw stale(peerList!.version, { self_version: myList?.version ?? 0 })
  } else {
    const myVersion = myList?.version ?? 0
    if (b.device_list_version !== myVersion) throw stale(myVersion)
    // Allowed recipient devices for self = my capable devices in the list + those registered but not yet in the list, minus the sending device (protocol-people 3.2 addendum); sending to all is not required
    const allowed = new Set([...myCapable, ...myPending].filter((d) => d !== dev))
    if (!copies.every(([d]) => allowed.has(d))) throw stale(myVersion)
  }

  // Envelope check + decode into the stored form
  let want = { v: 1, msg_id: b.msg_id, kind, from_account: me, from_device: dev }
  let wire = new Map<string, string>()
  if (version === 2) {
    const all = [...(myList?.devices ?? []), ...myPendingRows, ...(peerList?.devices ?? [])]
    wire = new Map(all.flatMap((d): [string, string][] => (d.sign_pub ? [[d.device_id, deviceKeyId(d.sign_pub)]] : [])))
    const own = await one<{ sign_pub: string }>(ctx.db, 'SELECT sign_pub FROM people_devices WHERE device_id = $1', [dev])
    const person = (await personsOf(ctx.db, [me])).get(me)
    if (!person) throw conflict('This account has no identity records yet')
    want = { ...want, v: 2, from_account: person, from_device: own ? deviceKeyId(own.sign_pub) : dev }
  }
  const open = (where: string) => ([d, v]: [string, string]): [string, string] => [
    d,
    openEnvelope(v, `${where}.${d}`, { ...want, to_device: wire.get(d) ?? d }),
  ]
  const target = copies.map(open('copies'))
  const mine = selfCopies.map(open('self_copies'))
  const size = [...target, ...mine].reduce((n, [, body]) => n + Buffer.byteLength(body, 'utf8'), 0)

  // Files: only ones uploaded by the caller
  if (blobIds.length > 0) {
    const own = await q<{ blob_id: string }>(ctx.db, 'SELECT blob_id FROM blobs WHERE blob_id = ANY ($1) AND account_id = $2', [
      blobIds,
      me,
    ])
    if (own.length !== blobIds.length) throw bad('blob_ids contains a file you did not upload')
  }

  const day = utcDay(ctx.now())
  const result = await inTx(ctx, async (c) => {
    // Take the counter row locks of the two recipient accounts in account id order (a pair sending to each other at the same time will not wait on each other)
    const accounts = [...new Set([b.to_account, me])].sort()
    for (const a of accounts)
      await c.query('INSERT INTO mailbox_counters (account_id) VALUES ($1) ON CONFLICT (account_id) DO NOTHING', [a])
    await c.query('SELECT 1 FROM mailbox_counters WHERE account_id = ANY ($1) ORDER BY account_id FOR UPDATE', [accounts])
    // Duplicate check inside the lock: resending the same item returns the original number and stores and counts nothing more (recognized even if the other party fetched it and the entry was deleted, via mailbox_sent)
    const dup = await one<{ to_account: string; seq: string; server_ms: string }>(
      c,
      'SELECT to_account, seq, server_ms FROM mailbox_sent WHERE from_account = $1 AND msg_id = $2',
      [me, b.msg_id],
    )
    if (dup) {
      if (dup.to_account !== b.to_account) throw conflict('msg_id was already used')
      return { seq: Number(dup.seq), server_ms: Number(dup.server_ms), fresh: null }
    }
    // Store only for devices that can still receive (in the other party's list but already removed or logged out: not stored; the other party's also need the key to match the list).
    // If none is left, do not accept: reply 404 like the other four "cannot receive" cases (with one device left, logging out = cannot receive from outside), never 200 which would make people think it was delivered (3.5).
    // Checked once before; checked again here inside the lock against concurrency (a logout happening right now). Self sent only to a logged-out device also gets 404,
    // not stale_device_list (the client would refetch the list, get the same device, and retry forever)
    const liveTarget = isSelf
      ? await registeredReceivers(c, me, target.map(([d]) => d), cap)
      : remote
        ? new Set(target.map(([d]) => d))
        : await liveListed(c, b.to_account, (peerList?.devices ?? []).filter((d) => target.some(([t]) => t === d.device_id)), cap)
    const targetCopies = target.filter(([d]) => liveTarget.has(d))
    if (targetCopies.length === 0) throw unreachable()
    if (!isSelf) {
      await bumpDaily(ctx, c, {
        accountId: me,
        peer: b.to_account,
        day,
        bucket: kind === 'contact' ? 'contact' : 'msg',
        cap: kind === 'contact' ? limits.contactPerDay : limits.peerPerDay,
      })
      await bumpDaily(ctx, c, { accountId: me, peer: '*', day, bucket: 'total', cap: limits.totalPerDay })
    }
    await takeBytes(ctx, c, me, day, size, limits.bytesPerDay)
    const serverMs = ctx.now()
    const seq = await nextSeq(c, b.to_account)
    await c.query(
      'INSERT INTO mailbox_sent (from_account, msg_id, to_account, seq, server_ms, kind) VALUES ($1, $2, $3, $4, $5, $6)',
      [me, b.msg_id, b.to_account, seq, serverMs, kind],
    )
    if (remote) {
      const card = await myCard(ctx.db, me)
      const toPerson = (await personsOf(c, [b.to_account])).get(b.to_account)
      await enqueue(c, {
        to: remote,
        path: '/v1/peer/deliver',
        from: me,
        msgId: b.msg_id,
        now: serverMs,
        body: {
          from: card,
          items: [{ to_person: toPerson, msg_id: b.msg_id, kind, push_class: b.push_class, ...(b.ask_ref ? { ask_ref: b.ask_ref } : {}), ...(blobIds.length > 0 ? { blob_ids: blobIds } : {}), copies: Object.fromEntries(targetCopies.map(([d, env]) => [wire.get(d) ?? d, Buffer.from(env, 'utf8').toString('base64')])) }],
        },
      })
    } else await storeItem(c, {
      account: b.to_account,
      seq,
      msgId: b.msg_id,
      from: me,
      fromDevice: dev,
      to: b.to_account,
      kind,
      pushClass: b.push_class,
      size,
      serverMs,
      copies: targetCopies,
    })
    let mineOut: { seq: number; devices: string[] } | null = null
    if (!isSelf && mine.length > 0) {
      const liveMine = await registeredReceivers(c, me, mine.map(([d]) => d), cap)
      const mineCopies = mine.filter(([d]) => liveMine.has(d))
      if (mineCopies.length > 0) {
        const mySeq = await nextSeq(c, me)
        await storeItem(c, {
          account: me,
          seq: mySeq,
          msgId: b.msg_id,
          from: me,
          fromDevice: dev,
          to: b.to_account,
          kind,
          pushClass: 'none',
          size,
          serverMs,
          copies: mineCopies,
        })
        mineOut = { seq: mySeq, devices: mineCopies.map(([d]) => d) }
      }
    }
    if (blobIds.length > 0) {
      // Only the first reference counts toward today's quota (it still has the 24-hour limit from upload, it just was never referenced); forwarding old ones no longer counts
      const [{ n }] = await q<{ n: string }>(
        c,
        'SELECT COALESCE(SUM(bytes), 0) AS n FROM blobs WHERE blob_id = ANY ($1) AND account_id = $2 AND expires_at_ms - created_at_ms <= $3',
        [blobIds, me, BLOB_TTL_MS],
      )
      await takeBytes(ctx, c, me, day, Number(n), PEOPLE_FILES_PER_DAY, FILE_BYTES_PREFIX)
      // Files used by contacts: when first referenced, kept 30 days if sent to others, 7 days if sent only to oneself (an existing longer expiry is not shortened); for those sent to others, record a grant for the recipient account (3.7)
      await c.query('UPDATE blobs SET expires_at_ms = GREATEST(expires_at_ms, $3) WHERE blob_id = ANY ($1) AND account_id = $2', [
        blobIds,
        me,
        serverMs + (isSelf ? SELF_BLOB_TTL_MS : PEOPLE_BLOB_TTL_MS),
      ])
      if (!isSelf)
        for (const id of blobIds)
          await c.query(
            'INSERT INTO blob_grants (blob_id, account_id, seq, granted_ms) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
            [id, b.to_account, seq, serverMs],
          )
    }
    return { seq, server_ms: serverMs, fresh: { target: { seq, devices: remote ? [] : targetCopies.map(([d]) => d) }, mine: mineOut } }
  })
  if (remote && result.fresh) void flushOutbox(ctx).catch(() => {})
  if (result.fresh) {
    const f = result.fresh
    void afterSend(ctx, {
      me,
      to: b.to_account,
      kind,
      pushClass: b.push_class,
      askRef: b.ask_ref,
      target: f.target.devices.length > 0 ? f.target : null,
      mine: f.mine,
    }).catch(() => ctx.warn?.('mailbox doorbell or push was not sent'))
  }
  return { seq: result.seq, server_ms: result.server_ms }
}

type InboxItem = { seq: number; server_ms: number; sealed_by: string; envelope: unknown }

export async function readInbox(
  ctx: Ctx,
  accountId: string,
  deviceId: string,
  after: number,
  limit: number,
): Promise<{ items: InboxItem[]; more: boolean }> {
  const rows = await q<{ seq: string; server_ms: string; sealed_by: string; body: string }>(
    ctx.db,
    `SELECT i.seq, i.server_ms, i.sealed_by, c.body FROM mailbox_copies c
     JOIN mailbox_items i ON i.account_id = c.account_id AND i.seq = c.seq
     WHERE c.account_id = $1 AND c.device_id = $2 AND c.seq > $3
     ORDER BY c.seq LIMIT $4`,
    [accountId, deviceId, after, limit + 1],
  )
  const items = rows.slice(0, limit).map((r) => ({
    seq: Number(r.seq),
    server_ms: Number(r.server_ms),
    sealed_by: r.sealed_by,
    envelope: JSON.parse(r.body) as unknown,
  }))
  return { items, more: rows.length > limit }
}

/** One item (for the notification extension): only this device's share */
export async function readItem(ctx: Ctx, accountId: string, deviceId: string, seq: number): Promise<InboxItem | null> {
  const r = await one<{ seq: string; server_ms: string; sealed_by: string; body: string }>(
    ctx.db,
    `SELECT i.seq, i.server_ms, i.sealed_by, c.body FROM mailbox_copies c
     JOIN mailbox_items i ON i.account_id = c.account_id AND i.seq = c.seq
     WHERE c.account_id = $1 AND c.device_id = $2 AND c.seq = $3`,
    [accountId, deviceId, seq],
  )
  if (!r) return null
  return { seq: Number(r.seq), server_ms: Number(r.server_ms), sealed_by: r.sealed_by, envelope: JSON.parse(r.body) }
}

/** Confirm receipt up to upto_seq: this device's share is deleted, the cursor moves forward (never back), and an entry whose shares were all fetched is deleted */
export async function ackInbox(ctx: Ctx, accountId: string, deviceId: string, upto: number): Promise<number> {
  return inTx(ctx, async (c) => {
    const gone = await q<{ seq: string }>(
      c,
      'DELETE FROM mailbox_copies WHERE account_id = $1 AND device_id = $2 AND seq <= $3 RETURNING seq',
      [accountId, deviceId, upto],
    )
    await c.query(
      `INSERT INTO mailbox_cursors (account_id, device_id, acked_seq, updated_ms) VALUES ($1, $2, $3, $4)
       ON CONFLICT (account_id, device_id) DO UPDATE SET acked_seq = GREATEST(mailbox_cursors.acked_seq, EXCLUDED.acked_seq),
         updated_ms = EXCLUDED.updated_ms`,
      [accountId, deviceId, upto, ctx.now()],
    )
    const seqs = gone.map((r) => Number(r.seq))
    if (seqs.length > 0)
      await c.query(
        `DELETE FROM mailbox_items i WHERE i.account_id = $1 AND i.seq = ANY ($2)
         AND NOT EXISTS (SELECT 1 FROM mailbox_copies c WHERE c.account_id = i.account_id AND c.seq = i.seq)`,
        [accountId, seqs],
      )
    const cur = await one<{ acked_seq: string }>(
      c,
      'SELECT acked_seq FROM mailbox_cursors WHERE account_id = $1 AND device_id = $2',
      [accountId, deviceId],
    )
    return Number(cur?.acked_seq ?? upto)
  })
}

/**
 * Retract (3.8): the sender may retract within two minutes; the server rechecks with 30 seconds of grace by server_ms, beyond that 409 too_late.
 * Deletes all not-yet-fetched shares of this item (under the other account and under mine) and withdraws file grants; ones already fetched are erased by the receiving client on chat.retract.
 * If not found (everything was already fetched, or the id is wrong), still 204: the client sends the retract message itself (chat.retract) regardless.
 */
/**
 * Retract (3.6): finds the other side's (to_account, seq) via the dedup record mailbox_sent, which works even if the other party already fetched it and the entry was deleted;
 * deletes the file grants for that number (the other party cannot download the files even after fetching), and files nobody references expire now; the two minutes are judged by mailbox_sent.server_ms.
 * Only chat may be retracted (retracting an ask would put the task state out of sync; changing a task goes through the task's own messages). If this item is not found (never sent, or the dedup record is past 30 days), 204 and nothing is done.
 */
export async function retract(ctx: Ctx, me: string, to: string, msgId: string): Promise<void> {
  await inTx(ctx, async (c) => {
    const sent = await one<{ to_account: string; seq: string; server_ms: string; kind: string }>(
      c,
      'SELECT to_account, seq, server_ms, kind FROM mailbox_sent WHERE from_account = $1 AND msg_id = $2 FOR UPDATE',
      [me, msgId],
    )
    if (!sent || sent.to_account !== to) return
    if (sent.kind !== 'chat') throw bad('Only chat messages can be retracted')
    if (ctx.now() - Number(sent.server_ms) > RETRACT_MS) throw new ApiError(409, 'too_late', 'More than two minutes passed, cannot retract')
    // The other side's item, plus the share on my other devices (in my mailbox, numbered under my account)
    const mine = await q<{ seq: string }>(
      c,
      'SELECT seq FROM mailbox_items WHERE account_id = $1 AND from_account = $1 AND msg_id = $2 AND to_account = $3 FOR UPDATE',
      [me, msgId, to],
    )
    const slots: [string, string][] = [[to, sent.seq], ...mine.map((m): [string, string] => [me, m.seq])]
    const blobs = new Set<string>()
    for (const [account, seq] of slots) {
      const grants = await q<{ blob_id: string }>(
        c,
        'DELETE FROM blob_grants WHERE account_id = $1 AND seq = $2 RETURNING blob_id',
        [account, seq],
      )
      for (const g of grants) blobs.add(g.blob_id)
      await c.query('DELETE FROM mailbox_items WHERE account_id = $1 AND seq = $2', [account, seq])
    }
    // Files nobody references: expiry set to now, and the scheduled cleanup deletes them from disk too
    for (const id of blobs)
      await c.query(
        `UPDATE blobs SET expires_at_ms = $2 WHERE blob_id = $1 AND account_id = $3
         AND NOT EXISTS (SELECT 1 FROM blob_grants WHERE blob_id = $1)`,
        [id, ctx.now() - 1, me],
      )
  })
}

export interface MailboxSweepResult {
  items_deleted: number
  blobs_shortened: number
  notify_tokens_deleted: number
}

/**
 * Scheduled cleanup (called every round by sweep.ts, 3.5):
 *   - entries whose shares were all fetched are deleted;
 *   - those at 30 days with at least one device confirmed are deleted; those reaching expires_ms (90 days) are always deleted;
 *     "forget me" does not follow the 30-day rule: kept while a computer has not fetched it, one year at most;
 *   - contact files no mailbox entry references any more: expiry set to at most 7 more days (sweepExpiredBlobs deletes them from disk on expiry, grants cascade);
 *   - expired dedicated tokens, presence records not reported for a day, and daily counts from two days ago are deleted.
 */
export async function sweepMailbox(ctx: Ctx): Promise<MailboxSweepResult> {
  const now = ctx.now()
  const n = async (sql: string, params: unknown[]) => (await q(ctx.db, `${sql} RETURNING 1 AS x`, params)).length
  let items_deleted = await n(
    `DELETE FROM mailbox_items i
     WHERE NOT EXISTS (SELECT 1 FROM mailbox_copies c WHERE c.account_id = i.account_id AND c.seq = i.seq)`,
    [],
  )
  items_deleted += await n(
    `DELETE FROM mailbox_items i WHERE i.server_ms <= $1
       AND (SELECT count(*) FROM mailbox_copies c WHERE c.account_id = i.account_id AND c.seq = i.seq) < i.copies_total
       AND NOT (i.expires_ms > i.server_ms + $2 AND EXISTS (
         SELECT 1 FROM mailbox_copies c JOIN devices d ON d.id = c.device_id
         WHERE c.account_id = i.account_id AND c.seq = i.seq AND d.kind = 'pc'))`,
    [now - MAILBOX_KEEP_MS, MAILBOX_HARD_MS],
  )
  items_deleted += await n('DELETE FROM mailbox_items WHERE expires_ms <= $1', [now])
  const blobs_shortened = await n(
    `UPDATE blobs b SET expires_at_ms = $1
     WHERE b.expires_at_ms > $1
       AND EXISTS (SELECT 1 FROM blob_grants g WHERE g.blob_id = b.blob_id)
       AND NOT EXISTS (SELECT 1 FROM blob_grants g JOIN mailbox_items i ON i.account_id = g.account_id AND i.seq = g.seq
                       WHERE g.blob_id = b.blob_id)`,
    [now + PEOPLE_BLOB_AFTER_FETCH_MS],
  )
  const notify_tokens_deleted = await n('DELETE FROM notify_tokens WHERE expires_ms <= $1', [now])
  await q(ctx.db, 'DELETE FROM mailbox_sent WHERE server_ms <= $1', [now - MAILBOX_KEEP_MS])
  await q(ctx.db, 'DELETE FROM pc_presence WHERE last_seen_ms <= $1', [now - DAY_MS])
  await q(ctx.db, 'DELETE FROM people_daily WHERE day < $1', [utcDay(now - 2 * DAY_MS)])
  // A device's removal time is used only for the 10-minute grace and cleared after a day (once cleared, listOutdated counts it as "removed long ago"), so a removed device row does not keep it long
  await q(ctx.db, 'UPDATE devices SET removed_ms = NULL WHERE removed_ms <= $1', [now - DAY_MS])
  return { items_deleted, blobs_shortened, notify_tokens_deleted }
}

export function registerMailboxRoutes(app: FastifyInstance, ctx: Ctx): void {
  app.post('/v1/people/send', { bodyLimit: SEND_BODY_LIMIT }, async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    await requireTerms(ctx, actor.account_id)
    const out = await sendMessage(ctx, actor, req.body as SendBody)
    return reply.code(200).send(out)
  })

  app.get('/v1/people/inbox', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const { after, limit } = req.query as { after?: string; limit?: string }
    const n = limit === undefined ? INBOX_PAGE_MAX : Math.min(Math.max(Number(limit), 1), INBOX_PAGE_MAX)
    const out = await readInbox(ctx, actor.account_id, actor.device_id, Number(after ?? 0), n)
    return reply.code(200).send(out)
  })

  app.post('/v1/people/inbox/ack', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const { upto_seq } = req.body as { upto_seq: number }
    const acked = await ackInbox(ctx, actor.account_id, actor.device_id, upto_seq)
    return reply.code(200).send({ acked_seq: acked })
  })

  app.post('/v1/people/retract', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const { to_account, msg_id } = req.body as { to_account: string; msg_id: string }
    await retract(ctx, actor.account_id, to_account, msg_id)
    return reply.code(204).send()
  })
}

