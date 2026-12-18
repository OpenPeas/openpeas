// Parsing the pairing code on the computer screen.
// Format: `cs1:` + base64url(UTF-8 JSON), with fields v, s, o, d, n, sk, ak, e. Computers from before the rename produce `pp1:`, which is still accepted (kept for one version).
// Pure logic, sends no requests. Parse failure or expiry -> rejected, with no network request sent.
export type PairPayload = {
  v: 1;
  s: string; // Server base address, https://
  o: string; // Code id (pairing id)
  d: string; // Computer device ID
  n: string; // Computer name (for display only)
  sk: string; // Computer signing public key, base64
  ak: string; // Computer agreement public key, base64
  e: number; // Expiry time, Unix seconds
};

export type ParseResult =
  | { ok: true; payload: PairPayload }
  | { ok: false; reason: 'prefix' | 'encoding' | 'json' | 'fields' | 'version' | 'server_url' | 'expired' };

import { Buffer } from 'buffer';

/** New codes use cs1:; pp1: from older computer builds is also accepted (rename compatibility for one version) */
const PREFIX = 'cs1:';
const PREFIXES = ['cs1:', 'pp1:'];

/**
  * The code on the computer can also be a link: `https://openpeas.com/pair#cs1:…` (earlier computers produce `https://couchship.com/pair#…`).
  * Scanning it with the system camera: if the app is installed it opens the app directly via a universal link / app link, otherwise it opens the website.
  * The code goes after #, so neither the browser nor the CDN sends it to the server.
  * The website moved to openpeas.com on 2026-12-16: both the old and new sites (with or without www.) are accepted, since computers already installed still produce the old link.
 */
export const PAIR_LINK_BASE = 'https://openpeas.com/pair';
const PAIR_LINK = /^https:\/\/(?:www\.)?(?:openpeas|couchship)\.com\/(?:[a-z]{2}(?:-[A-Za-z]+)?\/)?pair\/?#(.+)$/;

/** The code in a link (cs1:… or pp1:…); null if it is not a pairing link. */
export function pairCodeFromLink(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = PAIR_LINK.exec(url.trim());
  if (!m) return null;
  let code = m[1];
  try {
    code = decodeURIComponent(code);
  } catch {
    // If it is not valid percent encoding, use it as is
  }
  return PREFIXES.some((p) => code.startsWith(p)) ? code : null;
}

/** For tests and the computer-side harness: wrap a code into a link. */
export function pairLinkOf(code: string): string {
  return `${PAIR_LINK_BASE}#${code}`;
}

function decodesToJson(b64: string): boolean {
  const j = base64urlDecode(b64);
  if (j === null) return false;
  try {
    JSON.parse(j);
    return true;
  } catch {
    return false;
  }
}
const FIELDS: (keyof PairPayload)[] = ['v', 's', 'o', 'd', 'n', 'sk', 'ak', 'e'];

function base64urlDecode(s: string): string | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  try {
    return Buffer.from(b64 + pad, 'base64').toString('utf8');
  } catch {
    return null;
  }
}

/** Parse a code. allowHttp is only for dev builds (the local server is http://127.0.0.1); release builds must use https. nowSec is the current Unix seconds, used to judge expiry; expectedServer is the server base address the phone signed in to, and a different one is rejected (APE3). */
export function parsePairPayload(text: string, nowSec: number, expectedServer?: string, opts: { allowHttp?: boolean } = {}): ParseResult {
  // A pasted code may be altered by the input method: iOS smart punctuation turns "--" into a long dash — or a short dash –, and line breaks and spaces may be mixed in.
  // base64url never contains these characters. First decode treating "both kinds of dash as --", and if that fails decode treating "the short dash as -" (encountered in a simulator test on 2026-11-06). A code scanned by the camera does not have this problem.
  // A Chinese input method turns the colon into a full-width "：" (simulator test, 2026-11-07)
  const linked = pairCodeFromLink(text.replace(/\s+/g, ''));
  // Both prefixes are turned into cs1: before decoding (pp1: was produced by computers before the rename, with the same content)
  const raw = (linked ?? text.replace(/\s+/g, '').replace(/^(cs1|pp1)\uFF1A/, '$1:')).replace(/^pp1:/, PREFIX);
  const t = [raw.replace(/[\u2014\u2013]/g, '--'), raw.replace(/\u2014/g, '--').replace(/\u2013/g, '-')].find(
    (c) => c.startsWith(PREFIX) && decodesToJson(c.slice(PREFIX.length)),
  ) ?? raw;
  if (!t.startsWith(PREFIX)) return { ok: false, reason: 'prefix' };
  const json = base64urlDecode(t.slice(PREFIX.length));
  if (json === null) return { ok: false, reason: 'encoding' };
  let obj: any;
  try {
    obj = JSON.parse(json);
  } catch {
    return { ok: false, reason: 'json' };
  }
  if (!obj || typeof obj !== 'object') return { ok: false, reason: 'json' };
  if (FIELDS.some((k) => !(k in obj))) return { ok: false, reason: 'fields' };
  if (obj.v !== 1) return { ok: false, reason: 'version' };
  if (typeof obj.s !== 'string' || !(obj.s.startsWith('https://') || (opts.allowHttp && obj.s.startsWith('http://')))) return { ok: false, reason: 'server_url' };
  if (expectedServer !== undefined && obj.s.replace(/\/+$/, '') !== expectedServer.replace(/\/+$/, '')) {
    return { ok: false, reason: 'server_url' };
  }
  if (typeof obj.e !== 'number' || obj.e <= nowSec) return { ok: false, reason: 'expired' };
  return { ok: true, payload: obj as PairPayload };
}

/** For tests and the computer-side harness: produce a code in the same format. */
export function encodePairPayload(p: PairPayload): string {
  const ordered = { v: p.v, s: p.s, o: p.o, d: p.d, n: p.n, sk: p.sk, ak: p.ak, e: p.e };
  const b64 = Buffer.from(JSON.stringify(ordered), 'utf8').toString('base64');
  return PREFIX + b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
