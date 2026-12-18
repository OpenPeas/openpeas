// The phone's trust list: one entry per usable computer, holding its two public keys and where they came from.
// - qr: scanned its code in person; the keys come from the QR code (trusted)
// - checked: the require-approval switch was on, this phone computed the check digits (all three steps done), and "Allow" was tapped on the computer
// - server: keys supplied by the server (switch off so auto-approved, or ticked when a new computer connected)
// The list lives in the keychain (couchship.trust); it is cleared on removal, sign-out-everywhere and "wipe everything", not on a normal sign-out.
// For a computer already in the list, a different key from the server later -> the list wins and we do not connect. Pure functions, tested in Node.
import { pcAllowMessage, verify } from './identity.ts';

export type TrustSource = 'qr' | 'checked' | 'server';
export type TrustEntry = { signPub: string; agreePub: string; source: TrustSource };
/** Computer device id -> public keys and source */
export type Trust = Record<string, TrustEntry>;

/** One computer from GET /v1/access. */
export type AccessPc = {
  pc_device_id: string;
  label: string;
  online: boolean;
  last_seen_at: string | null;
  require_approval: boolean;
  state: 'active' | 'waiting' | 'waiting_pc_online' | 'denied';
  request_id: string | null;
  pc_sign_public_key: string;
  pc_agree_public_key: string;
  pc_signature: string | null;
  /** While waiting: the nonce the computer produced (null if none), and whether this phone has submitted its lock value. Old servers lack both. */
  pc_nonce?: string | null;
  committed?: boolean;
  /** Where the pending request came from: check digits apply only to phone_join with the switch on. Treated as phone_join when absent */
  origin?: 'phone_join' | 'pc_join' | 'reopen' | null;
};

export type Me = { id: string; signPub: string; agreePub: string };

/**
 * Whether an active computer can be connected:
 * - ok: can connect; entry is what should be recorded in the list (if already listed with the same keys, returned as is: it was verified before being listed)
 * - mismatch: the key recorded in the list differs from the server's; the list wins and we do not connect
 * - unverified: not in the list and no verifiable approval signature (server swapped the phone's or computer's key, forged signature)
 */
export type Adopt = { kind: 'ok'; entry: TrustEntry; isNew: boolean } | { kind: 'mismatch' } | { kind: 'unverified' };

export function sameKeys(e: TrustEntry, pc: AccessPc): boolean {
  return e.signPub === pc.pc_sign_public_key && e.agreePub === pc.pc_agree_public_key;
}

/**
 * sawCode: before it became active, this phone computed check digits for the approved request, using the computer public key the server now gives (see access.ts).
 * Then, if the approval signature verifies, the source is recorded as checked; otherwise server.
 */
export function adoptPc(pc: AccessPc, trust: Trust, me: Me, sawCode: boolean): Adopt {
  const known = trust[pc.pc_device_id];
  if (known) return sameKeys(known, pc) ? { kind: 'ok', entry: known, isNew: false } : { kind: 'mismatch' };
  // Not in the list: only the computer's own approval signature is accepted (a computer connected by scanning is always already in the list, source qr)
  if (!pc.pc_signature || !pc.request_id) return { kind: 'unverified' };
  const ok = verify(pc.pc_sign_public_key, pcAllowMessage(pc.request_id, pc.pc_device_id, me.id, me.signPub, me.agreePub), pc.pc_signature);
  if (!ok) return { kind: 'unverified' };
  return { kind: 'ok', entry: { signPub: pc.pc_sign_public_key, agreePub: pc.pc_agree_public_key, source: sawCode ? 'checked' : 'server' }, isNew: true };
}

/** Computer public key shown while waiting for approval: the list's if present (scanned), otherwise the server's. */
export function pcKeysForCode(pc: AccessPc, trust: Trust): { signPub: string; agreePub: string } {
  const known = trust[pc.pc_device_id];
  return known ? { signPub: known.signPub, agreePub: known.agreePub } : { signPub: pc.pc_sign_public_key, agreePub: pc.pc_agree_public_key };
}

/** The v2 list was "device id -> signing public key" (it also remembered the phone): dropped when the old format is read, v3 rebuilds it from /v1/access. */
export function parseTrust(raw: string | null | undefined): Trust {
  if (!raw) return {};
  try {
    const o = JSON.parse(raw);
    const out: Trust = {};
    for (const [k, v] of Object.entries(o ?? {})) {
      const e = v as any;
      if (e && typeof e === 'object' && typeof e.signPub === 'string' && typeof e.agreePub === 'string' && ['qr', 'checked', 'server'].includes(e.source)) out[k] = { signPub: e.signPub, agreePub: e.agreePub, source: e.source };
    }
    return out;
  } catch {
    return {};
  }
}
