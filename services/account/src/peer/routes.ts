// Requests from other servers (unified ID, architecture-identity 7.2). All need a server signature (verifyPeer in peer/servers.ts).
//   GET  /.well-known/couchship        anyone may fetch: which server I am, my server keys
//   POST /v1/peer/requests             add-person request, accept: {kind, from:{person_id, identity:{records, home}, device_list}, to_person, via, code?, note?, card?}
//   GET  /v1/peer/profile/:person/:for another server fetches, on behalf of its own "for", the sealed profile (name and avatar ciphertext) of this server's person: "for" must be a contact of person
//   POST /v1/peer/deliver              envelopes, at most 100 per call: {from:{person_id, identity, device_list}, items:[{to_person, msg_id, kind, push_class, ask_ref?, blob_ids?, copies:{dk_…: base64}}]}
// Handing over a task (ask) uses the same path: ask_ref is sent along, used only for the push's pp.ask, and the same task overrides the earlier one; claims and nearly-due reminders live on each server and do not cross.
// Only accepted from "the server the sender's home signed for": from's home.server must be the signing server itself (standIn in peer/people.ts).
// An add-person request always gets 202 whether or not the person exists (does not reveal who is on this server). Strangers can only send add-person requests, not messages (deliver needs both sides to be contacts).
import type { FastifyInstance } from 'fastify'
import { accountByCode } from '../contacts/codes.ts'
import { acceptRequest, createRequest, fireContactEvent, type Via } from '../contacts/requests.ts'
import type { Ctx } from '../context.ts'
import { one, q, rateHit } from '../db.ts'
import { ApiError, bad } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { readBlobPart } from '../blobs/routes.ts'
import { idSettings } from '../ids/settings.ts'
import { afterSend, nextSeq, PUSH_OK, reachable, storeItem } from '../people/mailbox.ts'
import { utcDay } from '../people/common.ts'
import { deviceKeyId } from '../people/identity-format.ts'
import { PERSON_CAP } from '../people/ids.ts'
import { inTx } from '../people/tx.ts'
import { canonicalB64, getSealed, looksLikeJpeg, maySeeSealed } from '../profiles/store.ts'
import { webSeal, webSealJson } from '../web/vault.ts'
import { localByPerson, NotThem, standIn } from './people.ts'
import { onMoved, onStill } from './move.ts'
import { verifyPeer, wellKnown } from './servers.ts'
import { siteOf } from '../ids/mailbox-of.ts'
import { keyedHash } from '../security/crypto.ts'

/** New servers (within 30 days): add-person requests they may send per day; old ones that are rarely reported (architecture-identity 7.3) */
export const NEW_SERVER_REQUESTS_PER_DAY = 20
export const OLD_SERVER_REQUESTS_PER_DAY = 200
const NEW_SERVER_MS = 30 * 24 * 3600_000
const DELIVER_MAX = 100

/** Total items one other server (counted by registered domain, so changing subdomains does not help) may send per day: 2000 for new ones, 20000 for old; stand-ins it may create per day: 50 for new, 1000 for old */
const SITE_PER_DAY = { fresh: 2000, old: 20000 }
const NEW_PEOPLE_PER_DAY = { fresh: 50, old: 1000 }
/** On the receiving side, the max items one pair of people may receive per day (local sending has a per-pair limit; for other servers it is enforced here) */
export const PEER_PAIR_PER_DAY = 500

async function siteState(ctx: Ctx, origin: string): Promise<{ site: string; fresh: boolean; day: string }> {
  const site = siteOf(origin)
  const first = await one<{ m: string | null }>(ctx.db, 'SELECT min(first_seen_ms) AS m FROM peer_servers WHERE site = $1', [site])
  return { site, fresh: !first?.m || Number(first.m) > ctx.now() - NEW_SERVER_MS, day: utcDay(ctx.now()) }
}
async function siteHit(ctx: Ctx, key: string, limit: number, n = 1): Promise<boolean> {
  let ok = true
  for (let i = 0; i < n && ok; i++) ok = (await rateHit(ctx.db, key, limit, 24 * 3600_000, ctx.now())).allowed
  return ok
}
const keyOf = (ctx: Ctx, s: string) => keyedHash(ctx.config.dataKey, s)

export function registerPeerRoutes(app: FastifyInstance, ctx: Ctx): void {
  app.get('/.well-known/couchship', async (req, reply) => {
    checkInput(req)
    return reply.code(200).header('Cache-Control', 'public, max-age=300').send(wellKnown(ctx))
  })

  app.post('/v1/peer/requests', async (req, reply) => {
    // Public endpoint (authenticated by the sending server's signature, not a user credential): check the fields first, then verify the signature
    checkInput(req)
    const origin = await verifyPeer(ctx, req)
    const b = req.body as {
      kind: 'request' | 'accept' | 'remove' | 'moved' | 'still'
      from: { person_id: string; identity: { records: unknown; home: unknown }; device_list?: unknown }
      to_person: string
      via?: Via
      code?: string
      note?: string
      card?: { name: string; avatar_jpeg_b64?: string }
    }
    // Rate-limit first, identify the person afterwards (security review): counted by registered domain, so changing subdomains does not help
    const st = await siteState(ctx, origin)
    if (!(await siteHit(ctx, `peer-site:${keyOf(ctx, st.site)}:${st.day}`, st.fresh ? SITE_PER_DAY.fresh : SITE_PER_DAY.old)))
      throw new ApiError(429, 'rate_limited', 'This server sent too much today')
    if (b.kind === 'request') {
      const hit = await rateHit(ctx.db, `peer-req:${keyOf(ctx, st.site)}:${st.day}`, st.fresh ? NEW_SERVER_REQUESTS_PER_DAY : OLD_SERVER_REQUESTS_PER_DAY, 24 * 3600_000, ctx.now())
      if (!hit.allowed) throw new ApiError(429, 'rate_limited', 'This server sent too many add-person requests today', hit.resetSec)
    }
    // Move: remember which server he was on before (after identifying him it becomes the new one)
    const was = b.kind === 'moved' ? ((await one<{ server: string }>(ctx.db, 'SELECT server FROM people WHERE person_id = $1', [b.from?.person_id]))?.server ?? null) : null
    const who = await peopleOf(ctx, origin, st, b.from)
    const target = await localByPerson(ctx.db, b.to_person)
    if (b.kind === 'moved') {
      await onMoved(ctx, { standin: who.account, person: who.person, oldServer: was, newServer: origin, target })
      return reply.code(202).send({ ok: true })
    }
    if (b.kind === 'still') {
      await onStill(ctx, who.account, target)
      return reply.code(202).send({ ok: true })
    }
    if (b.kind === 'remove') {
      // He deleted or blocked this server's person on his server: delete the contact row on the stand-in side (this server's person sees "can't receive your messages", same as on one server)
      if (target) await q(ctx.db, 'DELETE FROM contacts WHERE owner_account = $1 AND peer_account = $2', [who.account, target])
      return reply.code(202).send({ ok: true })
    }
    if (b.kind === 'accept') {
      // Someone here had added him and is waiting: that counts as acceptance
      if (target) {
        const r = await one<{ id: string }>(
          ctx.db,
          "SELECT id FROM contact_requests WHERE from_account = $1 AND to_account = $2 AND state = 'pending'",
          [target, who.account],
        )
        if (r) await acceptRequest(ctx, who.account, r.id)
      }
      return reply.code(202).send({ ok: true })
    }
    let to = target
    const via: Via = b.via === 'code' || b.via === 'public_name' ? b.via : 'public_name'
    if (to && via === 'public_name' && !(await idSettings(ctx.db, to)).add_by_id) to = null
    if (to && via === 'code' && (!b.code || (await accountByCode(ctx.db, b.code.toLowerCase())) !== to)) to = null
    const face = b.card?.avatar_jpeg_b64
    const card = b.card?.name?.trim() ? { name: b.card.name.trim().slice(0, 20), ...(face && canonicalB64(face) && looksLikeJpeg(face) && Buffer.from(face, 'base64').length <= 8192 ? { avatar_jpeg_b64: face } : {}) } : null
    if (to && to !== who.account) {
      try {
        const r = await createRequest(ctx, who.account, to, via, b.note?.trim() ? webSeal(ctx, b.note.trim().slice(0, 200)) : null, via === 'code' ? (b.code as string).toLowerCase() : null, card ? webSealJson(ctx, card) : null)
        void fireContactEvent(ctx, r.event)
      } catch {
        ctx.warn?.('add-person request from another server was not created (still replying 202)')
      }
    }
    return reply.code(202).send({ ok: true })
  })

  // Another server fetches a file chunk on behalf of its recipient: person is the recipient, and his stand-in here must have a grant for this file (recorded when the letter was sent); expired ones are not served
  app.get('/v1/peer/blobs/:blob/:index/:person', async (req, reply) => {
    // Public endpoint (authenticated by the sending server's signature): check the parameters first, like the other two
    checkInput(req)
    const origin = await verifyPeer(ctx, req)
    const { blob, index, person } = req.params as { blob: string; index: string; person: string }
    const row = await one<{ ok: boolean }>(
      ctx.db,
      `SELECT EXISTS (SELECT 1 FROM blob_grants g WHERE g.blob_id = b.blob_id AND g.account_id = p.account_id) AND b.expires_at_ms >= $4 AS ok
       FROM blobs b, people p WHERE b.blob_id = $1 AND p.person_id = $2 AND p.server = $3`,
      [blob, person, origin, ctx.now()],
    )
    if (!row?.ok) throw new ApiError(404, 'not_found', 'No such file')
    const buf = await readBlobPart(ctx, blob, Number(index))
    if (!buf) throw new ApiError(404, 'not_found', 'No such chunk')
    return reply.code(200).type('application/octet-stream').send(buf)
  })

  // Another server fetches, on behalf of its own person, the name and avatar of this server's person (ciphertext; the profile key exists only on the two people's devices): given only to his contacts; without permission it answers 404 as if absent
  app.get('/v1/peer/profile/:person/:for', async (req, reply) => {
    // Public endpoint (authenticated by the sending server's signature): check the parameters first, like the other ones
    checkInput(req)
    const origin = await verifyPeer(ctx, req)
    const { person, for: asker } = req.params as { person: string; for: string }
    const owner = await localByPerson(ctx.db, person)
    // A stand-in disabled by this server is not served either (security review)
    const far = await one<{ account_id: string }>(
      ctx.db,
      "SELECT p.account_id FROM people p JOIN accounts a ON a.id = p.account_id AND a.status = 'active' WHERE p.person_id = $1 AND p.server = $2",
      [asker, origin],
    )
    if (!owner || !far || !(await maySeeSealed(ctx.db, far.account_id, owner))) throw new ApiError(404, 'not_found', 'Not found')
    const p = await getSealed(ctx.db, owner)
    if (!p) throw new ApiError(404, 'not_found', 'Not found')
    return reply.code(200).send({ account_id: person, ...p })
  })

  // At most 100 items per call and 77 KiB per device per item: larger than the global body limit, so this route alone is raised to 4 MB (security review)
  app.post('/v1/peer/deliver', { bodyLimit: 4 * 1024 * 1024 }, async (req, reply) => {
    // Public endpoint (authenticated by the sending server's signature, not a user credential): check the fields first, then verify the signature
    checkInput(req)
    const origin = await verifyPeer(ctx, req)
    const b = req.body as {
      from: { person_id: string; identity: { records: unknown; home: unknown }; device_list?: unknown }
      items: { to_person: string; msg_id: string; kind: string; push_class: string; ask_ref?: string; copies: Record<string, string>; blob_ids?: string[] }[]
    }
    if (b.items.length > DELIVER_MAX) throw bad(`At most ${DELIVER_MAX} items per call`)
    // The shape of each item (security review): push classes may only be those local sending allows; impersonating things like "new login" is not allowed
    for (const it of b.items) {
      const ok =
        it && typeof it === 'object' && typeof it.to_person === 'string' && /^m_[a-f0-9]{24}$/.test(it.msg_id) && ['chat', 'ask', 'contact'].includes(it.kind) &&
        (PUSH_OK[it.kind as 'chat'] as readonly string[]).includes(it.push_class) && it.copies && typeof it.copies === 'object' && !Array.isArray(it.copies) &&
        Object.keys(it.copies).length <= 20 && Object.values(it.copies).every((v) => typeof v === 'string' && v.length <= 78_848) &&
        (it.blob_ids === undefined || (Array.isArray(it.blob_ids) && it.blob_ids.length <= 10)) &&
        // ask_ref is like local sending: carried only for a task (kind=ask), 32 lowercase hex characters
        (it.ask_ref === undefined || (it.kind === 'ask' && typeof it.ask_ref === 'string' && /^[a-f0-9]{32}$/.test(it.ask_ref)))
      if (!ok) throw bad('one of the items is malformed')
    }
    const st = await siteState(ctx, origin)
    if (!(await siteHit(ctx, `peer-site:${keyOf(ctx, st.site)}:${st.day}`, st.fresh ? SITE_PER_DAY.fresh : SITE_PER_DAY.old, Math.max(1, b.items.length))))
      throw new ApiError(429, 'rate_limited', 'This server sent too much today')
    const who = await peopleOf(ctx, origin, st, b.from)
    const took: string[] = []
    const refused: string[] = []
    for (const it of b.items) {
      const to = await localByPerson(ctx.db, it.to_person)
      if (!to || !['chat', 'ask', 'contact'].includes(it.kind) || !(await reachable(ctx, who.account, to))) {
        refused.push(it.msg_id)
        continue
      }
      // Daily limit per pair of people (local sending has one; for other servers it is enforced on the receiving side)
      const pair = await rateHit(ctx.db, `peer-pair:${keyOf(ctx, `${who.account}|${to}`)}:${st.day}`, PEER_PAIR_PER_DAY, 24 * 3600_000, ctx.now())
      if (!pair.allowed) {
        refused.push(it.msg_id)
        continue
      }
      const r = await deliverOne(ctx, { origin, from: who, to, item: it }).catch(async () => {
        // On error do not leave a "received" mark: the sender can redeliver and it will be accepted again
        await q(ctx.db, 'DELETE FROM peer_seen WHERE origin = $1 AND from_person = $2 AND msg_id = $3', [origin, who.person, it.msg_id]).catch(() => {})
        return false
      })
      ;(r ? took : refused).push(it.msg_id)
    }
    return reply.code(200).send({ took, refused })
  })
}

/** Put one envelope into the recipient's mailbox: swap dk_… for local devices per his latest list, lightly check the envelope, deduplicate, count, ring the doorbell */
async function deliverOne(
  ctx: Ctx,
  o: { origin: string; from: { account: string; person: string }; to: string; item: { msg_id: string; kind: string; push_class: string; ask_ref?: string; copies: Record<string, string>; blob_ids?: string[] } },
): Promise<boolean> {
  const it = o.item
  const fresh = await q(
    ctx.db,
    'INSERT INTO peer_seen (origin, from_person, msg_id, at_ms) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING 1 AS x',
    [o.origin, o.from.person, it.msg_id, ctx.now()],
  )
  if (fresh.length !== 1) return true // redelivery: already received
  const list = await one<{ body: string }>(ctx.db, 'SELECT body FROM people_device_lists WHERE account_id = $1 ORDER BY version DESC LIMIT 1', [o.to])
  const devices = list ? (JSON.parse(list.body).devices as { device_id: string; sign_pub: string; caps?: string[] }[]) : []
  // Same as local sending: store only for devices that can receive this kind (version 2 needs people/2; a task also needs ask/1, which older versions would not understand)
  const need = it.kind === 'ask' ? [PERSON_CAP, 'ask/1'] : [PERSON_CAP]
  const byDk = new Map(devices.filter((d) => need.every((c) => (d.caps ?? []).includes(c))).map((d) => [deviceKeyId(d.sign_pub), d.device_id]))
  const copies: [string, string][] = []
  for (const [dk, b64] of Object.entries(it.copies)) {
    const dev = byDk.get(dk)
    if (!dev) continue
    let env: Record<string, unknown>
    try {
      env = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'))
    } catch {
      continue
    }
    if (env.v !== 2 || env.msg_id !== it.msg_id || env.kind !== it.kind || env.from_account !== o.from.person || env.to_device !== dk) continue
    copies.push([dev, Buffer.from(b64, 'base64').toString('utf8')])
  }
  if (copies.length === 0) {
    await q(ctx.db, 'DELETE FROM peer_seen WHERE origin = $1 AND from_person = $2 AND msg_id = $3', [o.origin, o.from.person, it.msg_id])
    return false
  }
  const size = copies.reduce((n, [, body]) => n + Buffer.byteLength(body, 'utf8'), 0)
  const serverMs = ctx.now()
  const seq = await inTx(ctx, async (c) => {
    await c.query('INSERT INTO mailbox_counters (account_id) VALUES ($1) ON CONFLICT (account_id) DO NOTHING', [o.to])
    await c.query('SELECT 1 FROM mailbox_counters WHERE account_id = $1 FOR UPDATE', [o.to])
    const s = await nextSeq(c, o.to)
    // The file in the letter is still on the sender's server: record it, so this server fetches it for the recipient's device when it asks
    for (const blob of (it.blob_ids ?? []).filter((x) => /^b_[a-f0-9]{24}$/.test(x)).slice(0, 10))
      await c.query('INSERT INTO peer_blobs (blob_id, account_id, origin, from_person, created_ms) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING', [blob, o.to, o.origin, o.from.person, serverMs])
    await storeItem(c, {
      account: o.to,
      seq: s,
      msgId: it.msg_id,
      from: o.from.account,
      fromDevice: Object.keys(it.copies)[0] ?? 'remote',
      to: o.to,
      kind: it.kind as 'chat',
      pushClass: it.push_class,
      size,
      serverMs,
      copies,
    })
    return s
  })
  void afterSend(ctx, { me: o.from.account, to: o.to, kind: it.kind as 'chat', pushClass: it.push_class, askRef: it.ask_ref, target: { seq, devices: copies.map(([d]) => d) }, mine: null }).catch(() =>
    ctx.warn?.('doorbell or push for a letter from another server was not sent'),
  )
  return true
}

/** Accept the sender (stand-in). New servers may create a limited number of stand-ins per day; changing subdomains does not help */
async function peopleOf(
  ctx: Ctx,
  origin: string,
  st: { site: string; fresh: boolean; day: string },
  from: { person_id: string; identity: { records: unknown; home: unknown }; device_list?: unknown },
): Promise<{ account: string; person: string }> {
  if (!from || typeof from !== 'object' || !from.identity || typeof from.identity !== 'object') throw bad('from is malformed')
  try {
    const who = await standIn(ctx, {
      origin,
      records: from.identity.records,
      home: from.identity.home,
      deviceList: from.device_list,
      mayCreate: () => siteHit(ctx, `peer-new:${keyOf(ctx, st.site)}:${st.day}`, st.fresh ? NEW_PEOPLE_PER_DAY.fresh : NEW_PEOPLE_PER_DAY.old),
    })
    if (who.person !== from.person_id) throw bad('from.person_id does not match')
    return who
  } catch (e) {
    if (e instanceof NotThem) throw e.message === 'too_many' ? new ApiError(429, 'rate_limited', 'Too many new people from this server today') : bad(e.message)
    throw e
  }
}
