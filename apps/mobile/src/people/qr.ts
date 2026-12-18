// What goes in a code for adding a contact, and which kind a scanned code is. Pure functions.
//
// "My code": one person has just one code, and the parameters inside are:
//   With their own web page (a clone address was set up): https://openpeas.com/u/{name}#s={server address}&c={code}&p={person ID}&f={account key fingerprint}}
//     Without the app, scan with a camera or WeChat to open their web page; in the app, scanning adds them directly. It is the same address as the code on a clone name card.
//   Without a web page yet: https://openpeas.com/add#s={server address}&c={code}&p={person ID}&f={account key fingerprint} (with a short ID, &n={name} is added too)
//   # What follows # is never sent to any server. s: which server issued the code, omitted for the official server; p: who this person is (unchanged when changing server or key).
//   The old forms are still recognized: couchship://c/{code}#{fingerprint}, .../u/{name}#c={code}&f={fingerprint} (the 2026-12-13 version when codes were merged, without p).
//   code = 22-character base32 issued by the server (GET /v1/contacts/code, replaceable); fingerprint = the first 16 bytes of the SHA-256 of the account signing public key, as 32 hex digits.
//   After scanning, the other side hands the code to the server (POST /v1/contacts/requests {by:"code"}); the fingerprint stays on this device and is checked when they agree and contact.hello arrives (against the server swapping it).
// On a clone name card: https://openpeas.com/u/{name}; without c, add by name (by:"public_name").
// On 2026-12-15 the address moved from couchship.com to openpeas.com: everything generated uses openpeas.com (both /u/ and /add);
// old addresses already printed and kept can still be scanned, so when scanning all four are recognized: openpeas.com and couchship.com (each with or without www.).
import { isServerOrigin, PERSON_ID } from './identity.ts';
import { pairCodeFromLink } from '../pairing/payload.ts';

export type Scanned =
  | { kind: 'code'; code: string; fpr: string | null; /** which server this code is from and whose it is (absent in the old form) */ server?: string; person?: string }
  /** server: the address on another server (https://chat.acme.com/u/{name}); none for the official one */
  | { kind: 'public_name'; name: string; server?: string }
  /** A code for pairing on a computer (like pairing/payload.ts): not an add code */
  | { kind: 'pair' }
  | { kind: 'other' };

const CODE = /^[a-z2-7]{22}$/;
const FPR = /^[a-f0-9]{32}$/;
/** Public name: lowercase letters, digits, dot, underscore, hyphen, 6 to 30 characters */
const PUBLIC_NAME = /^[a-z0-9._-]{6,30}$/;
/** Where the clone web page (chat page), the ID link and the in-person code live: newly generated addresses all use it */
export const PAGE_SITE = 'openpeas.com';
/** Our own websites: openpeas.com and the former couchship.com, each with or without www. www. */
const OUR_SITE = /^https:\/\/(?:www\.)?(?:openpeas|couchship)\.com$/i;
/** Recognized clone web page (ID link) address */
const PAGE_URL = /^https:\/\/(?:www\.)?(?:openpeas|couchship)\.com\/u\/([^/?#\s]+)\/?(?:\?[^#]*)?(?:#(.*))?$/i;
/** The in-person code (for people without a web page yet) */
const ADD_URL = /^https:\/\/(?:www\.)?(?:openpeas|couchship)\.com\/add\/?(?:\?[^#]*)?#(.+)$/i;

export const ADD_LINK = `https://${PAGE_SITE}/add`;
/** The official server is the most common, so it is omitted from the code, and the QR code is drawn sparser and is easier to scan */
export const HOME_SERVER = 'https://api.couchship.com';

/**
 * page: the name after openpeas.com/u/ on my web page; if present it is used as the code's address (the same code as the clone name card); null if there is no web page yet.
 * name: if there is a short ID, &n={name} is added, so the person scanning can see who it is first; not added if the address already has the name.
 */
export function contactCodeUrl(x: { code: string; fpr: string | null; person: string; server: string; name?: string | null; page?: string | null }): string {
  const q = [x.server === HOME_SERVER ? null : `s=${encodeURIComponent(x.server)}`, `c=${x.code.toLowerCase()}`, `p=${x.person}`, x.fpr ? `f=${x.fpr}` : null, x.name && !x.page ? `n=${x.name}` : null];
  return `${x.page ? `https://${PAGE_SITE}/u/${x.page}` : ADD_LINK}#${q.filter(Boolean).join('&')}`;
}

/**
 *  The "copy link" one, and the one written on the card for people to read.
 *  With an ID (or a web page, where the name is the ID): openpeas.com/u/{name}, which anyone can open, without the part after # (short to send and readable;
 *  and the in-person code is not passed along, so turning off "anyone who knows my ID can add me" still works);
 *  with neither: the in-person one (code = produced by contactCodeUrl), which only a phone with the app can open, and it is not written on the card.
 */
export function myLink(code: string | null, name: string | null = null): { url: string; show: string; web: boolean } | null {
  if (name) return { url: `https://${PAGE_SITE}/u/${name}`, show: `${PAGE_SITE}/u/${name}`, web: true };
  if (!code) return null;
  return { url: code, show: code, web: false };
}

function parseAdd(hash: string): Scanned | null {
  const q = new Map(hash.split('&').map((kv): [string, string] => [kv.slice(0, 1), kv.slice(2)]));
  const code = (q.get('c') ?? '').toLowerCase();
  const person = q.get('p') ?? '';
  const fpr = q.get('f')?.toLowerCase() ?? null;
  let server = HOME_SERVER;
  try {
    if (q.has('s')) server = decodeURIComponent(q.get('s')!);
  } catch {
    return null;
  }
  if (!CODE.test(code) || !PERSON_ID.test(person) || (fpr && !FPR.test(fpr)) || !isServerOrigin(server)) return null;
  return { kind: 'code', code, fpr, server, person };
}

export function parseScanned(raw: string): Scanned {
  const s = (raw ?? '').trim();
  const c = /^couchship:\/\/c\/([A-Za-z2-7]{22})(?:#([A-Fa-f0-9]{32}))?$/.exec(s);
  if (c) {
    const code = c[1].toLowerCase();
    const fpr = c[2] ? c[2].toLowerCase() : null;
    if (CODE.test(code) && (!fpr || FPR.test(fpr))) return { kind: 'code', code, fpr };
  }
  const a = ADD_URL.exec(s);
  if (a) return parseAdd(a[1]) ?? { kind: 'other' };
  const u = PAGE_URL.exec(s);
  if (u) {
    // Carries the in-person code: add by code, so the key can be checked; if the code is written wrong, add by name. Recognize the new form with p first, then the 12-13 version with only c and f
    const full = u[2] && /(^|&)p=/.test(u[2]) ? parseAdd(u[2]) : null;
    if (full) return full;
    const h = /^c=([a-z2-7]{22})(?:&f=([a-f0-9]{32}))?$/.exec(u[2] ?? '');
    if (h) return { kind: 'code', code: h[1], fpr: h[2] ?? null };
    let name = '';
    try {
      name = decodeURIComponent(u[1]).toLowerCase();
    } catch {
      name = '';
    }
    if (PUBLIC_NAME.test(name) && !/^[._-]|[._-]$/.test(name)) return { kind: 'public_name', name };
  }
  // An ID link on another server (https://chat.acme.com/u/{name}, unified ID block 3)
  const far = /^(https:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?)\/u\/([^/?#\s]+)\/?(?:[?#].*)?$/i.exec(s);
  if (far && !OUR_SITE.test(far[1])) {
    let name = '';
    try {
      name = decodeURIComponent(far[3]).toLowerCase();
    } catch {
      name = '';
    }
    if (PUBLIC_NAME.test(name) && !/^[._-]|[._-]$/.test(name)) return { kind: 'public_name', name, server: far[1].toLowerCase() };
  }
  // A computer pairing code (pairing/payload.ts: starting with cs1: / pp1:, or /pair#... on openpeas.com / couchship.com): give "this is not an add code"
  if (pairCodeFromLink(s) || /^(cs1|pp1):/.test(s)) return { kind: 'pair' };
  return { kind: 'other' };
}

/** Whether what was scanned is my own (my code, or the address of my own web page) */
export function isMine(r: Scanned, me: { code: string | null; clone?: { page?: string } }): boolean {
  return (r.kind === 'code' && !!me.code && r.code === me.code.toLowerCase()) || (r.kind === 'public_name' && !!me.clone?.page && r.name === me.clone.page);
}
