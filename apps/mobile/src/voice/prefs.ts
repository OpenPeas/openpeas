// A few things kept only on this phone: whether consent was given (VO12);
// two dev-build switches: where the recording comes from (microphone / prerecorded audio), which recognition is used (real service / fake: normal, empty, failure, slow).
import AsyncStorage from '@react-native-async-storage/async-storage';

const K_CONSENT = 'pp.voice.consent';
const K_MODE = 'pp.voice.mode'; // formerly remembered "last used typing or voice"; no longer used, only cleared
const K_DEV = 'pp.voice.dev';

export type DevSample = 'mic' | '10' | '60' | '120';
export type DevAsr = 'real' | 'ok' | 'empty' | 'fail' | 'slow';
export type DevPrefs = { sample: DevSample; asr: DevAsr };

let consent = false;
let dev: DevPrefs = { sample: 'mic', asr: 'real' };
let loaded: Promise<void> | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((f) => f());

export function loadVoicePrefs(): Promise<void> {
  if (!loaded) {
    loaded = (async () => {
      try {
        const [c, d] = await Promise.all([AsyncStorage.getItem(K_CONSENT), AsyncStorage.getItem(K_DEV)]);
        consent = c === '1';
        if (__DEV__ && d) dev = { ...dev, ...JSON.parse(d) };
      } catch {
        // If it cannot be read, use the defaults: no consent given, use typing
      }
      emit();
    })();
  }
  return loaded;
}

export const voicePrefs = {
  consented: () => consent,
  async setConsented(v: boolean) {
    consent = v;
    emit();
    await AsyncStorage.setItem(K_CONSENT, v ? '1' : '0').catch(() => {});
  },
  subscribe(f: () => void) {
    listeners.add(f);
    return () => {
      listeners.delete(f);
    };
  },
  /** Sign-out, account deletion: whether consent was given is cleared too (recordings are deleted separately in store). */
  async clear() {
    consent = false;
    emit();
    await AsyncStorage.multiRemove([K_CONSENT, K_MODE]).catch(() => {});
  },
};

/** Dev-build switches (the release build is always microphone and the real service). */
export const devPrefs = {
  get: (): DevPrefs => (__DEV__ ? dev : { sample: 'mic', asr: 'real' }),
  async set(p: Partial<DevPrefs>) {
    if (!__DEV__) return;
    dev = { ...dev, ...p };
    emit();
    await AsyncStorage.setItem(K_DEV, JSON.stringify(dev)).catch(() => {});
  },
};
