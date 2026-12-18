// Short ID (unified ID block 2).
// Logic only, no UI or native code: testable in Node (ids.test.ts). The UI is in screens/contacts/PickIdScreen.tsx and MyCardScreen.tsx.
import { sha256 } from '@noble/hashes/sha2';
import { utf8ToBytes } from '@noble/hashes/utils';
import type { Call } from './api.ts';

/** /v1/ids/* only exists from server api_version 12; older ones (including self-hosted servers that have not upgraded) keep using the clone address, and the pick-an-ID screen does not appear */
export const IDS_API_VERSION = 12;
/** Outward links always use this domain (the system only recognizes the domain compiled into the app; for a self-hosted server a tap opens the web page first). It appears in one place in the code, so it is easy to change later */
// ID links sit on openpeas.com together with the clone web page, name card and QR code; old couchship.com/u/ links are still recognized (qr.ts).
// [TODO] The app's associated domains currently only include couchship.com: tapping an openpeas.com link opens the web page first, and "Add in the app" on the page then goes into the app.
export const ID_HOST = 'openpeas.com';
export const idLink = (name: string) => `https://${ID_HOST}/u/${name}`;

export const NAME_MIN = 6;
export const NAME_MAX = 30;

export type NameResult = 'available' | 'taken' | 'too_short' | 'bad_chars' | 'reserved';
/** Dot and text: follows the table in the screen spec; 'checking' means paused for 0.3 seconds with no reply yet */
export type Dot = NameResult | 'checking';

export type PhoneProof =
  | { platform: 'ios'; key_id: string; attestation: string; device_token: string }
  | { platform: 'android'; integrity_token: string }
  | { platform: 'test'; phone: string };

export type IdMe = {
  name: string | null;
  url: string | null;
  disabled: boolean;
  old: string[];
  rename_after_ms: number | null;
  names_left: number;
  add_by_id: boolean;
  card_public: boolean;
  /** Whether this server has a registry: if not, the chosen name exists only on this one and the phone is not checked */
  directory: boolean;
};
export type IdLookup = {
  name: string;
  url: string | null;
  person_id: string;
  server: string;
  card?: { display_name: string; avatar_url?: string };
  clone?: boolean;
};

export function idsApi(call: Call) {
  const enc = encodeURIComponent;
  return {
    check: (name: string, words = '') =>
      call<{ result: NameResult; suggestions: string[] }>('GET', `/v1/ids/check?name=${enc(name)}${words ? `&words=${enc(words)}` : ''}`),
    ticket: () => call<{ ticket: string; expires_at: string; phone_check: boolean }>('POST', '/v1/ids/ticket', {}),
    claim: (b: { ticket: string; name: string; phone?: PhoneProof }) => call<{ name: string; url: string | null; person_id: string }>('POST', '/v1/ids/claim', b),
    rename: (name: string) => call<IdMe>('POST', '/v1/ids/rename', { name }),
    me: () => call<IdMe>('GET', '/v1/ids/me'),
    settings: (s: { add_by_id?: boolean; card_public?: boolean }) => call<IdMe>('PUT', '/v1/ids/settings', s),
    lookup: (name: string) => call<IdLookup>('GET', `/v1/ids/${enc(name)}`),
  };
}
export type IdsApi = ReturnType<typeof idsApi>;

/** Input box: uppercase automatically becomes lowercase, other characters are kept (so it can show "letters, digits and . _ - only") */
export const typed = (raw: string) => raw.toLowerCase().replace(/\s/g, '');

/** Check locally first (same rules as the server's clone/names.ts), and ask the server only if it passes */
export function localCheck(name: string): 'too_short' | 'bad_chars' | null {
  if (!/^[a-z0-9._-]*$/.test(name)) return 'bad_chars';
  if (name.length < NAME_MIN) return 'too_short';
  if (name.length > NAME_MAX || !/^[a-z0-9][a-z0-9._-]*[a-z0-9]$/.test(name)) return 'bad_chars';
  return null;
}

/** Digits not used for padding (same as the server): 88, 14 and 18 have bad meanings, and 4 is unlucky in Chinese, Japanese and Korean */
const BAD_TAIL = /(^|[^0-9])(88|14|4|18|1488)$/;
const pad = (base: string, rnd: () => number) => {
  // Pad at least three digits, up to 6 characters; if a bad digit comes up, add one
  const digits = Math.max(3, NAME_MIN - base.length);
  let n = Math.floor(rnd() * 9 * 10 ** (digits - 1)) + 10 ** (digits - 1);
  while (BAD_TAIL.test(String(n))) n += 1;
  return `${base.slice(0, NAME_MAX - digits)}${n}`;
};

/**
 * The first one to pre-fill: the pinyin or English of the name; if fewer than 6 characters, pad digits at the end;
 * if it cannot be converted use the part of the email before @; an Apple hidden email is not used. latin is converted by the system (e.g. "Li Qin" -> "li qin").
 */
export function firstGuess(latin: string, email: string | null, rnd: () => number = Math.random): string {
  const words = latin
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  let base = words.join('');
  if (!base && email && !/privaterelay\.appleid\.com$/i.test(email)) base = email.slice(0, email.indexOf('@')).toLowerCase().replace(/[^a-z0-9._-]/g, '');
  base = base.replace(/^[._-]+|[._-]+$/g, '').slice(0, NAME_MAX);
  if (!base) base = 'me';
  return base.length >= NAME_MIN && !localCheck(base) ? base : pad(base, rnd);
}

/** The 32 bytes handed to Apple and Google (exactly the same as claimHash in the server's ids/phone.ts) */
export function claimHash(ticket: string, name: string, person: string): Uint8Array {
  return sha256(utf8ToBytes(`couchship:id-claim|${ticket}|${name}|${person}`));
}

export type ClaimOutcome =
  | { kind: 'ok'; name: string }
  /** Just taken by someone else: stay on this screen, which becomes "taken" */
  | { kind: 'taken' }
  /** Already have one (just claimed on another device): treat as claimed */
  | { kind: 'mine' }
  /** This phone cannot claim for now: let them in, and they can claim later under "Me > Account" */
  | { kind: 'phone' }
  /** Too many claimed today */
  | { kind: 'busy' }
  | { kind: 'net' }
  | { kind: 'other' };

/**
 * Tap "Use this one": get a ticket -> compute the hash -> real phone check -> claim.
 * proof is supplied by native code (phoneProof in native.ts); null means this phone cannot pass (simulator, no Google services, an Apple or Google error).
 */
export async function claimId(
  api: IdsApi,
  o: { name: string; person: string; proof: (hash: Uint8Array) => Promise<PhoneProof | null> },
): Promise<ClaimOutcome> {
  try {
    const t = await api.ticket();
    let phone: PhoneProof | undefined;
    if (t.phone_check) {
      const p = await o.proof(claimHash(t.ticket, o.name, o.person));
      if (!p) return { kind: 'phone' };
      phone = p;
    }
    const r = await api.claim({ ticket: t.ticket, name: o.name, ...(phone ? { phone } : {}) });
    return { kind: 'ok', name: r.name };
  } catch (e) {
    return outcomeOf(e);
  }
}

export function outcomeOf(e: unknown): ClaimOutcome {
  // ApiError in services/api.ts: status, code; data is the whole error reply (result and error side by side)
  const err = e as { status?: number; code?: string; data?: { result?: string } } | undefined;
  const status = err?.status;
  const code = err?.code;
  const result = err?.data?.result;
  if (status === 0 || code === 'network') return { kind: 'net' };
  if (result === 'mine') return { kind: 'mine' };
  if (result === 'taken') return { kind: 'taken' };
  if (code === 'phone_check' || code === 'phone_full') return { kind: 'phone' };
  if (code === 'too_many_today') return { kind: 'busy' };
  // The name itself is not allowed (can only be a reserved word the phone did not block): handle it as taken and pick another
  if (code === 'name_not_allowed') return { kind: 'taken' };
  return { kind: 'other' };
}

/** Text on the right of the "Me > Account" row: can change, can change again after {date}, can no longer change */
export function renameState(me: IdMe, now: number): { kind: 'can' } | { kind: 'after'; at: number } | { kind: 'full' } {
  if (me.rename_after_ms && me.rename_after_ms > now) return { kind: 'after', at: me.rename_after_ms };
  if (me.names_left <= 0 && me.old.length > 0) return { kind: 'full' };
  return { kind: 'can' };
}
// How links and QR codes are recognized: parseScanned in people/qr.ts (/u/{name}, /add#..., old couchship://c/...)

/**
 * An ID on another server (https://chat.acme.com/u/{name}, unified ID block 3): ask that server's public GET /v1/ids/{name} directly, not through our own server.
 * Returns null if not found; throws { status: 0 } if unreachable. The name and avatar come from that server (none if public access is off).
 */
export async function lookupAt(server: string, name: string, f: typeof fetch = fetch): Promise<IdLookup | null> {
  let r: Response;
  try {
    r = await f(`${server}/v1/ids/${encodeURIComponent(name)}`, { headers: { accept: 'application/json' } });
  } catch {
    throw Object.assign(new Error('network'), { status: 0 });
  }
  if (r.status === 404) return null;
  if (!r.ok) throw Object.assign(new Error('other'), { status: r.status });
  const b = (await r.json()) as IdLookup;
  return b && typeof b.person_id === 'string' ? b : null;
}
