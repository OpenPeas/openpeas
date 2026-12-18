// Contact list, delete and block.
// Delete and block only remove the "me -> them" row: their row stays, and the reach they see becomes unreachable ("they deleted me: their row is gone, mine remains"),
// with no notification at all. Deleting both rows would make the other person disappear too, which tells them, so only one row is deleted.
import type { Ctx } from '../context.ts'
import { one, q } from '../db.ts'
import { accountEmail } from '../people/common.ts'
import { liveListed } from '../people/receivers.ts'
import { publicCard } from '../profiles/store.ts'
import { lockPair } from './requests.ts'

export type Reach = 'ok' | 'needs_update' | 'unreachable'
export type Notify = 'all' | 'decisions' | 'muted'
export const NOTIFY_VALUES: readonly Notify[] = ['all', 'decisions', 'muted']

export interface ContactItem {
  account_id: string
  email: string | null
  since_ms: number
  notify: Notify
  sealed_profile_version: number | null
  reach: Reach
  /** The current "muted" was set by the clone's home PC, not by the owner. Only returned to the PC (the Mac "people it remembers" view splits on it) */
  quiet_by_clone?: boolean
  /** Which server they are on: for people on other servers this is that server's address, for people on this server it is null. When they move, the phone leaves a "{name} moved to ..." line in the conversation */
  server: string | null
}

/** Capability for contacts support (protocol-people 1.2). If none of the other side's active devices has it = needs_update. */
export const PEOPLE_CAP = 'people/1'

/** cap: which version this device speaks (people/2 only exchanges with people/2) */
export async function listContacts(ctx: Ctx, me: string, forPc = false, cap: string = PEOPLE_CAP): Promise<ContactItem[]> {
  const rows = await q<{
    peer_account: string
    since_ms: string
    notify: Notify
    quiet_by_clone: boolean
    version: number | null
    peer_active: boolean
    back: boolean
    capable: boolean
    list_body: string | null
    by_code: string | null
    home_server: string | null
  }>(
    ctx.db,
    `SELECT c.peer_account, c.since_ms, c.notify, c.quiet_by_clone, c.by_code, p.version,
            (SELECT l.body FROM people_device_lists l WHERE l.account_id = c.peer_account ORDER BY l.version DESC LIMIT 1) AS list_body,
            (a.status = 'active') AS peer_active, a.home_server,
            EXISTS (SELECT 1 FROM contacts b WHERE b.owner_account = c.peer_account AND b.peer_account = c.owner_account) AS back,
            EXISTS (SELECT 1 FROM people_devices pd JOIN devices d ON d.id = pd.device_id
                    WHERE pd.account_id = c.peer_account AND d.status IN ('active', 'disabled') AND $2 = ANY (pd.caps)) AS capable
     FROM contacts c JOIN accounts a ON a.id = c.peer_account
     LEFT JOIN profile_sealed p ON p.account_id = c.peer_account
     WHERE c.owner_account = $1
     ORDER BY c.since_ms, c.peer_account`,
    [me, cap],
  )
  const out: ContactItem[] = []
  for (const r of rows) {
    // When the other side has a device list, go by the list: it has devices that can receive contact messages but none can currently receive (all logged out, or key changed and not yet in the new list)
    // = unreachable (like the other four, not shown as needs_update; sending also returns 404); no device in the list can receive = needs_update.
    // Without a list, go by devices that registered the capability, as before
    let reach: Reach = !r.peer_active || !r.back ? 'unreachable' : r.capable ? 'ok' : 'needs_update'
    if (reach !== 'unreachable' && r.home_server) {
      // People on other servers (stand-ins): their devices are not registered here, so only check whether the list they signed has a device that can receive (delivery is their server's business)
      const listed = r.list_body ? ((JSON.parse(r.list_body) as { devices?: { caps: string[] }[] }).devices ?? []).filter((d) => d.caps.includes(cap)) : []
      reach = listed.length > 0 ? 'ok' : 'needs_update'
    } else if (reach !== 'unreachable' && r.list_body) {
      const listed = ((JSON.parse(r.list_body) as { devices?: { device_id: string; caps: string[]; box_pub?: string; sign_pub?: string }[] })
        .devices ?? []).filter((d) => d.caps.includes(cap))
      if (listed.length === 0) reach = 'needs_update'
      else reach = (await liveListed(ctx.db, r.peer_account, listed, cap)).size > 0 ? 'ok' : 'unreachable'
    }
    out.push({
      account_id: r.peer_account,
      // Only for mutual contacts: if they deleted or blocked me, I can no longer fetch it. Anything that cannot receive is withheld,
      // otherwise "cannot receive, mailbox still exists" would mean they just logged out, and "cannot receive, mailbox gone" would mean they deleted me
      email: reach === 'unreachable' ? null : await accountEmail(ctx.db, ctx.config.dataKey, r.peer_account),
      since_ms: Number(r.since_ms),
      notify: r.notify,
      sealed_profile_version: r.version,
      reach,
      server: r.home_server,
      ...(r.by_code ? { by_code: r.by_code } : {}),
      ...(forPc ? { quiet_by_clone: r.quiet_by_clone } : {}),
    })
  }
  return out
}

/**
  * Change "mute messages" and return what it actually is afterwards (null if not my contact).
  * byClone: the clone's home PC sets them to decisions while the clone is receiving, and back to all when it stops. What the owner muted always wins:
  * (a change made by hand on that PC carries by_owner and also counts as the owner's own change.)
  * It only moves if the current value is all, or was lowered by the clone; values the owner set are left alone and are not recorded as "lowered by the clone". The check is inside one write, so concurrent changes cannot go wrong.
 */
export async function setNotify(ctx: Ctx, me: string, peer: string, notify: Notify, byClone = false): Promise<Notify | null> {
  const clone = byClone && notify !== 'muted' // the clone never sets muted; that is what the owner turns on at this PC
  const r = await one<{ notify: Notify }>(
    ctx.db,
    `UPDATE contacts SET
       notify = CASE WHEN NOT $4 OR quiet_by_clone OR notify = 'all' THEN $3 ELSE notify END,
       quiet_by_clone = CASE WHEN $4 THEN $3 = 'decisions' AND (quiet_by_clone OR notify = 'all') ELSE false END
     WHERE owner_account = $1 AND peer_account = $2 RETURNING notify`,
    [me, peer, notify, clone],
  )
  return r?.notify ?? null
}

export async function deleteContact(ctx: Ctx, me: string, peer: string): Promise<boolean> {
  const rows = await q(ctx.db, 'DELETE FROM contacts WHERE owner_account = $1 AND peer_account = $2 RETURNING 1 AS x', [
    me,
    peer,
  ])
  return rows.length > 0
}

/**
  * Block = delete my row + record a blocks row; their pending requests to me are marked expired (no longer listed on my side), and the ones I sent to them are withdrawn (no longer listed on theirs).
  * If the account does not exist (or is myself) nothing happens and the endpoint still returns 204 (does not reveal existence).
 */
export async function block(ctx: Ctx, me: string, peer: string): Promise<void> {
  if (me === peer) return
  const now = ctx.now()
  const client = await ctx.db.connect()
  try {
    await client.query('BEGIN')
    // Same per-pair lock as approving a request and adding a contact: if block and approve arrive together, a blocked person cannot end up as a contact
    await lockPair(client, me, peer)
    const there = await one(client, 'SELECT 1 FROM accounts WHERE id = $1', [peer])
    if (there) {
      // Do I already know their email: they were a contact (either side still has a row), they sent me a request, or I added them by email and they accepted.
      // Adding me by ID does not count (the request card does not carry the email). Unaccepted ones do not count either: someone who knows an account id (visitors appear in the web conversation list) could guess an email, send a request, block, and see whether the list shows the email, revealing whose account it is
      const knew = await one(
        client,
        `SELECT 1 AS x WHERE EXISTS (SELECT 1 FROM contacts WHERE (owner_account = $1 AND peer_account = $2) OR (owner_account = $2 AND peer_account = $1))
            OR EXISTS (SELECT 1 FROM contact_requests WHERE from_account = $2 AND to_account = $1 AND via <> 'public_name')
            OR EXISTS (SELECT 1 FROM contact_requests WHERE from_account = $1 AND to_account = $2 AND via = 'email' AND state = 'accepted')`,
        [me, peer],
      )
      await client.query(
        `INSERT INTO blocks (owner_account, blocked_account, created_ms, knew_email) VALUES ($1, $2, $3, $4)
         ON CONFLICT (owner_account, blocked_account) DO UPDATE SET knew_email = blocks.knew_email OR EXCLUDED.knew_email`,
        [me, peer, now, knew !== undefined],
      )
      await client.query('DELETE FROM contacts WHERE owner_account = $1 AND peer_account = $2', [me, peer])
      // Their pending requests to me are marked "expired", not "rejected": a rejection would silently swallow their re-add within 30 days after I unblock
      await client.query(
        `UPDATE contact_requests SET state = 'expired', updated_ms = $3 WHERE from_account = $2 AND to_account = $1 AND state = 'pending'`,
        [me, peer, now],
      )
      await client.query(
        `UPDATE contact_requests SET state = 'expired', updated_ms = $3 WHERE from_account = $1 AND to_account = $2 AND state = 'pending'`,
        [me, peer, now],
      )
    }
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}

export async function unblock(ctx: Ctx, me: string, peer: string): Promise<boolean> {
  const rows = await q(ctx.db, 'DELETE FROM blocks WHERE owner_account = $1 AND blocked_account = $2 RETURNING 1 AS x', [
    me,
    peer,
  ])
  return rows.length > 0
}

export interface BlockedItem {
  account_id: string
  email: string | null
  public_profile?: { display_name: string; avatar_url?: string }
  created_ms: number
  /** Which server they are on (for people on other servers, that server's address; null for this server): the phone remembers it and takes it along when moving (unified ID) */
  server: string | null
}

export async function listBlocks(ctx: Ctx, me: string): Promise<BlockedItem[]> {
  const rows = await q<{ blocked_account: string; created_ms: string; knew_email: boolean; home_server: string | null }>(
    ctx.db,
    `SELECT b.blocked_account, b.created_ms, b.knew_email, a.home_server FROM blocks b LEFT JOIN accounts a ON a.id = b.blocked_account
     WHERE b.owner_account = $1 ORDER BY b.created_ms DESC, b.blocked_account`,
    [me],
  )
  const out: BlockedItem[] = []
  for (const r of rows) {
    // Email only if I already knew it when blocking (so the block list cannot become a way to look up emails by id); otherwise only public profile
    const item: BlockedItem = {
      account_id: r.blocked_account,
      email: r.knew_email ? await accountEmail(ctx.db, ctx.config.dataKey, r.blocked_account) : null,
      created_ms: Number(r.created_ms),
      server: r.home_server ?? null,
    }
    const card = await publicCard(ctx, r.blocked_account)
    if (card) item.public_profile = card
    out.push(item)
  }
  return out
}

/** Did a block b (S2 sending messages and S6a web chat both check this first). */
export async function isBlocked(ctx: Ctx, owner: string, other: string): Promise<boolean> {
  return (await one(ctx.db, 'SELECT 1 FROM blocks WHERE owner_account = $1 AND blocked_account = $2', [owner, other])) !== undefined
}
