// The dark/light chosen by the user (same as the language set in i18n/choice.ts): remembered on this phone, read before the app draws its first screen.
// It uses React Native's own Appearance.setColorScheme: one place manages everything globally, so all windows of the app change (iOS overrideUserInterfaceStyle,
// Android night mode), and the keyboard, system menus, glass and popups follow; every place that reads useColorScheme also gets the chosen one.
// The Dynamic Island, lock-screen card and widgets are drawn by the system and still follow the phone (the app cannot manage them).
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Appearance } from 'react-native';
import { isLook, nativeScheme, type Look } from './scheme.ts';

const KEY = 'pp.look';
let look: Look = 'system';
let loaded: Promise<void> | null = null;
const listeners = new Set<() => void>();

function apply(prev: Look): void {
  // never touch the system when always following it (so the system does not first report 'unspecified')
  if (look === 'system' && prev === 'system') return;
  try {
    Appearance.setColorScheme(nativeScheme(look));
  } catch {
    // old systems do not have this: still follow the phone
  }
}

/** Read once at launch (the app waits for it before drawing its first screen, so the phone's own look does not flash first). */
export function loadLook(): Promise<void> {
  if (!loaded) {
    loaded = (async () => {
      try {
        const v = await AsyncStorage.getItem(KEY);
        if (isLook(v)) look = v;
      } catch {
        // if unreadable, follow the system
      }
      apply('system');
    })();
  }
  return loaded;
}

export function lookChoice(): Look {
  return look;
}

export async function setLook(c: Look): Promise<void> {
  const prev = look;
  if (c === prev) return;
  look = c;
  apply(prev);
  listeners.forEach((f) => f());
  await AsyncStorage.setItem(KEY, c).catch(() => {});
}

export function onLook(f: () => void): () => void {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
}
