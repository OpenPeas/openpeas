// Remember which conversation is open: after the app is closed by the system in the background and opened again, return there (rules in where.ts). Stored only on this phone, only the task id, no content.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { backTo, type Kept } from './where.ts';

const KEY = 'cs.nav';
let start: ReturnType<typeof backTo>;
let last = '';

/** Read once at startup (the first screen waits for it). Deleted after reading: if that page errors as soon as it opens, next time it starts from the home page and the person is not trapped in it */
export async function loadBackTo(): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    start = backTo(raw, Date.now());
    if (raw) await AsyncStorage.removeItem(KEY);
  } catch {
    // If it cannot be read, start from the home page
  }
}

/** Which pages to lay out at the start; given only once */
export function takeBackTo() {
  const s = start;
  start = undefined;
  return s;
}

export function keepWhere(k: Kept | null): void {
  const next = k ? JSON.stringify(k) : '';
  if (next === last) return;
  last = next;
  void (k ? AsyncStorage.setItem(KEY, next) : AsyncStorage.removeItem(KEY)).catch(() => {});
}
