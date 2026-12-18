// Pictures the user sent are stored on this phone for 30 days: before, the sent copy lived only in memory and was matched by file name,
// and every iPhone picture is called photo.jpg, so two or more in a row could not be told apart and were forgotten on app restart; the conversation then used the small preview (blurry) sent back by the computer, and opening it asked the computer for the original --
// and the computer's copy is exactly the picture this phone uploaded. Now: at send time each picture gets its own id, the sent copy (long side 2000) is copied into a long-term place on the phone,
// and its name, size and send time are recorded; when the computer's entry is pushed back it is matched on these (not by file name), and both the picture in the conversation and the opened large picture use the local copy directly.
// Ones sent more than 30 days ago are deleted automatically, after which they are fetched from the computer as before.
// The matching rule (matchPics) and expiry (stale) are pure functions, tested in Node; file reading and writing is attached by sentPicsFs.ts (use), and nothing here touches RN.
import { useSyncExternalStore } from 'react';
import type { DetailMessage } from './ledger.ts';
import { fileOfMessage, sameFile, setPicKeeper } from './outbox.ts';

/** A picture that was sent */
export type SentPic = {
  /** The id given at send time, one per picture */
  id: string;
  /** Which task (the conversation page's id) */
  task: string;
  name: string;
  mime: string;
  /** The byte size of the sent copy (the entry the computer pushes back carries it too; a match means this is the picture) */
  size?: number;
  /** The time "send" was tapped (ms) */
  at: number;
  /** The time the upload finished and the computer was told (ms): the computer entry's sent_at is this moment */
  sentAt?: number;
  /** A picture carried by a new task: arrives together with the first line, in that line's images */
  opened?: true;
  /** Stored: the stored file name (not the whole path -- the iPhone app directory changes with every new app install) */
  file?: string;
  /** Before it is stored, the address of the original local copy (memory only, not written to the record) */
  src?: string;
};

export const KEEP_DAYS = 30;
const KEEP_MS = KEEP_DAYS * 24 * 3600_000;
/** The range within which the phone's clock and the time the computer recorded count as matching */
const NEAR_MS = 60_000;
/** Only the time of tapping send is known, not when the upload finished: the picture upload is counted as at most 30 minutes */
const LATE_MS = 30 * 60_000;

/** Sent more than 30 days ago: delete, after which it is fetched from the computer as before */
export function stale(p: Pick<SentPic, 'at'>, now: number): boolean {
  return now - p.at >= KEEP_MS;
}

/**
 * Which local pictures each of your lines in the conversation corresponds to: returns that message -> [{ name, id }] (in the order of the pictures in the message).
 * One picture matches only one entry; the name must match (a prefix added by the computer or " (2)" does not count), the size must be the same if both sides know it, and the time must match (within a minute either way when the finish time is known,
 * and within half an hour after when only the send-tap time is known); when more than one picture matches, take the closest in time.
 */
export function matchPics(messages: DetailMessage[], pics: SentPic[]): Map<DetailMessage, { name: string; id: string }[]> {
  const out = new Map<DetailMessage, { name: string; id: string }[]>();
  if (!pics.length) return out;
  const used = new Set<string>();
  for (const m of messages) {
    if (m.who !== 'you' || m.via === 'pc') continue;
    const sent = Date.parse((m as { sent_at?: string }).sent_at ?? m.at);
    const pick = (name: string, size: number | undefined): SentPic | undefined => {
      let best: SentPic | undefined;
      let gap = Infinity;
      for (const p of pics) {
        if (used.has(p.id) || !sameFile(p.name, name)) continue;
        if (size !== undefined && p.size !== undefined && size !== p.size) continue;
        let g = 0;
        if (Number.isFinite(sent)) {
          if (sent < p.at - NEAR_MS) continue;
          if (sent > (p.sentAt !== undefined ? p.sentAt + NEAR_MS : p.at + LATE_MS)) continue;
          g = Math.abs(sent - (p.sentAt ?? p.at));
        }
        if (g < gap) {
          gap = g;
          best = p;
        }
      }
      if (best) used.add(best.id);
      return best;
    };
    const got: { name: string; id: string }[] = [];
    const f = fileOfMessage(m as DetailMessage & { file?: { name: string; mime?: string } });
    if (f) {
      const p = pick(f.name, (m as { file?: { size?: number } }).file?.size);
      if (p) got.push({ name: f.name, id: p.id });
    } else {
      // The pictures a new task carries arrive together with the first line
      for (const im of m.images ?? []) {
        if (!im.name) continue;
        const p = pick(im.name, undefined);
        if (p) got.push({ name: im.name, id: p.id });
      }
    }
    if (got.length) out.set(m, got);
  }
  return out;
}

/**
 * Where a picture sent on its own (the computer's "sent a file" entry) is placed: one second after the moment "send" was tapped (text sent in the same tap is placed before it). The computer records the moment the picture finished uploading and the computer was told,
 * and uploading takes seconds to tens of seconds, during which the window has already done several steps this round, so the picture would be placed after those steps (it looks as if only one picture was sent,
 * and the second one is after this round's steps). Ones merged with text (images) are already at that line's position and do not move; ones later than the computer's record are not moved back.
 */
export function picPlaces(match: Map<DetailMessage, { name: string; id: string }[]>, pics: SentPic[]): Map<DetailMessage, number> {
  const out = new Map<DetailMessage, number>();
  for (const [m, list] of match) {
    if (!fileOfMessage(m as DetailMessage & { file?: { name: string; mime?: string } })) continue;
    const p = pics.find((q) => q.id === list[0]?.id);
    if (!p) continue;
    const own = Date.parse((m as { sent_at?: string }).sent_at ?? m.at);
    const at = p.at + 1000;
    if (!Number.isFinite(own) || at < own) out.set(m, at);
  }
  return out;
}

// ---------- Storage ----------

/** Reading and writing files (sentPicsFs.ts wires it up with RNFS; fakes in tests) */
export type PicIO = {
  /** The directory where pictures are stored (the whole path, computed afresh at every launch) */
  dir: () => string;
  mkdir: () => Promise<void>;
  readText: (path: string) => Promise<string | null>;
  writeText: (path: string, text: string) => Promise<void>;
  copy: (from: string, to: string) => Promise<void>;
  unlink: (path: string) => Promise<void>;
  /** Which files are in the directory (names only) */
  names: () => Promise<string[]>;
  now?: () => number;
  /** The id given at send time */
  newId: () => string;
};

const INDEX = 'index.json';
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/heic': 'heic' };

let io: PicIO | null = null;
let pics: SentPic[] = [];
let ready: Promise<void> = Promise.resolve();
const listeners = new Set<() => void>();
const byTask = new Map<string, SentPic[]>();
const EMPTY: SentPic[] = [];

function emit() {
  byTask.clear();
  listeners.forEach((l) => l());
}
const now = () => io?.now?.() ?? Date.now();
const pathOf = (name: string) => `${io!.dir()}/${name}`;

async function save(): Promise<void> {
  if (!io) return;
  const keep = pics.filter((p) => p.file).map(({ src: _src, ...p }) => p);
  await io.writeText(pathOf(INDEX), JSON.stringify(keep)).catch(() => {});
}

/** Read the records at launch: delete ones older than 30 days, and also delete pictures not in the records (killed halfway through saving) */
async function load(): Promise<void> {
  if (!io) return;
  await io.mkdir().catch(() => {});
  let disk: SentPic[] = [];
  try {
    const raw = await io.readText(pathOf(INDEX));
    const v = raw ? JSON.parse(raw) : [];
    if (Array.isArray(v)) disk = v.filter((p) => p && typeof p.id === 'string' && typeof p.task === 'string' && typeof p.file === 'string' && typeof p.at === 'number');
  } catch {
    disk = [];
  }
  const t = now();
  const live = disk.filter((p) => !stale(p, t));
  const known = new Set(pics.map((p) => p.id));
  pics = [...live.filter((p) => !known.has(p.id)), ...pics];
  const files = new Set(pics.map((p) => p.file).filter(Boolean));
  for (const n of await io.names().catch(() => [] as string[])) if (n !== INDEX && !files.has(n)) await io.unlink(pathOf(n)).catch(() => {});
  if (live.length !== disk.length) await save();
  emit();
}

export const sentPics = {
  /** Wired up at app launch (sentPicsFs.ts); reads the records and clears expired ones */
  use(x: PicIO): Promise<void> {
    io = x;
    ready = load();
    return ready;
  },
  /** A picture was sent: give it an id, use the original local copy first, and copy one to store at the same time */
  keep(task: string, o: { at: number; name: string; mime: string; size?: number; uri?: string; opened?: true; sentAt?: number }): void {
    if (!o.uri || !o.mime.startsWith('image/')) return;
    if (pics.some((p) => p.task === task && p.at === o.at)) return;
    const p: SentPic = { id: io?.newId() ?? `p${o.at}${Math.random().toString(16).slice(2, 10)}`, task, name: o.name, mime: o.mime, at: o.at, src: o.uri, ...(o.size !== undefined ? { size: o.size } : {}), ...(o.opened ? { opened: true as const } : {}), ...(o.sentAt !== undefined ? { sentAt: o.sentAt } : {}) };
    pics = [...pics, p];
    emit();
    const x = io;
    if (!x) return;
    void ready.then(async () => {
      const file = `${p.id}.${EXT[p.mime] ?? (/\.([a-z0-9]{2,5})$/i.exec(p.name)?.[1]?.toLowerCase() ?? 'jpg')}`;
      try {
        await x.copy(o.uri!.replace(/^file:\/\//, ''), pathOf(file));
      } catch {
        return; // Could not be stored: keep using the original local copy this time, and fetch from the computer after a restart
      }
      pics = pics.map((q) => (q.id === p.id ? { ...q, file } : q));
      await save();
      emit();
    });
  },
  /** Upload finished and the computer told: record this moment (the computer entry's sent_at) */
  sent(task: string, at: number, when: number): void {
    if (!pics.some((p) => p.task === task && p.at === at && p.sentAt === undefined)) return;
    pics = pics.map((p) => (p.task === task && p.at === at ? { ...p, sentAt: when } : p));
    void ready.then(save);
    emit();
  },
  list(task: string): SentPic[] {
    let l = byTask.get(task);
    if (!l) {
      const t = now();
      l = pics.filter((p) => p.task === task && !stale(p, t));
      byTask.set(task, l.length ? l : EMPTY);
    }
    return l.length ? l : EMPTY;
  },
  /** The address that can go straight into <Image>: use the stored one if stored, else the original local copy */
  uri(p: SentPic): string | undefined {
    return p.file && io ? `file://${pathOf(p.file)}` : p.src;
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  /** Sign-out: also clear what is remembered in memory (files are deleted by sentPicsFs.ts) */
  forget() {
    pics = [];
    emit();
  },
  /** For tests: clear everything */
  reset() {
    io = null;
    pics = [];
    ready = Promise.resolve();
    emit();
  },
};

/** For the conversation page: the pictures this phone sent for this task (within 30 days) */
export function useSentPics(task: string): SentPic[] {
  return useSyncExternalStore(sentPics.subscribe, () => sentPics.list(task));
}

// As soon as a sent picture goes into "what I sent", it is handed to this to store
setPicKeeper(sentPics);
