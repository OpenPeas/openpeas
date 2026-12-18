// Pure logic of sending voice: countdown, duration format, how transcribed text is joined, error reasons; how earlier recordings are matched, deletion after a full 30 days.
// Does not touch React Native; node --test tests it directly (model.test.ts).

/** At most 120 seconds at a time */
export const MAX_MS = 120_000;
/** Countdown "You can speak for {N} more seconds" starts at 110 seconds */
export const COUNTDOWN_FROM_MS = 110_000;
/** A recording under 1 second counts as too short */
export const MIN_MS = 1_000;
/** A recording stays on the phone for 30 days */
export const KEEP_MS = 30 * 24 * 3600_000;
/** The phone waits for the recognition result for at most 75 seconds */
export const TRANSCRIBE_TIMEOUT_MS = 75_000;
/** The small cards "Speaking time too short" and "Nothing heard" stay for 1.5 seconds */
export const TOAST_MS = 1_500;

/** How many more seconds can be spoken; no countdown before 110 seconds, returns null. */
export function secondsLeft(ms: number): number | null {
  if (ms < COUNTDOWN_FROM_MS) return null;
  return Math.max(0, Math.ceil((MAX_MS - ms) / 1000));
}

/** Duration format 0:08, 1:52. */
export function fmtDur(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Transcribed text is joined after what is already written: Chinese joins directly, English words get one space between them, and if the original ended with a line break it starts on a new line. */
export function joinSaid(cur: string, said: string): string {
  if (!cur.trim()) return said;
  return /[\w.,!?;:)]$/.test(cur) && /^\w/.test(said) ? `${cur} ${said}` : cur + said;
}

/** The bars of the playback row in a bubble: a fixed set of heights per recording (computed from the id, not changing with playback). */
export function staticBars(seed: string, count = 16): number[] {
  const base = [8, 14, 22, 12, 26, 18, 10, 24, 16, 28, 12, 20, 9, 22, 14, 8];
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  const shift = h % base.length;
  return Array.from({ length: count }, (_, i) => base[(i + shift) % base.length]);
}

// ---------- One recording ----------

export type ClipStatus = 'transcribing' | 'failed' | 'ready' | 'sent';
export type Clip = {
  id: string;
  /** Which task it is sent to (the merged id in task details). */
  task: string;
  /** The order spoken (increasing within one task); sent in this order. */
  seq: number;
  /** The recording file (the app's own directory, not in system backup). */
  path: string;
  durationMs: number;
  createdAt: number;
  status: ClipStatus;
  text?: string;
  /** Reason for a failed transcription (the result of errorReason). */
  error?: ErrorReason;
  /** The id of the message after it is sent (check whether it arrived the same way as typing). */
  msgId?: string | null;
  sentAt?: number;
};

/**
 * Which items should be sent now (in the order spoken): within one task, if an earlier one is still transcribing, stop and wait;
 * a failed one does not block the following ones (the failure card stays, and the user decides whether to transcribe again or delete).
 */
export function readyToSend(clips: Clip[], task: string): Clip[] {
  const mine = clips.filter((c) => c.task === task).sort((a, b) => a.seq - b.seq);
  const out: Clip[] = [];
  for (const c of mine) {
    if (c.status === 'transcribing') break;
    if (c.status === 'ready') out.push(c);
  }
  return out;
}

/** The sequence number of the next item. */
export function nextSeq(clips: Clip[], task: string): number {
  return clips.filter((c) => c.task === task).reduce((m, c) => Math.max(m, c.seq), 0) + 1;
}

/** Those kept a full 30 days (counted from the recording time). */
export function expired(clips: Clip[], now: number): Clip[] {
  return clips.filter((c) => now - c.createdAt >= KEEP_MS);
}

/**
 * Which sentence in the conversation the computer pushes back is a voice message sent from this phone: same task, same text, within 2 minutes before or after sending (the recording exists only on this phone; other phones and computers have no playback row).
 */
export function clipForMessage(clips: Clip[], task: string, text: string, atMs: number): Clip | undefined {
  return clips.find((c) => c.task === task && c.status === 'sent' && c.text === text && Math.abs((c.sentAt ?? c.createdAt) - atMs) <= 120_000);
}

// ---------- Errors ----------

export type ErrorReason = { key: 'network' | 'timeout' | 'busy' | 'service' | 'off' | 'bad'; n?: number };

/** Recognition error -> the reason shown (VO11 "Could not transcribe: {reason}"). status 0 is offline. */
export function errorReason(e: { status?: number; code?: string; retryAfterSec?: number; timeout?: boolean }): ErrorReason {
  if (e.timeout) return { key: 'timeout' };
  if (!e.status) return { key: 'network' };
  if (e.status === 429) return { key: 'busy', n: Math.max(1, Math.ceil((e.retryAfterSec ?? 60) / 60)) };
  if (e.status === 404 || e.code === 'voice_off') return { key: 'off' };
  if (e.status === 400) return { key: 'bad' };
  return { key: 'service' };
}
