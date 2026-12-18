// The server delivers things into the owner's mailbox on behalf of web visitors (protocol-people section 9):
// one sealed copy per device (envelope.ts), sealed_by = server, from_device = svc:web, in the same mailbox, numbering, doorbell and acknowledgement as person-to-person messages.
// This is the only entry point that writes server entries into the mailbox; plaintext has only three kinds: chat.say, ask.brief, web.forget_me, all carrying web.thread_id.
import type pg from 'pg'
import { PEOPLE_CAP } from '../contacts/blocks.ts'
import type { Ctx } from '../context.ts'
import { q } from '../db.ts'
import { ring } from '../people/doorbell.ts'
import { PERSON_CAP, toPersons } from '../people/ids.ts'
import { identityOf, serverOrigin } from '../people/identity.ts'
import { deviceKeyId } from '../people/identity-format.ts'
import { FORGET_HARD_MS, latestList, nextSeq, storeItem } from '../people/mailbox.ts'
import { liveListed } from '../people/receivers.ts'
import { pushToDevices } from '../push/push.ts'
import { randomId } from '../security/crypto.ts'
import { webOf } from './config.ts'
import { WEB_DEVICE, webSealer } from './envelope.ts'

export type WebPush = 'people_msg' | 'people_decide' | 'people_event' | 'none'
export interface WebPlain {
  type: 'chat.say' | 'ask.brief' | 'web.forget_me' | 'chat.no_broadcast'
  web: { thread_id: string; [k: string]: unknown }
  [k: string]: unknown
}
export interface Delivered {
  owner: string
  visitor: string
  seq: number
  devices: string[]
  push: WebPush
}

/**
  * Deliver one inside a transaction. If the owner currently has no device that can receive (all logged out, no device list yet) returns null and the caller remembers to retry later (web_messages.delivered).
  * probe: only checks whether delivery is possible, writes nothing.
  * fromGone: the visitor account was already deleted (web.forget_me); the mailbox row carries no sender account, otherwise it would be cascade-deleted.
 */
export async function deliverToOwner(
  ctx: Ctx,
  c: pg.PoolClient,
  o: { owner: string; visitor: string; plain: WebPlain; push: WebPush; fromGone?: boolean; probe?: boolean },
): Promise<Delivered | null> {
  const keys = webOf(ctx).keys
  if (!keys) return null
  const kind = o.plain.type === 'ask.brief' ? 'ask' : 'chat'
  const need = kind === 'ask' ? [PEOPLE_CAP, 'ask/1'] : [PEOPLE_CAP]
  const list = await latestList(c, o.owner)
  const able = (list?.devices ?? []).filter((d) => need.every((x) => d.caps.includes(x)))
  const live = await liveListed(c, o.owner, able, PEOPLE_CAP)
  const to = able.filter((d) => live.has(d.device_id) && d.box_pub)
  if (to.length === 0) return null
  if (o.probe) return { owner: o.owner, visitor: o.visitor, seq: 0, devices: [], push: 'none' }
  const sealer = webSealer(keys)
  const now = ctx.now()
  const msgId = randomId('m')
  const sentAt = new Date(now).toISOString()
  const plain = { schema: 1, created_at: sentAt, ...o.plain }
  // Devices on the new version: all ids written inside are person ids and device ids
  const me = await identityOf(c, o.owner)
  const person = me?.person_id
  // The server has no public address configured: use the "which server am I on" that the owner signed
  const server = serverOrigin(ctx) || (me?.home.server ?? '')
  const both = { fromAccount: o.visitor, toAccount: o.owner, plain }
  const bothNew = person === undefined ? both : await toPersons(c, both)
  const copies = to.map((d): [string, string] => {
    const v2 = person !== undefined && d.caps.includes(PERSON_CAP) && d.sign_pub !== undefined
    return [
      d.device_id,
      sealer.seal({
        msgId,
        kind,
        ...(v2 ? { ...bothNew, server } : both),
        toDevice: v2 ? deviceKeyId(d.sign_pub as string) : d.device_id,
        toBoxPub: d.box_pub as string,
        sentAt,
      }),
    ]
  })
  await c.query('INSERT INTO mailbox_counters (account_id) VALUES ($1) ON CONFLICT (account_id) DO NOTHING', [o.owner])
  const seq = await nextSeq(c, o.owner)
  await storeItem(c, {
    account: o.owner,
    seq,
    msgId,
    sealedBy: 'server',
    from: o.fromGone ? null : o.visitor,
    fromDevice: WEB_DEVICE,
    to: o.owner,
    kind,
    pushClass: o.push,
    size: copies.reduce((n, [, b]) => n + Buffer.byteLength(b, 'utf8'), 0),
    serverMs: now,
    keepMs: o.plain.type === 'web.forget_me' ? FORGET_HARD_MS : undefined,
    copies,
  })
  return { owner: o.owner, visitor: o.visitor, seq, devices: copies.map(([d]) => d), push: o.push }
}

/** After commit: doorbell and push (on error only log a line). The push carries only the mailbox id, no content and no sender. */
export async function announce(ctx: Ctx, d: Delivered | null): Promise<void> {
  if (!d) return
  try {
    await ring(ctx, d.owner, { t: 'inbox', seq: d.seq }, d.devices)
    if (d.push === 'none') return
    const phones = await q<{ id: string }>(
      ctx.db,
      "SELECT id FROM devices WHERE id = ANY ($1) AND account_id = $2 AND kind = 'phone' AND status IN ('active', 'disabled')",
      [d.devices, d.owner],
    )
    await pushToDevices(
      ctx,
      d.owner,
      phones.map((p) => p.id),
      { kind: d.push, args: {}, data: { seq: String(d.seq) } },
      d.visitor,
    )
  } catch {
    ctx.warn?.('Web visitor doorbell or push failed')
  }
}
