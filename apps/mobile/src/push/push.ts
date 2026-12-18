// Push notifications.
// iOS uses a native module of our own, PPPush (ios/CouchShip/PPPush.m): asks permission, gets the APNs token, handles opened notifications.
// Android: from 13 it asks permission with the built-in PermissionsAndroid; the token comes from the FCM native module, also called PPPush (android/.../push/PushModule.kt).
// A build without google-services.json cannot get a token (lastToken returns error), so it does not register, and the app works as usual.
// Once a token is obtained it is registered with the account service with a device signature (PUT /v1/push-token), and push text is written in the language given here.
// Not tested: whether a real device receives it (needs an Apple developer account and push certificate).
// The Today suggestions "morning reminder" is a local scheduled reminder on the phone; the rules are in dailyReminder.ts.
// Native side: PPPush scheduleLocal({ id, at, title, body, pp }) and cancelLocal(id) (iOS PPPush.m, Android push/LocalReminder.kt); when absent (old build) nothing is scheduled here.
import { Linking, NativeEventEmitter, NativeModules, PermissionsAndroid, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import i18n from 'i18next';
import { langOf } from '../i18n/lang.ts';
import { checkNoticesNow, deletePushToken, isActivePhone, uploadPushToken } from '../pairing/store.ts';
import { androidNeedsAsk, openedKind, openTarget, settledNotifications, type Delivered, type NotifStatus, type OpenTarget } from './logic.ts';
import { applyPlan, pendingIds, planReminder, type ReminderMarks } from './dailyReminder.ts';
import { onAgainAdded, onDailyBatch, onSyncChange, syncSnapshot } from '../sync/store.ts';
import { waitingCount } from '../sync/counts.ts';
import { isTodayOpen } from '../sync/dailyAgain.ts';
import { AppState } from 'react-native';
import { localDay } from '../sync/daily.ts';
import type { DailyBatch } from '../sync/ledger.ts';

const Native: any = NativeModules.PPPush ?? null;
const emitter = Native ? new NativeEventEmitter(Native) : null;
let lastUploaded: string | null = null;

// Language changed in "Settings > Language": fixed push text uses the language at registration time, so already registered tokens are registered again with the new language
i18n.on('languageChanged', () => {
  const tok = lastUploaded;
  if (!tok) return;
  lastUploaded = null;
  void upload(tok).catch(() => {
    lastUploaded = tok;
  });
});
let started = false;

export async function notificationStatus(): Promise<NotifStatus> {
  try {
    if (Platform.OS === 'ios') return Native ? ((await Native.getStatus()) as NotifStatus) : 'unsupported';
    if (Platform.OS === 'android') {
      if (!androidNeedsAsk(Number(Platform.Version))) return 'granted';
      const ok = await PermissionsAndroid.check('android.permission.POST_NOTIFICATIONS' as any);
      // Android cannot tell "asked and denied" from "never asked": treat not enabled as never asked, and the card appears only once on the "Connected" screen
      return ok ? 'granted' : 'undetermined';
    }
  } catch {
    // Native module not installed (old build): treat as unsupported, no card
  }
  return 'unsupported';
}

/** Tap "Turn on notifications": shows the system notification permission prompt. If allowed, fetch the token and register. Returns whether it was allowed. */
export async function askNotifications(): Promise<boolean> {
  let granted = false;
  try {
    if (Platform.OS === 'ios' && Native) granted = !!(await Native.requestPermission());
    else if (Platform.OS === 'android') {
      granted = !androidNeedsAsk(Number(Platform.Version)) || (await PermissionsAndroid.request('android.permission.POST_NOTIFICATIONS' as any)) === PermissionsAndroid.RESULTS.GRANTED;
    }
  } catch {
    granted = false;
  }
  if (granted) void registerToken();
  return granted;
}

/** Notifications are already off in the system: go to system settings to turn them on */
export function openNotificationSettings(): void {
  Linking.openSettings().catch(() => {});
}

async function upload(token: string): Promise<void> {
  if (!isActivePhone() || token === lastUploaded) return;
  const env = Native ? await Native.environment() : 'fcm';
  await uploadPushToken({ platform: Platform.OS === 'ios' ? 'ios' : 'android', token, env, lang: langOf(i18n.language) });
  lastUploaded = token;
}

async function registerToken(): Promise<void> {
  if (!Native) return; // native module not installed (old build)
  Native.registerRemote();
  const last = await Native.lastToken();
  if (__DEV__) console.log('[push] token:', last?.token ? 'present' : 'absent', last?.error ?? '');
  if (last?.token) await upload(last.token).catch(() => {});
}

// ---------- Today suggestions "morning reminder" ----------
// Native interface (ios/CouchShip/PPPush.m and android/.../push/PushModule.kt, LocalReminder.kt):
//   scheduleLocal({ id: string, at: number (milliseconds), title: string, body: string, pp: { kind: 'daily' } }): Promise<void>
//     iOS: UNNotificationRequest, identifier = id, userInfo.pp = pp, trigger at the local calendar time of at; scheduling the same id again replaces it.
//     Android: AlarmManager calls PushService.show(ctx, title, body, JSON of pp) when due; scheduling the same id again replaces it.
//     If at has already passed, fire at once.
//   cancelLocal(id: string): Promise<void>：cancel the one not yet fired.
// Opening goes through the existing opened event, pp.kind = 'daily' -> Today page (logic.ts openTarget).
const REMINDER_KEY = 'pp.dailyReminder';
let reminderChain: Promise<void> = Promise.resolve();
const hasLocal = () => !!Native && typeof Native.scheduleLocal === 'function' && typeof Native.cancelLocal === 'function';

async function loadMarks(): Promise<ReminderMarks> {
  try {
    const raw = await AsyncStorage.getItem(REMINDER_KEY);
    const m = raw ? JSON.parse(raw) : {};
    return m && typeof m === 'object' ? m : {};
  } catch {
    return {};
  }
}

async function remindDailyNow(pc: string, b: DailyBatch): Promise<void> {
  if (!hasLocal()) return;
  // Follows the phone master notification switch: not scheduled if the system has not allowed it, and the Today page works as usual
  if ((await notificationStatus()) !== 'granted') return;
  const now = Date.now();
  const today = localDay(now);
  const marks = await loadMarks();
  const plan = planReminder(marks[`${pc}|${b.day}`], pc, b, now, today, (k, o) => i18n.t(k, o as any) as string);
  if (plan.kind === 'skip') return;
  if (plan.kind === 'cancel') await Native.cancelLocal(plan.id);
  else await Native.scheduleLocal({ id: plan.id, at: plan.kind === 'schedule' ? plan.at : now, title: plan.title, body: plan.body, pp: { kind: 'daily' } });
  await AsyncStorage.setItem(REMINDER_KEY, JSON.stringify(applyPlan(marks, pc, b, plan, now, today)));
}

/** Schedule on receiving a Today suggestion batch (one at a time, so two do not read and write the records simultaneously) */
function remindDaily(pc: string, b: DailyBatch): void {
  reminderChain = reminderChain.then(() => remindDailyNow(pc, b)).catch(() => {});
}

async function cancelDailyReminders(): Promise<void> {
  const marks = await loadMarks();
  if (hasLocal()) for (const id of pendingIds(marks, Date.now())) await Native.cancelLocal(id).catch(() => {});
  await AsyncStorage.removeItem(REMINDER_KEY).catch(() => {});
}

let dailySub: (() => void) | null = null;
let againSub: (() => void) | null = null;

/** "Think again" finished and the user is not on the Today page: fire one "n new suggestions ready" notification at once, and tapping goes to the Today page */
async function againDone(n: number): Promise<void> {
  if (!hasLocal() || isTodayOpen()) return;
  if ((await notificationStatus()) !== 'granted') return;
  const body = i18n.t('today.againDone', { n }) as string;
  await Native.scheduleLocal({ id: 'couchship.daily.again', at: Date.now(), title: 'OpenPeas', body, pp: { kind: 'daily' } }).catch(() => {});
}

/** Call once after sign-in and connection (after session boot): those with notifications enabled request the token again (it can change); and catch opened notifications. */
export async function startPush(): Promise<void> {
  if (!dailySub) dailySub = onDailyBatch(remindDaily);
  if (!againSub) againSub = onAgainAdded((n) => void againDone(n));
  startNotificationSweep();
  if (!started && emitter) {
    started = true;
    emitter.addListener('token', (tok: string) => void upload(tok).catch(() => {}));
    emitter.addListener('opened', (pp: unknown) => handleOpened(pp));
    // Failing to get a token is mostly a missing push certificate (aps-environment); dev builds leave a line in Metro to help diagnose
    emitter.addListener('tokenError', (e: string) => __DEV__ && console.log('[push] cannot get token:', e));
  }
  if (Native) {
    const pp = await Native.takeOpened().catch(() => null);
    if (pp) handleOpened(pp);
  }
  if ((await notificationStatus()) === 'granted') void registerToken();
}

/** The page an opened push should go to (handed over once the root navigator is signed in and the computer connected, RootNavigator). */
let pendingOpen: OpenTarget | null = null;
const openListeners = new Set<() => void>();
export function takePushTarget(): OpenTarget | null {
  const t = pendingOpen;
  pendingOpen = null;
  return t;
}
export function onPushTarget(l: () => void): () => void {
  openListeners.add(l);
  return () => void openListeners.delete(l);
}

function handleOpened(pp: unknown): void {
  if (openedKind(pp) === 'login_notice') return void checkNoticesNow();
  const t = openTarget(pp);
  if (!t) return;
  pendingOpen = t;
  openListeners.forEach((l) => l());
}

/** Sign out: delete the token on the server so this account no longer receives push after signing out (next sign-in, those with notifications on register again). */
export async function stopPush(): Promise<void> {
  lastUploaded = null;
  dailySub?.();
  dailySub = null;
  await cancelDailyReminders().catch(() => {});
  await deletePushToken().catch(() => {});
}

// ---------- Dismiss once done ----------

/** Tasks you opened and viewed on the phone (original id on the computer -> when); the "result" notification is dismissed once seen. In memory only. */
const openedAt = new Map<string, number>();
/** Record when task details are opened (the id may carry a "computer::" prefix). */
export function noteTaskOpened(taskQid: string): void {
  const raw = taskQid.includes('::') ? taskQid.slice(taskQid.indexOf('::') + 2) : taskQid;
  openedAt.set(raw, Date.now());
  scheduleSweep();
}

let sweepTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSweep(): void {
  if (sweepTimer) return;
  sweepTimer = setTimeout(() => {
    sweepTimer = null;
    void sweepNotifications();
  }, 1500);
}

/** Remove the notification center entries whose task is already done: check when the ledger changes, on returning to the foreground and on opening a task (coalesced into one per 1.5 seconds). */
async function sweepNotifications(): Promise<void> {
  // iOS recognizes all of them; Android recognizes only those the app posted itself (ones the system posted in the background cannot be traced to a task, return pp = null and are left alone)
  if (!Native?.getDelivered) return;
  const s = syncSnapshot();
  if (!s.ledger) return;
  const list = ((await Native.getDelivered().catch(() => [])) ?? []) as Delivered[];
  if (!list.length) return;
  // Same count as the home page and lock screen (sync/counts.ts): it used to count by itself, counting twice when a task with a card was also stopped in a window and also counting those tapped "Later", so "N things need you" could never be dismissed
  const waiting = waitingCount(s.ledger.tasks, s.ledger.cards);
  const byRaw = new Map<string, (typeof s.ledger.tasks)[number]>();
  for (const t of s.ledger.tasks) byRaw.set(t.id.includes('::') ? t.id.slice(t.id.indexOf('::') + 2) : t.id, t);
  const gone = settledNotifications(list, waiting, (raw) => {
    const t = byRaw.get(raw);
    if (!t) return undefined;
    return { busy: t.busy, lastActivity: Date.parse(t.last_activity) || 0, openedAt: openedAt.get(raw) ?? 0 };
  });
  if (gone.length) await Native.removeDelivered(gone).catch(() => {});
}

let sweeping = false;
/** Start watching after sign-in and computer connection (called in startPush); only once. */
export function startNotificationSweep(): void {
  if (sweeping) return;
  sweeping = true;
  onSyncChange(scheduleSweep);
  AppState.addEventListener('change', (st) => st === 'active' && scheduleSweep());
  scheduleSweep();
}
