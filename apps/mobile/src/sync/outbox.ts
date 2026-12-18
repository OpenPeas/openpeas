// What this phone itself sent (messages and files) is kept until the computer's copy arrives: before, it lived only in the conversation page,
// and after leaving the page or the app going to background and back it was gone, reappearing only when the computer pushed the conversation over, which looked as if the line had vanished.
// Recorded in the sync layer (not tied to the page), and replaced with the computer's copy only once it has arrived and been drawn.
// The replacement judgment (echoes / stillMine) is a pure function, tested in Node; storage and subscription are for the UI.
import { useSyncExternalStore } from 'react';
import type { DetailMessage } from './ledger.ts';
import type { SendStatus } from './core.ts';
import type { SendPhase } from './sendPhase.ts';

/** A file that was sent: pictures have a local address (a just-sent one uses the local picture, with no wait for the computer's preview; once the computer's copy arrives the copy stored by sentPics is used) */
export type SentFile = { name: string; mime: string; kind: 'image' | 'video' | 'file'; uri?: string; size?: number };

/** A line that was sent. msgId is the message id (null if not sent); at is the time the phone sent it (ms); file is a file sent with "+" (task.file) */
export type Outgoing = {
  msgId: string | null;
  text: string;
  at: number;
  file?: SentFile;
  resume?: boolean;
  /** The picture is still uploading (it appears in the conversation as soon as send is tapped, and the computer is told after the upload finishes); 'failed' if it cannot upload */
  uploading?: true | 'failed';
  /** The first line of a new task and the pictures it carries: the computer has already opened the task with it, which counts as handed in; replaced when the window's copy arrives */
  opened?: true;
  /** Pictures sent together with a line: the computer waits for the pictures to all arrive and hands them in merged with that line as one message, the pictures in that line's images */
  withSay?: true;
  /** Typed text used as a card's answer: the bottom of the conversation page does not draw "running" early because of it */
  answer?: true;
  /** The command run by tapping "Run" in a reply: text is "! command", the same as the line the computer records into the conversation */
  run?: string;
};

/** The range in which the computer's recorded line matches the phone's sent time: one minute either way (the same phone's clock; sent_at is the time inside the phone's envelope) */
const NEAR_MS = 60_000;

/** Which file the computer's line is from: a new computer carries file; an old computer only has the English line handed to Claude, from which the file name is recognized. */
export function fileOfMessage(m: Pick<DetailMessage, 'text'> & { file?: { name: string; mime?: string } | null }): { name: string; mime?: string } | null {
  if (m.file && typeof m.file.name === 'string') return { name: m.file.name, ...(m.file.mime ? { mime: m.file.mime } : {}) };
  // When the computer saves a same-named file it appends " (2)", and the name contains spaces: first match the whole line as "path (type, size)", and only if that fails use the old way
  const x = /^I sent a file from my phone: (.+?) \(([\w.+-]+\/[\w.+-]+), [^)]*\)/.exec(m.text ?? '') ?? /^I sent a file from my phone: (\S+?)(?: \(([^,)]+)[,)]|\s|$)/.exec(m.text ?? '');
  if (!x) return null;
  const name = x[1].split('/').pop() ?? x[1];
  return { name, ...(x[2] && x[2].includes('/') ? { mime: x[2] } : {}) };
}

/** When the computer saves a same-named file it appends " (2)": photo (13).jpg is also photo.jpg */
export const bare = (n: string) => n.toLowerCase().replace(/ \(\d+\)(\.[^./]*)?$/, '$1');

/** Whether file names match: the computer may have saved it under another name (a prefix added, " (2)" added, extension case changed); if recognizable it counts */
export function sameFile(a: string, b: string): boolean {
  const x = bare(a);
  const y = bare(b);
  return x === y || x.endsWith(y) || y.endsWith(x);
}

/** Pictures sent together with a line: that line is sent at the moment "send" is tapped, within a few seconds either way (the same phone's clock) */
const WITH_SAY_MS = 10_000;

/**
 * Whether this line the computer pushed back is the one this phone sent: the same text (for files, the same file name) and a matching sent time.
 * A file comes back in three shapes: a separate "sent a file" entry; carried by a new task's first line (images); sent together with a line and merged by the computer into one (images).
 */
export function echoes(m: DetailMessage, x: Outgoing): boolean {
  if (m.who !== 'you' || m.via === 'pc') return false;
  const sent = Date.parse((m as { sent_at?: string }).sent_at ?? m.at);
  if (Number.isFinite(sent) && sent < x.at - NEAR_MS) return false;
  if (x.file) {
    // Still uploading or failed to upload: the computer's entry cannot be it (two iPhone photos sent in a row are both photo.jpg, the first comes back as photo (12).jpg,
    // and the second, still uploading, would be treated as handed in and removed 5 seconds later, invisible in the conversation and in the small bar, and a failed upload would have no "send again")
    if (x.uploading) return false;
    const f = fileOfMessage(m as DetailMessage & { file?: { name: string; size?: number } });
    // Both sides know the size: it must be the same size (two same-named pictures almost never have the same size)
    const size = (m as { file?: { size?: number } | null }).file?.size;
    if (f && size !== undefined && x.file.size !== undefined && size !== x.file.size) return false;
    // When the computer saves a same-named file as photo (13).jpg: matching by the original name used to fail and the local one was always treated as not handed in, so the strip above the compose box kept saying "wait for it to finish this round then hand it over",
    // and one extra picture was drawn at the bottom of the conversation
    if (f) return sameFile(f.name, x.file.name);
    // The pictures a new task carries arrive with the first line: the computer puts the pictures in that line's images. The same goes for pictures sent together with a line (the computer waits for all pictures and merges into one:
    // before, only a new task's were recognized, and the one sent together was always treated as not handed in). Other pictures are not recognized this way: a picture sent on its own normally has to wait for the computer's "sent a file" message
    // (when the window was busy and two more pictures were sent, not one showed in the UI: iPhone names every picture photo.jpg, and the photo.jpg carried by the earlier line
    // was taken as this one already arrived, so this local one was removed)
    if (x.withSay && Number.isFinite(sent) && Math.abs(sent - x.at) > WITH_SAY_MS) return false;
    return (!!x.opened || !!x.withSay) && !!m.images?.some((im) => !!im.name && sameFile(im.name, x.file!.name));
  }
  return m.text === x.text;
}

/**
 * The entries that still need a local bubble drawn: those whose computer copy has not been drawn yet (messages must be the same copy as the conversation list draws, otherwise at the moment of replacement neither side draws).
 * One computer message accounts for one line of text and one picture each (text and two pictures sent together merged by the computer into one: all three local entries count as handed in).
 */
export function stillMine(mine: Outgoing[], messages: DetailMessage[]): Outgoing[] {
  const usedText = new Set<number>();
  const usedPics = new Map<number, number>();
  return mine.filter((x) => {
    const i = messages.findIndex((m, j) => {
      if (!echoes(m, x)) return false;
      if (!x.file || fileOfMessage(m as DetailMessage & { file?: { name: string } })) return !usedText.has(j);
      return (usedPics.get(j) ?? 0) < (("images" in m && m.images?.length) || 0);
    });
    if (i < 0) return true;
    if (!x.file || fileOfMessage(messages[i] as DetailMessage & { file?: { name: string } })) usedText.add(i);
    else usedPics.set(i, (usedPics.get(i) ?? 0) + 1);
    return false;
  });
}

/**
 * What to write under the line you sent:
 * sending being sent (spinner); slow no acknowledgement after 5 seconds, still sending (spinner, not red); failed connection dropped or no acknowledgement after 30 seconds, not delivered (red, can resend); queued computer offline, waiting for it to come online;
 * fetching file: the computer received it and is fetching; waiting the computer received it and is waiting for the window to finish this round (no spinner); delivered handed in to the window (file: the computer has it and told the window);
 * rejected the computer said it did not work; expired timed out; stopped you tapped stop while the computer was waking the window, this line was not handed in (not counted as an error).
 */
export type SayState = 'sending' | 'slow' | 'failed' | 'queued' | 'fetching' | 'waiting' | 'delivered' | 'rejected' | 'expired' | 'stopped';
export function sayState(st: SendStatus | undefined, phase: SendPhase | null, file: boolean): SayState {
  const outcome = st?.kind === 'done' ? st.result.outcome : undefined;
  // Typed text used as a card's answer: the computer replies with the answer-card kind applied, which also counts as handed in
  if (outcome === (file ? 'saved' : 'delivered') || (!file && outcome === 'applied')) return 'delivered';
  if (outcome === 'queued') return 'waiting';
  if (outcome === 'stopped') return 'stopped';
  if (outcome) return 'rejected';
  if (st?.kind === 'acked') return file ? 'fetching' : 'waiting';
  if (phase === 'expired' || st?.kind === 'expired') return 'expired';
  if (phase === 'failed') return 'failed';
  if (phase === 'queued') return 'queued';
  if (phase === 'slow') return 'slow';
  return 'sending';
}

// ---------- Storage (only in this phone's memory; after the app is killed by the system, unconfirmed messages are sent on by the sync core, and the computer's copy is still visible once it arrives) ----------

const byTask = new Map<string, Outgoing[]>();
/**
 * Who stores the pictures that were sent (sentPics.ts, kept on the phone for 30 days, recognized by each picture's own id).
 * Here they used to be remembered in memory by file name; iPhone names every one photo.jpg, so several sent in a row could not be told apart and were forgotten on restart.
 */
type PicKeeper = {
  keep: (task: string, o: { at: number; name: string; mime: string; size?: number; uri?: string; opened?: true; sentAt?: number }) => void;
  sent: (task: string, at: number, when: number) => void;
};
let keeper: PicKeeper | null = null;
export function setPicKeeper(k: PicKeeper | null) {
  keeper = k;
}
const listeners = new Set<() => void>();
const EMPTY: Outgoing[] = [];
/** Ones older than a day are not kept (a result was due long ago) */
const KEEP_MS = 24 * 3600_000;

function emit() {
  listeners.forEach((l) => l());
}

export const outbox = {
  add(taskQid: string, o: Outgoing) {
    const now = Date.now();
    const list = (byTask.get(taskQid) ?? []).filter((x) => now - x.at < KEEP_MS);
    byTask.set(taskQid, [...list, o]);
    const f = o.file;
    // Added only after the upload finished (already has a message id): this moment is the time the computer was told; a new task's pictures are counted separately (they arrive with the first line, or after the upload finishes)
    if (f?.kind === 'image' && f.uri) keeper?.keep(taskQid, { at: o.at, name: f.name, mime: f.mime, uri: f.uri, ...(f.size !== undefined ? { size: f.size } : {}), ...(o.opened ? { opened: true as const } : o.msgId ? { sentAt: o.at } : {}) });
    emit();
  },
  /** Change one (matched by sent time): once the picture finishes uploading swap in the message id, or record that it could not upload */
  patch(taskQid: string, at: number, p: Partial<Outgoing>) {
    const list = byTask.get(taskQid);
    if (!list) return;
    byTask.set(taskQid, list.map((o) => (o.at === at ? { ...o, ...p } : o)));
    if (p.msgId) keeper?.sent(taskQid, at, Date.now());
    emit();
  },
  list(taskQid: string): Outgoing[] {
    return byTask.get(taskQid) ?? EMPTY;
  },
  /** The computer's copy has been drawn and the green check has shown too: remove it */
  drop(taskQid: string, done: (o: Outgoing) => boolean) {
    const list = byTask.get(taskQid);
    if (!list) return;
    const next = list.filter((o) => !done(o));
    if (next.length === list.length) return;
    if (next.length) byTask.set(taskQid, next);
    else byTask.delete(taskQid);
    emit();
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
};

/** For the conversation page: the lines of this task sent by this phone and still kept. */
export function useOutbox(taskQid: string): Outgoing[] {
  return useSyncExternalStore(outbox.subscribe, () => outbox.list(taskQid));
}
