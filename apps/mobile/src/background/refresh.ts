// Updates while the app is in the background: what you see on opening is as fresh as possible, without staying connected and wasting battery and data. All three are done.
// - Just switched away: stay connected 25 more seconds and then disconnect (disconnect right away if no computer is online and nothing is undelivered).
// - A notification arrived: the system wakes the app in passing and fetches the steps that changed once (iOS; Android has no push yet).
// - Once in a while: the system picks a time to wake it, at most once every half hour.
// What is fetched is the few steps of the ledger difference, not conversations and images specially; it disconnects once fetched. When to fetch and for how long is in plan.ts; on the native side:
//   iOS PPBackground.swift (the background time the system gives, background refresh), Android background/RefreshJob.kt (JobScheduler plus a background JS task).
// An old build without this native module: does nothing, and as before the system cuts the connection.
import { AppState, NativeEventEmitter, NativeModules, Platform } from 'react-native';
import { isActivePhone, refreshAccess } from '../pairing/store.ts';
import { resumeSavedSession } from '../services/resume.ts';
import { allGone, beginRound, parkSync, roundDone, unpark, worthLingering } from '../sync/store.ts';
import { FETCH_MAX_MS, isKind, LINGER_MS, shouldFetch, type Kind } from './plan.ts';

const Native: any = NativeModules.PPBackground ?? null;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Only a real switch away counts as background: pulling down Notification Center, an incoming call, and the moment of Face ID unlock (iOS inactive) still count as foreground and do not disconnect */
const inFront = () => AppState.currentState !== 'background';

let lastAt = 0;
let turn = 0; // add one each time it switches away and comes back again: the earlier one no longer manages disconnecting

/** Just switched away: stay connected 25 seconds, during which new things from the computer are still received. If the person is back, nothing needs to be done. */
async function linger(): Promise<void> {
  const me = ++turn;
  const end = Date.now() + LINGER_MS;
  while (me === turn && !inFront() && worthLingering() && Date.now() < end) await sleep(500);
  if (me !== turn || inFront()) return;
  await parkSync();
  lastAt = Date.now();
}

/** Fetch once in the background. */
async function fetchOnce(kind: 'push' | 'periodic'): Promise<void> {
  if (inFront() || !shouldFetch(kind, lastAt, Date.now())) return;
  const me = ++turn;
  const end = Date.now() + FETCH_MAX_MS;
  const r = resumeSavedSession(); // the app was killed by the system: restore the sign-in; if it is still alive this gives the same one
  if (!(await r.account)) return;
  await Promise.race([r.started, sleep(FETCH_MAX_MS)]);
  if (me !== turn || inFront()) return;
  if (isActivePhone()) {
    beginRound();
    // First ask the server whether the computers are there: if none, record them as offline and do not connect to the relay; if it cannot be asked, still connect and see
    await Promise.race([refreshAccess().catch(() => {}), sleep(5_000)]);
    if (me !== turn || inFront()) return;
    if (!allGone()) {
      unpark();
      while (me === turn && !inFront() && Date.now() < end && !roundDone()) await sleep(250);
    }
  }
  if (me !== turn || inFront()) return;
  await parkSync();
  lastAt = Date.now();
}

export async function runBackground(kind: Kind): Promise<void> {
  try {
    await (kind === 'linger' ? linger() : fetchOnce(kind));
  } catch {
    // This one was not fetched: fetch as usual when the app opens
  }
}

/** Android: the background JS task started by RefreshJob (index.js registers PPBackgroundRefresh). */
export async function backgroundHeadlessTask(data: { kind?: unknown }): Promise<void> {
  if (isKind(data?.kind)) await runBackground(data.kind);
}

/** Call once in index.js (before the UI: when iOS wakes the app in the background the UI also starts, and it has to cope by then). */
export function startBackground(): void {
  if (!Native) return;
  AppState.addEventListener('change', (st) => {
    if (st !== 'background') return;
    const on = isActivePhone();
    // Native: book the next "once in a while" (cancel if not signed in), and ask for some background time
    if (Platform.OS === 'ios') {
      void Native.leave(on)
        .then(() => runBackground('linger'))
        .finally(() => Native.left());
    } else Native.leave(on);
  });
  if (Platform.OS !== 'ios') return;
  const run = (x: { id: string; kind: string }) => {
    if (!isKind(x?.kind)) return;
    void runBackground(x.kind).finally(() => Native.done(x.id));
  };
  new NativeEventEmitter(Native).addListener('refresh', run as (x: any) => void);
  // The app was woken up: anything that arrived before JS started, the native side keeps first
  void Native.takePending()
    .then((list: { id: string; kind: string }[]) => list.forEach(run))
    .catch(() => {});
}
