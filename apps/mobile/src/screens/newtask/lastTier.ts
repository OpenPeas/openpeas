// Permission tier of a new task: official auto by default; if the user chose another tier, next time follow the last choice.
// Stored on this phone, the same rule as "remember the last choice" for model and thinking depth.
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Tier } from '../task/menus.ts';

const KEY = 'couchship.newtask.tier';
const TIERS: Tier[] = ['ask', 'auto', 'official'];
export const DEFAULT_TIER: Tier = 'official';
let picked: Tier | null = null;

/** Read as soon as the app starts, so it is ready by the time someone taps New task. */
void AsyncStorage.getItem(KEY)
  .then((s) => {
    if (picked || !s || !(TIERS as string[]).includes(s)) return;
    picked = s as Tier;
  })
  .catch(() => {});

/** The tier when the new-task page opens: the user's last choice, or official auto if never chosen. */
export const startTier = (): Tier => picked ?? DEFAULT_TIER;

/** Record this time's tier when sent (also when the user did not change it, so next time is the same). */
export function keepTier(t: Tier) {
  if (picked === t) return;
  picked = t;
  void AsyncStorage.setItem(KEY, t).catch(() => {});
}
