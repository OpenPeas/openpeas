// Pure push logic (used by push.ts, kept separate so it can be tested).
export type NotifStatus = 'granted' | 'denied' | 'undetermined' | 'unsupported';

/** Whether the "Connected" and "All set" screens show the notification card: only when not yet asked; not when already enabled or already denied (the system will not prompt again). */
export function shouldAskNotifications(status: NotifStatus): boolean {
  return status === 'undetermined';
}

/** Android: only asks from 13 (API 33); earlier versions can post notifications once installed. */
export function androidNeedsAsk(apiLevel: number): boolean {
  return apiLevel >= 33;
}

/**
 * The pp field carried in an opened push: login_notice ("your account has a new login") opens the login notices.
 * The v2 device_request (new phone awaiting approval from an existing device) has been removed; unrecognized ones are ignored.
 */
export function openedKind(pp: unknown): 'login_notice' | null {
  if (pp && typeof pp === 'object' && (pp as any).kind === 'login_notice') return 'login_notice';
  return null;
}

/**
 * Where to go after opening a push (the push carries only the type, no content; data is fetched on opening).
 * Where "result" and "reminder" are used:
 * - result: something handed out from the phone has an outcome (a message sent from the phone, a new task opened, a window asked to merge / release; that round finished), go to the task page;
 * - reminder: worth a second look but not awaiting your approval (a window idle for 30 minutes, stopped by rate limiting or a server error, files changed and not committed for a long time), go to the Pane "Problems".
 * Needs-you goes to Pane, quota nearly used goes to "Me > Usage", login notice still opens login notices, and the Today suggestions morning reminder goes to the Today page.
 */
export type OpenTarget =
  | { to: 'pane' | 'tasks' | 'usage' | 'today' | 'login_notice' | 'contacts' }
  | { to: 'task'; id: string }
  | { to: 'contact'; id: string }
  /** Notification-only kinds (clone received a file, quoted a price): carry only the mailbox number, and on opening the device matches which conversation (people/cloneApp.ts peerOfPush) */
  | { to: 'letter'; seq: string }
  /** A contact task: the locally scheduled reminder carries ask_id; the server push carries only a claim ref (pp.ask), and on opening the device matches which task */
  | { to: 'ask'; id?: string; ref?: string; peer?: string };
export function openTarget(pp: unknown): OpenTarget | null {
  const kind = pp && typeof pp === 'object' ? (pp as any).kind : null;
  // "result" and "reminder" that say which task: open that task directly
  const taskId = pp && typeof pp === 'object' ? (pp as any).task_id : null;
  if ((kind === 'result' || kind === 'reminder') && typeof taskId === 'string' && taskId) return { to: 'task', id: taskId };
  // A contact message: the server push does not say who sent it; the notification extension and the Android receive path decrypt on the device and write peer into this notification, and tapping opens the conversation with him.
  // Not decrypted (extension not installed, small directory not written yet): go to the contacts page
  const peer = pp && typeof pp === 'object' ? (pp as any).peer : null;
  // Related to a task (due-soon reminder, needs your decision, task has news): open that task directly; when it cannot be matched fall back to the conversation or contacts page
  const askId = pp && typeof pp === 'object' ? (pp as any).ask_id : null;
  const ref = pp && typeof pp === 'object' ? (pp as any).ask : null;
  if (typeof kind === 'string' && kind.startsWith('people_')) {
    const who = typeof peer === 'string' && peer ? { peer } : {};
    if (typeof askId === 'string' && askId) return { to: 'ask', id: askId, ...who };
    if (typeof ref === 'string' && /^[0-9a-f]{32}$/.test(ref)) return { to: 'ask', ref, ...who };
  }
  const seq = pp && typeof pp === 'object' ? (pp as any).seq : null;
  if (kind === 'people_event') return typeof peer === 'string' && peer ? { to: 'contact', id: peer } : typeof seq === 'string' || typeof seq === 'number' ? { to: 'letter', seq: String(seq) } : null;
  if (kind === 'people_msg') return typeof peer === 'string' && peer ? { to: 'contact', id: peer } : { to: 'contacts' };
  switch (kind) {
    // Things the clone needs me to decide (unanswerable, purpose of visit, messages awaiting my approval): the push does not say who or which message, and the cards are all under "Needs you" on the home page
    case 'people_decide':
    case 'need_you':
    case 'reminder':
      return { to: 'pane' };
    case 'result':
      return { to: 'tasks' };
    case 'quota_low':
      return { to: 'usage' };
    // Today suggestions "morning reminder": a local reminder the phone schedules itself, tapping opens the Today page
    case 'daily':
      return { to: 'today' };
    case 'login_notice':
      return { to: 'login_notice' };
    default:
      return null;
  }
}

/** The row at the top of "Me": appears when system notifications are off. Not shown when push is unsupported (native module not installed). */
export function showNotifyRow(status: NotifStatus | null): boolean {
  return status === 'denied' || status === 'undetermined';
}

/** One entry in the notification center (native getDelivered). */
export type Delivered = { id: string; at: number; pp: { kind?: string; task_id?: string } | null };
/** The current state of the task used for the check (looked up in the merged ledger by the original id on the computer; the id carries the device id, so several computers do not collide). */
export type TaskNow = { busy: boolean; lastActivity: number; openedAt: number };

/**
 * "Dismiss once done" (done anywhere counts as done, auto-dismissed): which entries in the notification center should be removed.
 * - needs you: nothing awaits you now;
 * - reminder (idle for a while): that task is gone, no longer working, or has had activity since the notification;
 * - result: that task is gone, you opened and looked at it after the notification, or it started working again;
 * the rest (quota, login notice, Today reminder) are left alone.
 */
export function settledNotifications(list: Delivered[], waiting: number, task: (rawId: string) => TaskNow | undefined): string[] {
  const out: string[] = [];
  for (const n of list) {
    const kind = n.pp?.kind;
    if (kind === 'need_you') {
      if (waiting === 0) out.push(n.id);
      continue;
    }
    if (kind !== 'reminder' && kind !== 'result') continue;
    const id = n.pp?.task_id;
    if (!id) continue;
    const t = task(id);
    if (!t) {
      out.push(n.id);
      continue;
    }
    if (kind === 'reminder' && (!t.busy || t.lastActivity > n.at)) out.push(n.id);
    if (kind === 'result' && (t.openedAt > n.at || t.busy)) out.push(n.id);
  }
  return out;
}