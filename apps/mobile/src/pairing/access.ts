// How this phone stands on each computer after sign-in (APN2, APN4).
// Pure functions, shared by the UI and the tests.
import { safetyCode } from './identity.ts';
import { adoptPc, pcKeysForCode, type AccessPc, type Me, type Trust, type TrustEntry } from './trust.ts';

/**
  * - active: usable
  * - waiting: the computer switch is on, "tap Allow at {computer name}", shows the check digits
  * - waiting_pc_online: the switch is off and the computer is offline, "usable once the computer is online"
  * - denied: "{computer name} did not allow"
  * - mismatch: the public key from the server differs from the local trust list, or the approval signature fails verification, so it is not connected
 */
export type RowState = 'active' | 'waiting' | 'waiting_pc_online' | 'denied' | 'mismatch';
/** How far the check digits have got while waiting: pending is not out yet ("Checking digits with {computer name}..."); shown is out; failed means this check went wrong */
export type CheckState = 'pending' | 'shown' | 'failed';
export type AccessRow = {
  pcId: string;
  label: string;
  online: boolean;
  state: RowState;
  /** The check digits while waiting ("123 456"), null when not out yet */
  code: string | null;
  check: CheckState | null;
  /** When active: the computer public key (from the trust list); isNew is true if it must be added to the list */
  keys: (TrustEntry & { isNew: boolean }) | null;
};

/**
  * The local record of check digits: request id -> the phone nonce Np and how far it got. Stored in the keychain as couchship.checks,
  * not cleared on sign-out (S13 continues after signing in again), cleared on "clear everything", on being removed, and on changing account.
  * - committed: the lock value was submitted (200, or 409 already submitted)
  * - revealed: Np was revealed (200, or 409 already revealed)
  * - failed: the server says Np does not match the lock value (400), or the server says the lock value was submitted but this phone has no Np; this request produces no digits any more
  * - pcSignPub / pcAgreePub: the computer public keys used when computing the digits (after approval, a source recorded as checked must match them)
 */
export type CheckEntry = { pcId: string; np: string; committed: boolean; revealed: boolean; failed: boolean; pcSignPub?: string; pcAgreePub?: string };
export type Checks = Record<string, CheckEntry>;

export function parseChecks(raw: string | null | undefined): Checks {
  if (!raw) return {};
  try {
    const o = JSON.parse(raw);
    const out: Checks = {};
    for (const [k, v] of Object.entries(o ?? {})) {
      const e = v as any;
      if (e && typeof e.pcId === 'string' && typeof e.np === 'string')
        out[k] = { pcId: e.pcId, np: e.np, committed: !!e.committed, revealed: !!e.revealed, failed: !!e.failed, pcSignPub: e.pcSignPub, pcAgreePub: e.pcAgreePub };
    }
    return out;
  } catch {
    return {};
  }
}

/**
  * Whether this request goes through the check digits: phone_join with the computer switch on; reopen ("allow later") is checked whatever the switch
  * (the 6 digits guard against the server swapping the phone's key, which a person at the computer cannot guard against). pc_join (ticked on the screen where the new computer says "connected") is not checked.
  * When the server gives no origin it is treated as phone_join.
 */
export function needsCheck(pc: AccessPc): boolean {
  if (pc.state !== 'waiting' || !pc.request_id) return false;
  const origin = pc.origin ?? 'phone_join';
  // A switch that cannot be read (field missing, not a boolean) is treated as on: what this guards against is the server, so it must not skip the check just because it left out a field
  return origin === 'reopen' || (origin === 'phone_join' && pc.require_approval !== false);
}

/** After /v1/access is fetched, which step the check digits take (at most one step per waiting request). */
export type CheckStep = { kind: 'commit'; requestId: string; pcId: string } | { kind: 'reveal'; requestId: string; pcId: string };
export function checkSteps(pcs: AccessPc[], checks: Checks): CheckStep[] {
  const out: CheckStep[] = [];
  for (const pc of pcs) {
    if (!needsCheck(pc) || !pc.request_id) continue;
    const c = checks[pc.request_id];
    if (c?.failed) continue;
    if (!pc.committed) {
      // The server says it is not locked yet: generate Np if there is none (the store saves to the keychain first, then submits); if there is one, resubmit with the same Np (last time it was not submitted, and the same request does not change Np)
      if (!c?.revealed) out.push({ kind: 'commit', requestId: pc.request_id, pcId: pc.pc_device_id });
      continue;
    }
    if (pc.pc_nonce && c && !c.revealed) out.push({ kind: 'reveal', requestId: pc.request_id, pcId: pc.pc_device_id });
  }
  return out;
}

/**
  * checks: the local check record (the store has already updated it by the steps taken this round).
  * The check digits are computed only when Np is revealed and the server has given the computer nonce; a source recorded as checked after approval requires: digits were computed for the approved request,
  * and the computer public key used then is the one the server now gives.
 */
export function accessRows(pcs: AccessPc[], trust: Trust, me: Me, checks: Checks): AccessRow[] {
  return pcs.map((pc) => {
    const base = { pcId: pc.pc_device_id, label: pc.label, online: pc.online, code: null, check: null, keys: null };
    if (pc.state === 'active') {
      const c = pc.request_id ? checks[pc.request_id] : undefined;
      const saw = !!c && c.revealed && !c.failed && c.pcSignPub === pc.pc_sign_public_key && c.pcAgreePub === pc.pc_agree_public_key;
      const a = adoptPc(pc, trust, me, saw);
      return a.kind === 'ok' ? { ...base, state: 'active', keys: { ...a.entry, isNew: a.isNew } } : { ...base, state: 'mismatch' };
    }
    if (pc.state === 'waiting') {
      // For a computer already in the trust list whose public key does not match, there is no need to compute digits either: the list wins, and this computer is not connected
      const known = trust[pc.pc_device_id];
      if (known && (known.signPub !== pc.pc_sign_public_key || known.agreePub !== pc.pc_agree_public_key)) return { ...base, state: 'mismatch' };
      // A request that is not checked (pc_join and similar ticks): no digits are shown, and "checking digits" is not written either
      if (!needsCheck(pc)) return { ...base, state: 'waiting' };
      const c = pc.request_id ? checks[pc.request_id] : undefined;
      // The server says the lock value was submitted but this phone has no Np (should not happen): this request cannot produce digits
      if (c?.failed || (pc.committed && !c)) return { ...base, state: 'waiting', check: 'failed' };
      if (!c || !c.revealed || !pc.pc_nonce || !pc.request_id) return { ...base, state: 'waiting', check: 'pending' };
      const k = pcKeysForCode(pc, trust);
      return { ...base, state: 'waiting', check: 'shown', code: safetyCode(pc.request_id, me.signPub, me.agreePub, k.signPub, k.agreePub, c.np, pc.pc_nonce) };
    }
    // A status that cannot be obtained (field missing, not recognized) is treated as still waiting
    return { ...base, state: (['active', 'waiting', 'waiting_pc_online', 'denied'] as string[]).includes(pc.state as string) ? pc.state : 'waiting' };
  });
}

/** Keep the check records still needed: only requests still waiting (for approved ones the source is already recorded in the list; rejected and voided ones are not used again). */
export function pruneChecks(pcs: AccessPc[], checks: Checks): Checks {
  const live = new Set(pcs.filter((p) => p.state === 'waiting' && p.request_id).map((p) => p.request_id as string));
  const out: Checks = {};
  for (const [k, v] of Object.entries(checks)) if (live.has(k)) out[k] = v;
  return out;
}

/**
  * What the root navigation should show:
  * - guide: no computer in the account, the onboarding page (AP2)
  * - access: there are computers that cannot be used yet, "go to the computer and tap Allow" (APN2); when some are usable the page has "Use the ones that work"
  * - join: first entry into Pane, with all computers usable: go straight in, first show "Added" with a question about notifications
  * - main: has already entered Pane ("Use the ones that work" tapped, connected by scan, the same phone signing out and in again), with a usable computer
  * entered: this phone has entered Pane in this account (stored in the keychain; cleared on "clear everything", on being removed, on changing account; not cleared on a normal sign-out, S13).
 */
export type Entry = 'guide' | 'access' | 'join' | 'main';
export function entryOf(rows: AccessRow[], entered: boolean): Entry {
  const usable = rows.filter((r) => r.state === 'active').length;
  if (entered) return usable > 0 ? 'main' : rows.length === 0 ? 'guide' : 'access';
  if (rows.length === 0) return 'guide';
  return usable === rows.length ? 'join' : 'access';
}

/**
  * Whether to keep long polling: a computer is being checked and the digits are not out yet (waiting for the computer nonce),
  * or are out (a person compares the digits at the computer and waits for the computer to tap Allow). A failed check or an unchecked one needs no waiting.
 */
export function checkInProgress(rows: AccessRow[] | null): boolean {
  return (rows ?? []).some((r) => r.state === 'waiting' && (r.check === 'pending' || r.check === 'shown'));
}

/** The second line of a computer row in "Me > Devices" (when not active): waiting for you to tap Allow on the computer / usable once the computer is online / not allowed / keys do not match. */
export function accessNoteKey(s: RowState | undefined): string | null {
  switch (s) {
    case 'waiting':
      return 'access.waitingShort';
    case 'waiting_pc_online':
      return 'access.waitingOnline';
    case 'denied':
      return 'access.deniedShort';
    case 'mismatch':
      return 'access.mismatch';
    default:
      return null;
  }
}
