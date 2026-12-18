// Error log: stored only on this phone, the latest 5 entries, never uploaded (privacy policy: the app has no crash reporting). Viewable under "About › Error log".
// Two sources: errors that system features report in the background are stored by native code in NSUserDefaults under csErrors (ios/patch_rn.rb), and errors in UI code are stored here in AsyncStorage.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform, Settings } from 'react-native';
import { errorText, mergeErrors, type ErrorItem } from './model.ts';

const KEY = 'cs.errors';

async function kept(): Promise<unknown> {
  return JSON.parse((await AsyncStorage.getItem(KEY).catch(() => null)) ?? '[]');
}

export async function keepError(where: string, e: unknown): Promise<void> {
  try {
    const old = await kept().catch(() => []);
    await AsyncStorage.setItem(KEY, JSON.stringify(mergeErrors([{ at: Date.now(), kind: where, text: errorText(e) }], old)));
  } catch {
    // If it cannot be stored, so be it; do not fail again because the logging failed
  }
}

export async function readErrors(): Promise<ErrorItem[]> {
  const native = Platform.OS === 'ios' ? Settings.get('csErrors') : [];
  return mergeErrors(native, await kept().catch(() => []));
}

export async function clearErrors(): Promise<void> {
  if (Platform.OS === 'ios') Settings.set({ csErrors: [] });
  await AsyncStorage.removeItem(KEY).catch(() => {});
}

/**
 * Errors from code outside pages (taps, timers, received messages) that nobody caught: record them and let the app keep running.
 * In release builds RN by default crashes the whole app on such an error (1.0.0 (1) crashed twice on a real device). Development builds still show the red screen.
 */
export function installErrorLog(): void {
  const EU = (globalThis as { ErrorUtils?: { getGlobalHandler(): (e: unknown, fatal?: boolean) => void; setGlobalHandler(h: (e: unknown, fatal?: boolean) => void): void } }).ErrorUtils;
  if (!EU) return;
  const before = EU.getGlobalHandler();
  EU.setGlobalHandler((e, fatal) => {
    void keepError('code', e);
    if (__DEV__) before(e, fatal);
  });
}
