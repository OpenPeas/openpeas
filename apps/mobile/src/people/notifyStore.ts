// Write the notification catalog (notify.ts) to a place the notification extension and the Android push receiver can read:
// - iOS: people-notify/catalog.bin in the App Group group.com.contrarian.couchship; the key sits in the keychain, with the same App Group as access group
//   (Apple's rule: an App Group is automatically counted into the keychain sharing group, so the extension needs no separate team prefix). The extension only reads it.
// - Android: plaintext goes to the native module, which encrypts it with a key in the Keystore and stores it in the app's private directory (PushService reads it in the same process).
// - Dedicated token: obtained with POST /v1/people/notify-token (bound to this device, 30 days), and replaced once fewer than 7 days remain.
// Everything is deleted on sign out (clearNotify).
import { Platform } from 'react-native';
import * as RNFS from '@dr.pogodin/react-native-fs';
import * as Keychain from 'react-native-keychain';
import { randomBytes } from '@noble/hashes/utils';
import { b64decode, b64encode } from '../sync/wire.ts';
import { API_BASE } from '../services/api';
import type { Call } from './api.ts';
import { buildCatalog, NOTIFY_DIR, NOTIFY_FILE, sealCatalog } from './notify.ts';
import type { DeviceKeys, DeviceList } from './keys.ts';
import type { Notify } from './api.ts';
import { nativeNotify } from './native.ts';

export const APP_GROUP = 'group.com.contrarian.couchship';
const KEY_SERVICE = 'pp.people.notify-key';
const KC = { accessible: Keychain.ACCESSIBLE.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY, accessGroup: APP_GROUP };
const TOKEN_RENEW_MS = 7 * 24 * 3600_000;

async function notifyKey(): Promise<Uint8Array> {
  const r = await Keychain.getGenericPassword({ service: KEY_SERVICE, ...KC });
  if (r) return b64decode(r.password);
  const k = randomBytes(32);
  await Keychain.setGenericPassword('notify', b64encode(k), { service: KEY_SERVICE, accessible: Keychain.ACCESSIBLE.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY, accessGroup: APP_GROUP });
  return k;
}

async function groupDir(): Promise<string | null> {
  try {
    const base = await RNFS.pathForGroup(APP_GROUP);
    return base ? `${base}/${NOTIFY_DIR}` : null;
  } catch {
    return null;
  }
}

let token: { value: string; exp: number } | null = null;
async function notifyToken(call: Call): Promise<{ value: string; exp: number } | null> {
  if (token && token.exp - Date.now() > TOKEN_RENEW_MS) return token;
  try {
    const r = await call<{ notify_token: string; expires_ms: number }>('POST', '/v1/people/notify-token', {});
    token = { value: r.notify_token, exp: r.expires_ms };
  } catch {
    // The server does not have this yet (not live) or offline: the catalog is still written, the extension just cannot fetch that item and shows the server's default text
  }
  return token;
}

export type NotifyInput = {
  call: Call;
  account: string;
  deviceId: string;
  device: DeviceKeys;
  lists: DeviceList[];
  names: Record<string, string>;
  notify: Record<string, Notify>;
  strings: { msgFrom: string; image: string; file: string };
  ask?: import('./notify.ts').NotifyCatalog['ask'];
};

let writing: Promise<void> = Promise.resolve();
/** Call when contacts, keys, notification settings or language change; writes are queued, not concurrent */
export function writeNotify(x: NotifyInput): Promise<void> {
  writing = writing.then(async () => {
    const t = await notifyToken(x.call);
    const cat = buildCatalog({ account: x.account, deviceId: x.deviceId, device: x.device, lists: x.lists, names: x.names, notify: x.notify, strings: x.strings, ...(x.ask ? { ask: x.ask } : {}), token: t?.value ?? null, tokenExp: t?.exp ?? 0, api: API_BASE });
    if (Platform.OS === 'android') return nativeNotify.save(JSON.stringify(cat));
    const dir = await groupDir();
    if (!dir) return;
    await RNFS.mkdir(dir);
    await RNFS.writeFile(`${dir}/${NOTIFY_FILE}`, sealCatalog(await notifyKey(), cat), 'utf8');
  }).catch(() => {});
  return writing;
}

export async function clearNotify(): Promise<void> {
  token = null;
  if (Platform.OS === 'android') return nativeNotify.clear().catch(() => {});
  const dir = await groupDir();
  if (dir) await RNFS.unlink(dir).catch(() => {});
  await Keychain.resetGenericPassword({ service: KEY_SERVICE, ...KC }).catch(() => {});
}
