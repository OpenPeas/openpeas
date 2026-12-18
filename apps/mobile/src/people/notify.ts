// The "encrypted catalog" read by the notification extension (iOS) and the Android push receiver (notification catalog spec):
// The main app rewrites one whenever contacts, keys or notification settings change; the extension only reads it. It holds only:
// - precomputed session keys (one per contact device -> this device of mine, which can only decrypt what others send to this device; this device's decryption private key is not included) and that device's signing public key (the extension verifies signatures);
// - account_id -> name, and per-person notification settings;
// - a dedicated token that can fetch only one item (obtained with POST /v1/people/notify-token) and the account service address;
// - a few default lines for the lock screen (in the UI language; the extension does no multi-language work of its own).
// The whole thing is AES-256-GCM encrypted (AAD "couchship:notify-v1"), the key sits in the shared keychain (main app and extension in the same access group). Pure functions, testable in Node.
// The Swift copy (ios/CouchShipNotify/NotificationService.swift) and the Kotlin copy (PeopleNotify.kt) are written with the same format and preview rules as here.
import { gcm } from '@noble/ciphers/aes';
import { randomBytes, utf8ToBytes } from '@noble/hashes/utils';
import { b64decode, b64encode } from '../sync/wire.ts';
import { utf8Decode } from '../relay/mqttCodec.ts';
import { decryptWithKey, sessionKey, verifyEnvelope, type Envelope } from './envelope.ts';
import { deviceKeyId } from './identity.ts';
import { PEOPLE_CAP, type DeviceKeys, type DeviceList } from './keys.ts';
import type { Notify } from './api.ts';
import { askNotice, type NoticeAsk } from './askNotice.ts';
import { catalogWords, maskHit, type MaskWords } from './moderation/words.ts';

export const NOTIFY_V = 1;
export const NOTIFY_AAD = 'couchship:notify-v1';
/** Directory and file name in the App Group (iOS: RNFS.pathForGroup; Android: the app's private directory) */
export const NOTIFY_DIR = 'people-notify';
export const NOTIFY_FILE = 'catalog.bin';

export type NotifyCatalog = {
  v: number;
  account: string;
  device: string;
  /** This device's own ID dk_... (the receiving device of a version 2 envelope carries it) */
  device_key?: string;
  /** Sender device (a version 2 envelope uses its own ID dk_...; one from someone who has not upgraded uses the server's d_...) -> {session key, signing public key, which account}} */
  keys: Record<string, { k: string; sign: string; account: string }>;
  names: Record<string, string>;
  notify: Record<string, Notify>;
  strings: { msgFrom: string; image: string; file: string };
  /** Notifications for tasks (askNotice.ts): templates in the UI language, unfinished tasks, and which tier each person is on now */
  ask?: { strings: Record<string, string>; asks: Record<string, NoticeAsk>; tiers: Record<string, string> };
  token: string | null;
  token_exp: number;
  api: string;
  /** Offensive-word list (catalogWords in moderation/words.ts): a hit on the lock screen does not reveal the original text */
  words?: MaskWords;
};

export function buildCatalog(o: {
  account: string;
  deviceId: string;
  device: DeviceKeys;
  /** The verified device list of each contact */
  lists: DeviceList[];
  names: Record<string, string>;
  notify: Record<string, Notify>;
  strings: NotifyCatalog['strings'];
  ask?: NotifyCatalog['ask'];
  token: string | null;
  tokenExp: number;
  api: string;
}): NotifyCatalog {
  const keys: NotifyCatalog['keys'] = {};
  const myKey = deviceKeyId(o.device.signPub);
  for (const l of o.lists) {
    const who = l.person_id ?? l.account_id;
    const own = who === o.account;
    for (const d of l.devices) {
      // Among my own devices only the computer is accepted: the card it sends (self.notice) needs its text replaced; other copies still do not ring in preview
      if (own && (d.kind !== 'pc' || d.device_id === o.deviceId)) continue;
      try {
        const dk = deviceKeyId(d.sign_pub);
        if (d.caps.includes(PEOPLE_CAP)) keys[dk] = { k: b64encode(sessionKey(o.device.boxPriv, d.box_pub, dk, myKey, 2)), sign: d.sign_pub, account: who };
        else if (d.caps.includes('people/1')) keys[d.device_id] = { k: b64encode(sessionKey(o.device.boxPriv, d.box_pub, d.device_id, o.deviceId)), sign: d.sign_pub, account: who };
      } catch {
        // Skip those with a bad public key
      }
    }
  }
  return { v: NOTIFY_V, account: o.account, device: o.deviceId, device_key: myKey, keys, names: o.names, notify: o.notify, strings: o.strings, ...(o.ask ? { ask: o.ask } : {}), token: o.token, token_exp: o.tokenExp, api: o.api, words: catalogWords() };
}

export function sealCatalog(key: Uint8Array, c: NotifyCatalog): string {
  const nonce = randomBytes(12);
  const ct = gcm(key, nonce, utf8ToBytes(NOTIFY_AAD)).encrypt(utf8ToBytes(JSON.stringify(c)));
  const out = new Uint8Array(12 + ct.length);
  out.set(nonce, 0);
  out.set(ct, 12);
  return b64encode(out);
}
export function openCatalog(key: Uint8Array, text: string): NotifyCatalog | null {
  try {
    const raw = b64decode(text);
    const c = JSON.parse(utf8Decode(gcm(key, raw.subarray(0, 12), utf8ToBytes(NOTIFY_AAD)).decrypt(raw.subarray(12)))) as NotifyCatalog;
    return c?.v === NOTIFY_V ? c : null;
  } catch {
    return null;
  }
}

export type Preview = { title: string; body: string; peer: string; quiet: boolean; /** which task: tapping opens that task directly */ ask_id?: string };
const fill = (s: string, name: string) => s.replace('{name}', name);

/**
 *  What the lock screen shows once a push arrives and that item is fetched: the title is who, the body is the original text / [Image] / [File] name;
 *  if it cannot be decrypted or hits the offensive-word list it says "{name} sent a message"; an unknown sender or a signature mismatch (cannot trust who it claims to be) returns null (the extension shows the server's default text).
 * quiet: I turned on "Mute messages" for this person (the server would not push these anyway, this is one more layer: no sound).
 */
export function preview(c: NotifyCatalog, env: Envelope): Preview | null {
  if (env.to_device !== (env.v === 2 ? c.device_key : c.device)) return null;
  const k = c.keys[env.from_device];
  if (!k || k.account !== env.from_account) return null;
  if (!verifyEnvelope(env, k.sign)) return null;
  if (env.kind === 'ask' || env.kind === 'self') return previewAsk(c, env, k.k);
  // A copy sent by another device of mine does not ring
  if (env.from_account === c.account) return null;
  const name = c.names[env.from_account] ?? '';
  const quiet = (c.notify[env.from_account] ?? 'all') !== 'all';
  const fallback = { title: name || 'OpenPeas', body: fill(c.strings.msgFrom, name), peer: env.from_account, quiet };
  if (env.kind !== 'chat') return null;
  const p = decryptWithKey(env, b64decode(k.k));
  if (!p || p.type !== 'chat.say') return fallback;
  const text = typeof p.text === 'string' ? p.text.replace(/\s+/g, ' ').trim() : '';
  // A hit on the offensive-word list: the lock screen does not reveal the original (the conversation covers it first too), and falls back to "{name} sent a message"
  if (text && maskHit(c.words, text)) return fallback;
  const files = Array.isArray(p.files) ? (p.files as { mime?: string; name?: string }[]) : [];
  let body = text.slice(0, 200);
  if (!body && files.length) body = (files[0].mime ?? '').startsWith('image/') ? c.strings.image : fill(c.strings.file, files[0].name ?? '');
  return { ...fallback, body: body || fallback.body };
}

/** Task exchanges, cards sent by my computer (askNotice.ts). Returns null for unknown or undecryptable ones: use the server's default text */
function previewAsk(c: NotifyCatalog, env: Envelope, key: string): Preview | null {
  const mine = env.from_account === c.account;
  if (!c.ask || mine !== (env.kind === 'self')) return null;
  const p = decryptWithKey(env, b64decode(key));
  if (!p || mine !== (p.type === 'self.notice')) return null;
  const peer = mine ? (typeof p.peer === 'string' ? p.peer : typeof p.web_thread_id === 'string' ? `web:${p.web_thread_id}` : '') : env.from_account;
  const ask_id = typeof p.ask_id === 'string' ? p.ask_id : undefined;
  const name = c.names[peer] ?? '';
  const n = askNotice(p, { name, me: c.account, tier: c.ask.tiers[peer] ?? 'me', ask: ask_id ? c.ask.asks[ask_id] : undefined, s: c.ask.strings });
  if (!n) return null;
  // The text the peer wrote hits the offensive-word list: not revealed on the lock screen, just say there is news
  const hit = !mine && maskHit(c.words, `${n.title} ${n.body}`);
  return { ...(hit ? { title: name || 'OpenPeas', body: c.ask.strings.otherBody ?? '', quiet: n.quiet } : n), peer, ...(ask_id ? { ask_id } : {}) };
}

/** What the push payload carries (not including the sender): pp.kind, pp.seq, pp.askpp.ask */
export type PushPP = { kind?: string; seq?: string | number; ask?: string };
export const PEOPLE_PUSH_KINDS = ['people_msg', 'contact_request', 'people_decide', 'people_event'] as const;
