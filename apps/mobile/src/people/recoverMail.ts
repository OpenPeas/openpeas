// All devices lost and the original server gone: take the ID back at the official registry using the email used when claiming it (the server API is documented separately).
// The new phone first signs in at the official server as usual, then goes through this:
//   1. enter the ID and the email used when claiming it -> receive a verification code (the server also says "sent" for a mismatch, so it cannot reveal whether the email is right);
//   2. submit the code -> wait 24 hours (meanwhile that mailbox receives a "tap here to cancel" message, and if he still holds the key it is also invalidated);
//   3. when due -> sign "I am on the official server" with this phone current account key and submit it; afterwards ensurePeopleKeys as usual, and the device list is re-signed under the recovered person id.
// Only the ID is recovered: contacts live on the original server and the lost devices, so wait for them to reach out or add them again. Pure logic; the API and keychain are supplied by the caller; testable under Node.
import { ed25519 } from '@noble/curves/ed25519';
import { utf8ToBytes } from '@noble/hashes/utils';
import { b64decode, b64encode } from '../sync/wire.ts';
import { signHome } from './identity.ts';
import type { HomeRecord, StoredIdentity } from './identity.ts';
import type { Call } from './api.ts';

export type RecoverState =
  | { state: 'none' }
  | { state: 'waiting'; name: string | null; due_at: string }
  | { state: 'ready'; name: string | null; due_at: string; next: { person_id: string; identity_seq: number; version: number; server: string } }
  | { state: 'done' | 'cancelled'; name: string | null; why?: string };

export function recoverMailApi(call: Call) {
  return {
    start: (name: string, email: string) => call<{ challenge_id: string; expires_at: string }>('POST', '/v1/ids/recover/start', { name, email }),
    verify: (challenge_id: string, code: string) => call<{ due_at: string; name: string | null }>('POST', '/v1/ids/recover/verify', { challenge_id, code }),
    status: () => call<RecoverState>('GET', '/v1/ids/recover'),
    finish: (home: HomeRecord) => call<{ identity: StoredIdentity }>('POST', '/v1/ids/recover/finish', { home }),
    cancel: () => call<Record<string, never>>('POST', '/v1/ids/recover/cancel', {}),
  };
}
export type RecoverMailApi = ReturnType<typeof recoverMailApi>;

/** Possible outcomes when sending and submitting the code. The page shows text according to it */
export type MailStepResult =
  | 'ok'
  | 'bad_code'
  | 'expired'
  | 'server_alive'
  | 'not_blank'
  | 'already'
  | 'too_fast'
  | 'net'
  | 'other';

const statusOf = (e: unknown): number | undefined => (e as { status?: number })?.status;
/** ApiError of services/api.ts: code is the error code, data is the whole response (the 409 result is in it) */
const codeOf = (e: unknown): string | undefined => (e as { code?: string })?.code;
const resultOf = (e: unknown): string | undefined => (e as { data?: { result?: string } })?.data?.result;

function why(e: unknown): MailStepResult {
  const s = statusOf(e);
  if (s === 0) return 'net';
  if (s === 429) return 'too_fast';
  if (s === 410) return 'expired';
  if (s === 400 && codeOf(e) === 'invalid_code') return 'bad_code';
  const r = resultOf(e);
  if (s === 409 && (r === 'server_alive' || r === 'not_blank' || r === 'already')) return r;
  return 'other';
}

/** Step 1: enter the ID and email. Returns a challenge id (used later when submitting the code) */
export async function startMailRecovery(api: Pick<RecoverMailApi, 'start'>, name: string, email: string): Promise<{ r: 'ok'; challenge: string } | { r: MailStepResult }> {
  const n = name.trim().replace(/^@/, '');
  const m = email.trim();
  if (!n || !m.includes('@')) return { r: 'other' };
  try {
    return { r: 'ok', challenge: (await api.start(n, m)).challenge_id };
  } catch (e) {
    return { r: why(e) };
  }
}

/** Step 2: submit the verification code and start the 24-hour wait */
export async function verifyMailRecovery(api: Pick<RecoverMailApi, 'verify'>, challenge: string, code: string): Promise<{ r: 'ok'; due: Date } | { r: MailStepResult }> {
  const c = code.replace(/\D/g, '');
  if (c.length !== 6) return { r: 'bad_code' };
  try {
    return { r: 'ok', due: new Date((await api.verify(challenge, c)).due_at) };
  } catch (e) {
    return { r: why(e) };
  }
}

export type FinishResult = 'ok' | 'not_yet' | 'gone' | 'auth_cancelled' | 'net' | 'other';

/** Step 3: when due, sign "I am on the official server" and submit it. Returns not_yet if not due; gone if invalidated or no recovery is in progress */
export async function finishMailRecovery(d: {
  api: Pick<RecoverMailApi, 'status' | 'finish'>;
  vault: { unlockAccountSign: () => Promise<string | null> };
  me: { accountId: string };
  /** The server address this phone is connected to (used when the server gives no next.server) */
  server: string;
  now?: () => Date;
}): Promise<FinishResult> {
  try {
    const st = await d.api.status();
    if (st.state === 'waiting') return 'not_yet';
    if (st.state !== 'ready') return 'gone';
    const priv = await d.vault.unlockAccountSign();
    if (!priv) return 'auth_cancelled';
    const n = st.next;
    const home = signHome(
      { person_id: n.person_id, version: n.version, server: n.server || d.server, account_id: d.me.accountId, identity_seq: n.identity_seq, issued_at: (d.now ?? (() => new Date()))().toISOString() },
      priv,
    );
    try {
      await d.api.finish(home);
    } catch (e) {
      // At the due time the original server was back and he acted himself: invalidated
      if (statusOf(e) === 409 || statusOf(e) === 404) return 'gone';
      throw e;
    }
    return 'ok';
  } catch (e) {
    return statusOf(e) === 0 ? 'net' : 'other';
  }
}

/** How often "I am still here" is submitted (phones of people not on the official server who claimed a short ID) */
export const STILL_HERE_EVERY_MS = 6 * 3600_000;

/**
 * My own device says "I am still here" (server POST /v1/ids/recover/object): if someone uses my email at the official registry to take back my ID, during the 24-hour wait
 * my phone submitting this once invalidates it. Signed with this device key (no face unlock needed), carrying the device list signed by the account key (the server uses it to recognize this device as mine).
 * The signed text is the same as objectSigText in the server ids/recover.ts.
 */
export function stillHereBody(person: string, list: unknown, device: { signPub: string; signPriv: string }, at: Date): Record<string, unknown> {
  const t = at.toISOString();
  const sig = b64encode(ed25519.sign(utf8ToBytes(`couchship:id-recover-object|${person}|${t}`), b64decode(device.signPriv)));
  return { person_id: person, at: t, list, device_sign_pub: device.signPub, sig };
}
