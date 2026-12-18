// Native module for recording and playback (iOS ios/CouchShip/PPVoice.m, Android android/.../voice/VoiceModule.kt), the same calls on both sides.
// The dev build has one extra, "use a prerecorded audio as the recording without the microphone" (devPrefs.sample): while held it times as usual and the bars move randomly,
// and on release it copies Documents/dev-voice/sample-{10,60,120}.m4a as the recording of this segment and calls the recognition service for real.
import { NativeModules, Platform } from 'react-native';
import * as RNFS from '@dr.pogodin/react-native-fs';
import { devPrefs } from './prefs';

type Level = { state: 'recording' | 'idle' | 'interrupted'; level: number; ms: number };
type PlayStatus = { playing: boolean; posMs: number; durMs: number; path: string | null };
type Native = {
  permission(): Promise<'granted' | 'denied' | 'undetermined'>;
  requestPermission(): Promise<'granted' | 'denied'>;
  dir(): Promise<string>;
  start(path: string): Promise<{ path: string }>;
  level(): Promise<Level>;
  stop(): Promise<{ path: string; ms: number }>;
  cancel(): Promise<boolean>;
  duration(path: string): Promise<number>;
  play(path: string): Promise<boolean>;
  pause(): Promise<boolean>;
  playStatus(): Promise<PlayStatus>;
  haptic(): void;
};
const N: Native | undefined = NativeModules.PPVoice;

/** In the dev build, when a prerecorded audio is used as the recording, the samples go here (on the simulator find the app's data directory with xcrun simctl get_app_container and copy them into Documents/dev-voice/). */
export const DEV_SAMPLE_DIR = `${RNFS.DocumentDirectoryPath}/dev-voice`;

let fakeStart = 0;
let fakePath = '';
const usingSample = () => __DEV__ && devPrefs.get().sample !== 'mic';

export const voiceNative = {
  available: !!N,
  async permission(): Promise<'granted' | 'denied' | 'undetermined'> {
    if (usingSample()) return 'granted';
    return N ? N.permission() : 'denied';
  },
  async requestPermission(): Promise<'granted' | 'denied'> {
    if (usingSample()) return 'granted';
    return N ? N.requestPermission() : 'denied';
  },
  /** Recording directory (not in system backup). */
  async dir(): Promise<string> {
    if (N) return N.dir();
    const d = `${RNFS.DocumentDirectoryPath}/voice`;
    await RNFS.mkdir(d).catch(() => {});
    return d;
  },
  async start(path: string): Promise<void> {
    if (usingSample()) {
      fakeStart = Date.now();
      fakePath = path;
      return;
    }
    if (!N) throw new Error('no_native');
    await N.start(path);
  },
  async level(): Promise<Level> {
    if (usingSample()) return { state: 'recording', level: 0.25 + Math.random() * 0.6, ms: Date.now() - fakeStart };
    return N ? N.level() : { state: 'idle', level: 0, ms: 0 };
  },
  async stop(): Promise<{ path: string; ms: number }> {
    if (usingSample()) {
      const src = `${DEV_SAMPLE_DIR}/sample-${devPrefs.get().sample}.m4a`;
      const held = Date.now() - fakeStart;
      if (await RNFS.exists(src)) {
        await RNFS.copyFile(src, fakePath);
        const ms = N ? await N.duration(fakePath) : held;
        return { path: fakePath, ms: ms > 0 ? ms : held };
      }
      // No sample placed: write a placeholder file (usable only with the fake recognition)
      await RNFS.writeFile(fakePath, 'AAAA', 'base64');
      return { path: fakePath, ms: held };
    }
    if (!N) throw new Error('no_native');
    return N.stop();
  },
  async cancel(): Promise<void> {
    if (usingSample()) {
      if (fakePath) await RNFS.unlink(fakePath).catch(() => {});
      return;
    }
    await N?.cancel();
  },
  play: (path: string) => (N ? N.play(path) : Promise.resolve(false)),
  pause: () => (N ? N.pause() : Promise.resolve(false)),
  playStatus: (): Promise<PlayStatus> => (N ? N.playStatus() : Promise.resolve({ playing: false, posMs: 0, durMs: 0, path: null })),
  haptic: () => N?.haptic(),
  platform: Platform.OS,
};
