// A few native helpers used by the contacts area (native module PPPeople: iOS ios/CouchShip/PPPeople.swift, Android people/PeopleModule.kt).
// [Not compiled] this package does not build the whole app; it is installed at unified build time; in an old build without it NativeModules.PPPeople is empty, and each method below falls back to doing nothing (no error).
import { NativeModules, Platform, Share } from 'react-native';
import { AVATAR_MAX_BYTES, AVATAR_SIDE, REQUEST_FACE_BYTES, REQUEST_FACE_SIDE } from './profile.ts';

type PPPeople = {
  /** iOS 17+: returns true if the system "Sensitive Content Warning" recognizes a nude image; returns false if the user has not enabled it in Settings, the OS version is too old, or on error */
  checkSensitive?: (path: string) => Promise<boolean>;
  /** System preview opens a local file (iOS QuickLook, with share and save to Files built in; Android hands it to an app on the system that can open it) */
  preview?: (path: string, mime: string) => Promise<boolean>;
  /** Android: hands the notification catalog to native in plaintext, and native encrypts it with an Android Keystore key and stores it (PushService reads it when a push arrives) */
  saveNotifyCatalog?: (json: string) => Promise<void>;
  clearNotifyCatalog?: () => Promise<void>;
  /** Shrink a JPEG (base64): long side side, no more than maxBytes; null if it cannot be shrunk enough null */
  smallJpeg?: (b64: string, side: number, maxBytes: number) => Promise<string | null>;
  /** Change avatar: crop a square from the photo file proportionally and compress it to a side x side JPEG, no more than maxBytes; null if it cannot be read null */
  cropJpeg?: (uri: string, fx: number, fy: number, fw: number, fh: number, side: number, maxBytes: number) => Promise<string | null>;
  /** Convert a name to Latin letters (a Chinese name -> pinyin such as "li qin"), a fallback for building an ID */
  latin?: (text: string) => Promise<string>;
  /** Real-phone check before claiming an ID: hash is a base64 of 32 bytes; null if it cannot pass null */
  phoneProof?: (hashB64: string) => Promise<Record<string, string> | null>;
};
const M = NativeModules.PPPeople as PPPeople | undefined;

/** Only checked on iPhone (Android does not blur, it relies on reports) */
export async function isSensitiveImage(path: string): Promise<boolean> {
  if (Platform.OS !== 'ios' || !M?.checkSensitive) return false;
  try {
    return await M.checkSensitive(path);
  } catch {
    return false;
  }
}

export async function previewFile(path: string, mime: string, name: string): Promise<boolean> {
  if (M?.preview) {
    try {
      return await M.preview(path, mime);
    } catch {
      // Fall back to the share below
    }
  }
  // No preview in an old build: iOS uses the system share (with save to Files and open in another app)
  if (Platform.OS === 'ios') {
    await Share.share({ url: `file://${path}`, title: name }).catch(() => {});
    return true;
  }
  return false;
}

/** Compress the avatar into the small image carried on an add request; null if the old build lacks this method or it cannot be shrunk enough (only the name is carried) */
export const smallFace = async (b64: string): Promise<string | null> => (await M?.smallJpeg?.(b64, REQUEST_FACE_SIDE, REQUEST_FACE_BYTES)) ?? null;

/** Whether the avatar change can move and scale by itself (an old build has no native crop: crop at the exact center as before) */
export const canCropAvatar = () => !!M?.cropJpeg;

/** Crop and compress the chosen "move and scale" area (<= 256x256, <= 40 KB); null if it cannot be read or an old build lacks it null */
export async function cropAvatar(uri: string, r: { x: number; y: number; w: number; h: number }): Promise<string | null> {
  try {
    return (await M?.cropJpeg?.(uri, r.x, r.y, r.w, r.h, AVATAR_SIDE, AVATAR_MAX_BYTES)) ?? null;
  } catch {
    return null;
  }
}

/**
 * Whose conversation is open in the foreground (null if none is open or in the background): handed to the push module PPPush (iOS PPPush.m willPresent, Android PushService),
 * so that person's new messages (people_msg) neither sound nor show a banner in the foreground. An old build lacks this method: shown as before.
 */
export function setQuietPeer(peer: string | null): void {
  const push = NativeModules.PPPush as { setQuietPeer?: (peer: string | null) => void } | undefined;
  try {
    push?.setQuietPeer?.(peer);
  } catch {
    // Old build, native error: shown as before
  }
}

export const nativeNotify = {
  save: (json: string) => M?.saveNotifyCatalog?.(json) ?? Promise.resolve(),
  clear: () => M?.clearNotifyCatalog?.() ?? Promise.resolve(),
  available: () => !!M?.saveNotifyCatalog,
};

/** Convert a name to Latin letters; if an old build lacks it, return it as is (an all-English name still works) */
export const latinOf = async (text: string): Promise<string> => {
  try {
    return (await M?.latin?.(text)) ?? text;
  } catch {
    return text;
  }
};

/**
 * Real-phone check before claiming an ID (called by claimId in people/ids.ts). The simulator, old builds, and Apple or Google errors all return null (the UI says "This phone cannot get an ID for now").
 * A development build (__DEV__) falls back to a fake phone for testing on the simulator, accepted only by a local server with DIRECTORY_FAKE_PHONES on; a production server always rejects it.
 */
export async function phoneProof(hashB64: string, devPhone: string): Promise<Record<string, string> | null> {
  try {
    const p = (await M?.phoneProof?.(hashB64)) ?? null;
    if (p) return p;
  } catch {
    // Handle it as failing the check
  }
  return typeof __DEV__ !== 'undefined' && __DEV__ ? { platform: 'test', phone: devPhone } : null;
}
