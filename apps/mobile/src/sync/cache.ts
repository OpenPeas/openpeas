// The encrypted local cache:
// - Per PC, a copy of the ledger and the last-online time: on a cold start with the PC offline we can still show "Last online {HH:MM} · below is the data from then".
// - Messages not yet confirmed (answers, replies, new tasks): after the app is killed by the system, keep sending on reopen; expired ones are dropped.
// Only ciphertext on disk: AES-256-GCM, the key is a random 32 bytes kept only in the system keychain (this phone only). On removal, sign-out, or account deletion the key and cache are cleared together.
// Stored in two parts: the small part is undelivered answers, saved immediately on change; the big part is the whole ledger, saved after a delay, encrypted in small segments with a rest between segments.
// Encrypting a ledger of several hundred tasks in one go takes a second or two; it used to be saved on every received message, and taps did nothing meanwhile.
// A third part: the little that the first home screen needs is stored separately as a small copy, read first when the app opens (see "the first-screen copy" in the second half of the file).
// Pure logic; storage is passed in by the caller (AsyncStorage + keychain in the app, memory in tests), so it can be tested in Node.
import { gcm } from '@noble/ciphers/aes';
import { randomBytes, utf8ToBytes } from '@noble/hashes/utils';
import { b64decode, b64encode, type Envelope } from './wire.ts';
import { utf8Decode } from '../relay/mqttCodec.ts';
import type { DailyBatch, Ledger, TaskDetail } from './ledger.ts';
import type { UsageSaved } from './usage.ts';

export const CACHE_V = 1;

export type PendingSaved = { env: Envelope; kind: string; ref?: string; choice?: string; first: number };
/** usage: the last data the usage page got (shown first on open and when the PC is offline); old caches lack it
 * daily: the two sets of daily suggestions, the one showing and the one not yet due (sync/daily.ts); old caches lack it */
/** talks: conversations of recently viewed tasks (sync/conversation.ts talksToSave): shown first when the app is reopened; old caches lack it */
export type PcCache = { v: number; ledger: Ledger | null; lastSeen: number; pending: PendingSaved[]; usage?: Record<string, UsageSaved>; daily?: DailyBatch[]; talks?: Record<string, TaskDetail> };

export type Storage = {
  get: (key: string) => Promise<string | null>;
  set: (key: string, value: string) => Promise<void>;
  remove: (keys: string[]) => Promise<void>;
  keys: () => Promise<string[]>;
};

const PREFIX = 'pp.cache.';
const keyOf = (pcId: string) => `${PREFIX}${pcId}`;
const smallKeyOf = (pcId: string) => `${PREFIX}${pcId}.p`;

/** The big part is cut into segments of this many characters (one segment takes about twenty milliseconds on the phone). */
const CHUNK = 8192;
const V2 = 'c2';
/** pause: called after each segment, yielding to handle taps; if not given, everything is computed in one go (when the app is in the background). stop: no need to save midway (the cache was cleared, or another save came). */
export type Pace = { pause?: () => Promise<void>; stop?: () => boolean };

export function seal(key: Uint8Array, data: PcCache): string {
  const nonce = randomBytes(12);
  const ct = gcm(key, nonce, utf8ToBytes(`pp-cache-v${CACHE_V}`)).encrypt(utf8ToBytes(JSON.stringify(data)));
  const out = new Uint8Array(12 + ct.length);
  out.set(nonce, 0);
  out.set(ct, 12);
  return b64encode(out);
}

/** Returns null when it cannot be opened (key changed, tampered, wrong format), treated as no cache. */
export function open(key: Uint8Array, text: string): PcCache | null {
  try {
    const raw = b64decode(text);
    const pt = gcm(key, raw.subarray(0, 12), utf8ToBytes(`pp-cache-v${CACHE_V}`)).decrypt(raw.subarray(12));
    const c = JSON.parse(utf8Decode(pt)) as PcCache;
    return c && c.v === CACHE_V ? c : null;
  } catch {
    return null;
  }
}

/** Expired messages are no longer sent and are dropped when read. */
export function dropExpired(c: PcCache, now: number): PcCache {
  return { ...c, pending: c.pending.filter((p) => p.env.expires_at > now) };
}

const chunkAad = (set: string, i: number, n: number) => utf8ToBytes(`pp-cache-v2|${set}|${i}|${n}`);

/** Encrypted in small segments: c2.{id of this part}.{segment count}.{segment 1}.{segment 2}...; a missing segment, a changed order, or segments mixed in from another part make it unopenable. Returns null if stopped midway. */
export async function sealChunks(key: Uint8Array, data: PcCache, o: Pace = {}): Promise<string | null> {
  return sealText(key, JSON.stringify(data), '', o);
}

/** label: what this part is (empty for the whole; the first-screen part carries which PC it belongs to); passing off another part as this one cannot be opened. */
async function sealText(key: Uint8Array, text: string, label: string, o: Pace): Promise<string | null> {
  const parts: string[] = [];
  for (let at = 0; at < text.length; ) {
    let end = Math.min(text.length, at + CHUNK);
    const c = text.charCodeAt(end - 1);
    if (end < text.length && c >= 0xd800 && c < 0xdc00) end += 1; // do not cut an emoji in half
    parts.push(text.slice(at, end));
    at = end;
  }
  const id = b64encode(randomBytes(9));
  const set = label + id;
  const out = [V2, id, String(parts.length)];
  for (let i = 0; i < parts.length; i++) {
    if (i && o.pause) await o.pause();
    if (o.stop?.()) return null;
    const nonce = randomBytes(12);
    const ct = gcm(key, nonce, chunkAad(set, i, parts.length)).encrypt(utf8ToBytes(parts[i]));
    out.push(b64encode(nonce) + b64encode(ct));
  }
  return out.join('.');
}

/** If it cannot be opened (a segment missing, tampered, not this part) it throws or returns null; callers treat both as none. */
async function openText(key: Uint8Array, text: string, label: string, o: Pace): Promise<string | null> {
  const [, set, count, ...parts] = text.split('.');
  if (Number(count) !== parts.length) return null;
  let json = '';
  for (let i = 0; i < parts.length; i++) {
    if (i && o.pause) await o.pause();
    if (o.stop?.()) return null;
    json += utf8Decode(gcm(key, b64decode(parts[i].slice(0, 16)), chunkAad(label + set, i, parts.length)).decrypt(b64decode(parts[i].slice(16))));
  }
  return json;
}

/** Returns null if it cannot be opened. Also accepts the old single-segment whole copy. */
export async function openChunks(key: Uint8Array, text: string, o: Pace = {}): Promise<PcCache | null> {
  if (!text.startsWith(`${V2}.`)) return open(key, text);
  try {
    const json = await openText(key, text, '', o);
    if (json === null) return null;
    const c = JSON.parse(json) as PcCache;
    return c && c.v === CACHE_V ? c : null;
  } catch {
    return null;
  }
}

/** The small part: undelivered answers and the time of the last message received from the PC. */
export async function savePending(store: Storage, key: Uint8Array, pcId: string, d: Pick<PcCache, 'lastSeen' | 'pending'>): Promise<void> {
  await store.set(smallKeyOf(pcId), seal(key, { v: CACHE_V, ledger: null, lastSeen: d.lastSeen, pending: d.pending }));
}

/** The big part: ledger, usage, daily suggestions. Returns true if saved. */
export async function saveLedger(store: Storage, key: Uint8Array, pcId: string, data: PcCache, o: Pace = {}): Promise<boolean> {
  const text = await sealChunks(key, { ...data, pending: [] }, o);
  if (text === null || o.stop?.()) return false;
  await store.set(keyOf(pcId), text);
  return true;
}

/** Save both parts together. */
export async function saveCache(store: Storage, key: Uint8Array, pcId: string, data: PcCache, o: Pace = {}): Promise<void> {
  await savePending(store, key, pcId, data);
  await saveLedger(store, key, pcId, data, o);
}

export async function loadCache(store: Storage, key: Uint8Array, pcId: string, now: number, o: Pace = {}): Promise<PcCache | null> {
  const [big, small] = [await store.get(keyOf(pcId)), await store.get(smallKeyOf(pcId))];
  const p = small ? open(key, small) : null;
  const c = big ? await openChunks(key, big, o) : null;
  if (!c) return p ? dropExpired(p, now) : null;
  return dropExpired(p ? { ...c, lastSeen: Math.max(c.lastSeen, p.lastSeen), pending: p.pending } : c, now);
}

// ---------- The first-screen copy ----------
// Decrypting the whole copy (ledger, usage, daily suggestions, recently viewed conversations) takes long: measured in the phone engine about one second per 1 MB, five to ten seconds for heavy users (render/restore.sh).
// Existing users cannot wait that long when opening the app, so the little that the first home screen needs is stored as a separate copy (tens of KB, read in tens of milliseconds) and read first when the app opens; the whole copy is read slowly afterwards.
// Also only ciphertext, the same key, follows the account: cleared together with the whole copy on sign-out, removal, or account deletion (clearAllCache clears by prefix), and when a PC is no longer connected it is cleared too (pruneCache).

/** Format version of this part. An unknown version is treated as none (wait for the whole copy to be read, or for the PC to send it), and the next save overwrites it in the new format. */
export const FIRST_V = 1;
/** at: when it was saved. ledger: keeps only the tasks and cards the home page uses (sync/firstScreen.ts). daily: daily suggestions (the block at the bottom of the home page and the daily page). */
/** off: what was seen before the app closed was offline (on open write it accordingly, phase.ts wasOff); old ones lack it and count as online. seen: the time the server says it was last online (to the hour only) */
export type FirstCache = { v: number; at: number; ledger: Ledger | null; lastSeen: number; daily: DailyBatch[]; off?: true; seen?: number };

const firstKeyOf = (pcId: string) => `${PREFIX}${pcId}.h`;
const firstLabel = (pcId: string) => `first${FIRST_V}|${pcId}|`;

/** Returns true if saved; false if stopped midway (the cache was cleared). */
export async function saveFirst(store: Storage, key: Uint8Array, pcId: string, data: FirstCache, o: Pace = {}): Promise<boolean> {
  const text = await sealText(key, JSON.stringify(data), firstLabel(pcId), o);
  if (text === null || o.stop?.()) return false;
  await store.set(firstKeyOf(pcId), text);
  return true;
}

/** Missing, cannot be opened (key changed, tampered, another PC's copy), unknown version, wrong shape: all return null and count as none. */
export async function loadFirst(store: Storage, key: Uint8Array, pcId: string): Promise<FirstCache | null> {
  try {
    const text = await store.get(firstKeyOf(pcId));
    if (!text || !text.startsWith(`${V2}.`)) return null;
    const json = await openText(key, text, firstLabel(pcId), {});
    if (json === null) return null;
    const c = JSON.parse(json) as FirstCache;
    if (!c || c.v !== FIRST_V) return null;
    const l = c.ledger;
    if (l && !(typeof l.version === 'number' && l.version >= 0 && Array.isArray(l.cards) && Array.isArray(l.tasks))) return null;
    return { v: FIRST_V, at: Number(c.at) || 0, ledger: l ?? null, lastSeen: Number(c.lastSeen) || 0, daily: Array.isArray(c.daily) ? c.daily : [], ...(c.off === true ? { off: true as const } : {}), ...(Number(c.seen) > 0 ? { seen: Number(c.seen) } : {}) };
  } catch {
    return null;
  }
}

/** Clear the cache of all PCs (on removal, sign-out, account deletion): the whole copy, undelivered answers, and the first-screen copy are all cleared. */
export async function clearAllCache(store: Storage): Promise<void> {
  const ks = (await store.keys()).filter((k) => k.startsWith(PREFIX));
  if (ks.length) await store.remove(ks);
}

/** Also clear caches of PCs that are not among the connected ones (the PC was removed). */
export async function pruneCache(store: Storage, keepPcIds: string[]): Promise<void> {
  const keep = new Set(keepPcIds.flatMap((id) => [keyOf(id), smallKeyOf(id), firstKeyOf(id)]));
  const ks = (await store.keys()).filter((k) => k.startsWith(PREFIX) && !keep.has(k));
  if (ks.length) await store.remove(ks);
}
