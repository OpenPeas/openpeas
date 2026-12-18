// Connect the recording manifest (clips.ts) to this phone: the manifest is stored in AsyncStorage, and recording files are in the directory the native module gives (not in system backup),
// and sending goes through sync.say with input: "voice". Also: whether this server has voice (voice in server-config; without it the mic button does not show).
import { useEffect, useState, useSyncExternalStore } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as RNFS from '@dr.pogodin/react-native-fs';
import { getServerConfig } from '../services/api';
import { sync } from '../sync/store';
import { ClipStore } from './clips';
import type { Clip } from './model';
import { voiceNative } from './native';
import { loadVoicePrefs, voicePrefs } from './prefs';
import { transcribe } from './transcribe';

const K_CLIPS = 'pp.voice.clips';
let seq = 0;
const newId = () => `v${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const clips = new ClipStore({
  load: () => AsyncStorage.getItem(K_CLIPS),
  save: (j) => AsyncStorage.setItem(K_CLIPS, j),
  remove: async (p) => {
    if (p && (await RNFS.exists(p))) await RNFS.unlink(p);
  },
  transcribe,
  say: (task, text, opts) => sync.say(task, text, { ...opts, input: 'voice' }),
  now: () => Date.now(),
  newId,
});

let started = false;
/** Called at app launch and on return to the foreground: read the manifest and delete ones kept a full 30 days. */
export async function startVoice(): Promise<void> {
  await loadVoicePrefs();
  if (!started) {
    started = true;
    await clips.init();
  } else {
    await clips.purgeExpired();
  }
}

/** Sign-out: delete all recordings. Account deletion or a full clean-up also clears whether consent was given. */
export async function clearVoice(opts: { prefs?: boolean } = {}): Promise<void> {
  await clips.clearAll();
  // Also delete ones not in the manifest (such as one being transcribed in a new task): empty the whole directory
  try {
    const dir = await voiceNative.dir();
    for (const f of await RNFS.readDir(dir)) await RNFS.unlink(f.path).catch(() => {});
  } catch {
    // Fine if the directory does not exist
  }
  if (opts.prefs) await voicePrefs.clear();
}

/** File name of a newly recorded segment. */
export async function newClipPath(): Promise<string> {
  return `${await voiceNative.dir()}/${newId()}.m4a`;
}

export function useClips(task: string): Clip[] {
  const all = useSyncExternalStore(
    (f) => clips.subscribe(f),
    () => clips.all(),
  );
  return all.filter((c) => c.task === task).sort((a, b) => a.seq - b.seq);
}

export type VoiceConfig = { provider: string; max_sec: number } | null;
let cfg: VoiceConfig | undefined;
/** Whether this server has voice: without it (null, an old server without this field, or cannot be fetched) the mic button does not show. */
export function useVoiceConfig(): VoiceConfig {
  const [v, setV] = useState<VoiceConfig>(cfg ?? null);
  useEffect(() => {
    let live = true;
    getServerConfig()
      .then((c: any) => {
        const x = c?.voice;
        cfg = x && typeof x.provider === 'string' ? { provider: x.provider, max_sec: Number(x.max_sec) || 120 } : null;
        if (live) setV(cfg);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return v;
}

export function useVoicePrefs() {
  return useSyncExternalStore(
    (f) => voicePrefs.subscribe(f),
    () => voicePrefs.consented(),
  );
}
