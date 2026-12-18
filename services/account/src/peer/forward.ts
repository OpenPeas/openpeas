// A person on this server adding, or accepting a request from, a person on another server: forwarded to the other server at the moment of the contact event (hook in contacts/requests.ts).
// Adding: sends my identity records and device list, with the purpose and the bundled name and small avatar unsealed first (the other server seals them again with its own key);
// accepting: the other side records the request they sent as accepted, so both become contacts. Both go through peer_outbox (queued if undeliverable).
import type { ContactEvent } from '../contacts/requests.ts'
import type { Ctx } from '../context.ts'
import { one } from '../db.ts'
import { personsOf } from '../people/ids.ts'
import { webTryOpen } from '../web/vault.ts'
import { enqueue, flushOutbox } from './outbox.ts'
import { myCard, remoteServerOf } from './people.ts'

export async function forwardContactEvent(ctx: Ctx, e: ContactEvent): Promise<void> {
  const [from, to, kind] = e.kind === 'accepted' ? [e.a, e.b, 'accept' as const] : [e.from, e.to, 'request' as const]
  const server = await remoteServerOf(ctx.db, to)
  // Forward only what this server's people do to people on other servers; what comes from another server (from is a stand-in) is already over there
  if (!server || (await remoteServerOf(ctx.db, from))) return
  const card = await myCard(ctx.db, from)
  const toPerson = (await personsOf(ctx.db, [to])).get(to)
  if (!card || !toPerson) return
  const body: Record<string, unknown> = { kind, from: card, to_person: toPerson }
  if (kind === 'request') {
    const r = await one<{ via: string; note_enc: string | null; card_enc: string | null; code: string | null }>(
      ctx.db,
      'SELECT via, note_enc, card_enc, code FROM contact_requests WHERE from_account = $1 AND to_account = $2 ORDER BY created_ms DESC LIMIT 1',
      [from, to],
    )
    if (r) {
      body.via = r.via === 'code' ? 'code' : 'public_name'
      if (r.code) body.code = r.code
      const note = r.note_enc ? webTryOpen(ctx, r.note_enc) : null
      if (note) body.note = note
      const face = r.card_enc ? webTryOpen(ctx, r.card_enc) : null
      if (face) body.card = JSON.parse(face)
    }
  }
  await enqueue(ctx.db, { to: server, path: '/v1/peer/requests', body, from, now: ctx.now() })
  void flushOutbox(ctx).catch(() => {})
}

/** A person on this server deleted or blocked a person on another server: tell that server to delete the contact row on the stand-in side, so they see "can't receive your messages" (same as on one server) */
export async function forwardRemove(ctx: Ctx, me: string, peer: string): Promise<void> {
  const server = await remoteServerOf(ctx.db, peer)
  if (!server || (await remoteServerOf(ctx.db, me))) return
  const card = await myCard(ctx.db, me)
  const toPerson = (await personsOf(ctx.db, [peer])).get(peer)
  if (!card || !toPerson) return
  await enqueue(ctx.db, { to: server, path: '/v1/peer/requests', body: { kind: 'remove', from: card, to_person: toPerson }, from: me, now: ctx.now() })
  void flushOutbox(ctx).catch(() => {})
}
