// The half of the contacts area where "a tap has an immediate result" (following the "a tap has an immediate result" principle):
// a tap first changes the local copy (applyLocal), then queues the send to the server (sendOp); offline it stays in the queue and sends once online; ones the server rejects are dropped and the server wins.
// When the server list is pulled it is merged with the local copy (mergeContacts): what only this device has (nickname, decrypted name and avatar, last line, unread count) is kept. Pure functions, testable in Node.
import type { BlockRow, ContactRow, PeopleApi, RequestRow } from './api.ts';
import type { PeopleOp, PeopleSaved } from './cache.ts';
import type { ContactView } from './model.ts';
import { threadOf } from './repo.ts';

/** The server's contact list + the local copy -> the new local copy. keep: ones just agreed on this device that the server has not received yet (must not be washed away by the old pulled list) */
export function mergeContacts(local: ContactView[], rows: ContactRow[], keep: Set<string> = new Set(), /** which fingerprints this new person's key should be one of (expectedFor in people/scanned.ts); null if not added by scanning */ expected: (r: ContactRow) => string[] | null = () => null, /** the address of the server I am connected to: recorded as theirs when their server is null (the same one as mine) */ here?: string): ContactView[] {
  const byId = new Map(local.map((c) => [c.account_id, c]));
  const out: ContactView[] = rows.map((r) => {
    const old = byId.get(r.account_id);
    const want = old ? null : expected(r);
    // An old server does not give server: keep what this device remembers; if it gives null, it is the same server as mine
    const server = r.server === undefined ? old?.server : (r.server ?? here ?? old?.server);
    // Unreachable (they deleted me, blocked me, ...): the server stops giving the email, so keep what this device remembers, and do not let a missing row show them a change
    return { ...old, account_id: r.account_id, email: r.email ?? old?.email ?? null, notify: r.notify, reach: r.reach, since_ms: r.since_ms, ...(r.by_code ? { byCode: r.by_code } : {}), ...(want ? { scannedFpr: want } : {}), ...(server ? { server } : {}) };
  });
  // People from the web are not in this list; they have a separate one (mergeThreads in people/clone.ts)
  for (const c of local) if (c.web || (keep.has(c.account_id) && !rows.some((r) => r.account_id === c.account_id))) out.push(c);
  return out;
}

/**
 *  After pulling the list, which contacts changed server (unified ID block 4, "contacts side" of the move spec):
 *  it counts only if previously recorded on one server and it is a different one now. The first time obtained (just upgraded, just added) does not count.
 */
export function movedPeers(before: ContactView[], after: ContactView[]): { account_id: string; server: string }[] {
  const was = new Map(before.map((c) => [c.account_id, c.server]));
  return after.filter((c) => c.server && was.get(c.account_id) && was.get(c.account_id) !== c.server).map((c) => ({ account_id: c.account_id, server: c.server as string }));
}

/** Merge the blocked list with the local copy: which server they are on is recorded as an address (the server giving null means the same one as mine, recorded as here); an old server that does not give it keeps what the device remembers */
export function mergeBlocks(local: BlockRow[], rows: BlockRow[], here?: string): BlockRow[] {
  const was = new Map(local.map((b) => [b.account_id, b.server]));
  return rows.map((r) => {
    const server = r.server === undefined ? was.get(r.account_id) : (r.server ?? here ?? was.get(r.account_id));
    const { server: _s, ...rest } = r;
    return server ? { ...rest, server } : rest;
  });
}

export type MoveItem = { person_id: string; server?: string; blocked?: true; notify?: ContactView['notify'] };
/**
 *  The contacts and blocks handed to the new server when moving (unified ID block 4; server POST /v1/people/move/contacts).
 *  All from this device's copy: each person's ID, which server they are on, my "mute" tier for them, whom I blocked. People from the web and ones still using an old local ID are not handed over (the new server cannot recognize them).
 *  Blocked ones are placed last; one who is both a contact and blocked hands over only the block.
 */
export function moveItems(d: Pick<PeopleSaved, 'contacts' | 'blocks'>, isPerson: (id: string) => boolean): MoveItem[] {
  const blocked = new Set(d.blocks.map((b) => b.account_id));
  const out: MoveItem[] = [];
  for (const c of d.contacts) {
    if (c.web || c.webOnly || !isPerson(c.account_id) || blocked.has(c.account_id)) continue;
    out.push({ person_id: c.account_id, ...(c.server ? { server: c.server } : {}), ...(c.notify && c.notify !== 'all' ? { notify: c.notify } : {}) });
  }
  for (const b of d.blocks) if (isPerson(b.account_id)) out.push({ person_id: b.account_id, ...(b.server ? { server: b.server } : {}), blocked: true });
  return out;
}

/** Which people's "agree" is still undelivered in the queue (those people are kept when the list is pulled) */
export const pendingAccepts = (d: PeopleSaved): Set<string> => {
  const ids = new Set((d.outbox ?? []).filter((o) => o.op === 'accept').map((o) => (o as { requestId: string }).requestId));
  return new Set([...d.contacts.filter((c) => c.viaRequest && ids.has(c.viaRequest)).map((c) => c.account_id)]);
};

/** What the device becomes right after the tap */
export function applyLocal(d: PeopleSaved, op: PeopleOp, now: number): PeopleSaved {
  const outbox = [...(d.outbox ?? []), op];
  switch (op.op) {
    case 'add':
      // A request that was sent and the other side has not agreed to is not shown in the list, so the device changes nothing and only queues
      return { ...d, outbox };
    case 'accept': {
      const r = d.requests.find((x) => x.request_id === op.requestId);
      const requests = d.requests.filter((x) => x.request_id !== op.requestId);
      if (!r || d.contacts.some((c) => c.account_id === r.from_account)) return { ...d, requests, outbox };
      const c: ContactView = { account_id: r.from_account, email: r.from_email, publicName: r.public_profile?.display_name ?? null, ...(r.card ? { name: r.card.name, avatar: r.card.avatar_jpeg_b64 ?? null } : {}), notify: 'all', reach: 'ok', since_ms: now, lastAt: now, viaRequest: r.request_id, ...(r.via === 'public_link' ? { webOnly: true } : {}) }; // one from a link is first treated as web-only, and corrected once the list is pulled
      return { ...d, requests, contacts: [c, ...d.contacts], outbox };
    }
    case 'decline':
      return { ...d, requests: d.requests.filter((x) => x.request_id !== op.requestId), outbox };
    case 'notify':
      return { ...d, contacts: d.contacts.map((c) => (c.account_id === op.accountId ? { ...c, notify: op.notify } : c)), outbox };
    case 'remove':
      return { ...d, contacts: d.contacts.filter((c) => c.account_id !== op.accountId), outbox };
    case 'block': {
      const c = d.contacts.find((x) => x.account_id === op.accountId) ?? d.contacts.find((x) => x.web?.visitor === op.accountId);
      const r = d.requests.find((x) => x.from_account === op.accountId);
      const row: BlockRow = { account_id: op.accountId, email: c?.email ?? r?.from_email ?? null, created_ms: now, ...(c?.name || c?.publicName || r?.card ? { public_profile: { display_name: (c?.name || c?.publicName || r?.card?.name) as string } } : {}) };
      return {
        ...d,
        contacts: d.contacts.filter((x) => x.account_id !== op.accountId && x.web?.visitor !== op.accountId),
        requests: d.requests.filter((x) => x.from_account !== op.accountId),
        blocks: [row, ...d.blocks.filter((b) => b.account_id !== op.accountId)],
        outbox,
      };
    }
    case 'web_remove':
      return { ...d, contacts: d.contacts.filter((c) => c.account_id !== op.peer), outbox };
    case 'unblock':
      return { ...d, blocks: d.blocks.filter((b) => b.account_id !== op.accountId), outbox };
  }
}

/** Add requests carry my name and small avatar: fetched at send time, so a renamed name uses the new one; if it cannot be fetched, nothing is carried */
export type MyFace = () => Promise<{ card_name: string; card_avatar_b64?: string } | null>;

export async function sendOp(api: PeopleApi, op: PeopleOp, face?: MyFace): Promise<void> {
  switch (op.op) {
    case 'add':
      await api.addContact({ ...op.by, ...((await face?.().catch(() => null)) ?? {}) });
      return;
    case 'accept':
      await api.accept(op.requestId);
      return;
    case 'decline':
      await api.decline(op.requestId);
      return;
    case 'notify':
      await api.setNotify(op.accountId, op.notify);
      return;
    case 'remove':
      await api.removeContact(op.accountId);
      return;
    case 'block':
      await api.block(op.accountId);
      return;
    case 'web_remove':
      await api.dropWebThread(threadOf(op.peer));
      return;
    case 'unblock':
      await api.unblock(op.accountId);
      return;
  }
}

/** What to do when sending one fails: offline, server busy, or needing to accept the agreement are kept for next time; others (the peer is gone, already a contact, request expired) are dropped */
export function keepAfterError(e: unknown): boolean {
  const status = (e as { status?: number })?.status ?? 0;
  const code = (e as { code?: string })?.code;
  return status === 0 || code === 'network' || status >= 500 || status === 428 || code === 'terms_required';
}

/** Ones that cannot be sent for a long time (a week) are no longer sent: the add request and the agreement have expired */
export const OP_MAX_AGE_MS = 7 * 24 * 3600_000;

/** Send the ones in the queue in turn; returns what remains and what was met this round */
export async function flushOps(api: PeopleApi, ops: PeopleOp[], now: number, face?: MyFace): Promise<{ left: PeopleOp[]; terms: boolean; tooMany: boolean; offline: boolean }> {
  const left: PeopleOp[] = [];
  let terms = false;
  let tooMany = false;
  let offline = false;
  for (const op of ops) {
    if (now - op.at > OP_MAX_AGE_MS) continue;
    if (offline) {
      left.push(op);
      continue;
    }
    try {
      await sendOp(api, op, face);
    } catch (e) {
      const status = (e as { status?: number })?.status ?? 0;
      if (status === 428) terms = true;
      if (status === 429 && op.op === 'add') tooMany = true;
      if (status === 0) offline = true;
      if (keepAfterError(e)) left.push(op);
    }
  }
  return { left, terms, tooMany, offline };
}

/** Request list: the server's copy, minus the ones this device already agreed to or declined that are not yet delivered */
export function mergeRequests(rows: RequestRow[], d: PeopleSaved): RequestRow[] {
  const done = new Set((d.outbox ?? []).filter((o) => o.op === 'accept' || o.op === 'decline').map((o) => (o as { requestId: string }).requestId));
  const blocked = new Set(d.blocks.map((b) => b.account_id));
  return rows.filter((r) => !done.has(r.request_id) && !blocked.has(r.from_account));
}
