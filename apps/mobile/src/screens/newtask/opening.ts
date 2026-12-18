// A new task that is opening ("happy submit", does not wait for the computer to finish opening before going in): tapping "Send" shows a green check at once, a haptic buzz, and goes straight to this task's conversation page,
// where your message and images are already shown, with a line below "The computer is opening this task"; when the computer has opened it, it joins seamlessly into the real conversation.
// Here every one is recorded by local id: project, message, images, id of the sent message, how far each image has uploaded; video compression, sending task.new and uploading images all happen here, not depending on the writing page staying open.
// If the computer replies it cannot open: when the writing page draft is still empty, put the text and images back into the draft, and the next new task continues from it.
// Only uses the sending paths the sync layer already has (sync.newTask / newTaskWithFiles / resendNow, Today's act), and does not change the sync core, encryption, relay or protocol (communication must not break).
import { useSyncExternalStore } from 'react';
import { onSyncChange, sync, syncSnapshot } from '../../sync/store.ts';
import type { FileTrack, NewFile } from '../../sync/newTaskFiles.ts';
import { outbox } from '../../sync/outbox.ts';
import { uploadFile, type Picked } from '../../sync/upload.ts';
import { prepareVideo } from '../../sync/video.ts';
import { compressVideo } from '../../sync/videoNative';
import { fileIo } from '../task/fileIo.ts';
import { uuid4 } from '../../sync/wire.ts';
import { qid, splitQid } from '../../sync/multi.ts';
import { taskForRef } from '../today/model.ts';
import { keepDraft, keptDraft } from './draft.ts';
import { draftText, openedTaskId, type QueuedSay } from './openingModel.ts';

export type OpeningFail = { outcome: string; message?: string };

export type Opening = {
  key: string;
  /** Merged id of the project (to see whether that computer is online) */
  projectId: string;
  projectName: string;
  /** Opened inside a new folder: when it cannot open the draft does not record the project (the folder may not exist yet) */
  newFolder: boolean;
  text: string;
  files: Picked[];
  /** The time of the tap */
  at: number;
  /** Video is still compressing (the size can only be listed once compressed) */
  preparing: boolean;
  /** The task.new that was sent (daily.action when from Today); null when that computer is not connected */
  msgId: string | null;
  sentAt: number;
  tracks: FileTrack[];
  /** Came from Today's "Start": when it cannot open, going back to the writing page must carry it */
  daily?: { batch_id: string; item_id: string; stable_key: string };
  /** The computer opened it: the merged id of this task */
  taskId?: string;
  failed?: OpeningFail;
  /** Model and thinking depth chosen on the new-task page (none if not chosen): the bottom right of the conversation page shows it for now */
  model?: string;
  effort?: string;
  /** Messages written while the computer is still opening: kept on the phone first, sent in order once the task has an id */
  queued: QueuedSay[];
};

const all = new Map<string, Opening>();
const listeners = new Set<() => void>();
let watching = false;
/** Not kept an hour after opening (the page has long since become the real conversation) */
const KEEP_MS = 3_600_000;

function emit() {
  for (const l of listeners) l();
}
function put(key: string, patch: Partial<Opening>) {
  const was = all.get(key);
  if (!was) return;
  all.set(key, { ...was, ...patch });
  emit();
}

export function openingOf(key: string | undefined): Opening | undefined {
  return key ? all.get(key) : undefined;
}

export function useOpening(key: string | undefined): Opening | undefined {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => openingOf(key),
  );
}

export type OpenNew = {
  projectId: string;
  projectName: string;
  newFolder: boolean;
  text: string;
  files: Picked[];
  daily?: Opening['daily'];
  model?: string;
  effort?: string;
  /** Actually send: a new task with files gets the prepared files and a report as each image finishes uploading; ones from Today carry no files (images are uploaded one by one after opening) */
  send: (ready: NewFile[], onFile: (fileId: string, msgId: string | null) => void) => string | null;
};

/** Tapped "Send": record it first, return a local id at once (the page uses it to enter the conversation page), and do the sending in the background. */
export function openNew(p: OpenNew): string {
  const key = `n_${uuid4()}`;
  const now = Date.now();
  all.set(key, { key, projectId: p.projectId, projectName: p.projectName, newFolder: p.newFolder, text: p.text, files: p.files, at: now, preparing: !p.daily && p.files.length > 0, msgId: null, sentAt: now, tracks: [], queued: [], ...(p.daily ? { daily: p.daily } : {}), ...(p.model ? { model: p.model } : {}), ...(p.effort ? { effort: p.effort } : {}) });
  emit();
  watch();
  void sendIt(key, p);
  return key;
}

async function sendIt(key: string, p: OpenNew) {
  // From Today: daily.action carries no files, after opening the images are uploaded one by one to this task (as before)
  if (p.daily || !p.files.length) {
    put(key, { msgId: p.send([], () => {}), sentAt: Date.now() });
    return;
  }
  // Attached files are sent together with the first message: the video is compressed first (sizes must be listed), task.new lists the files, then they are uploaded one by one; the computer opens the window only after receiving them all
  const ready: NewFile[] = [];
  const order: FileTrack[] = [];
  for (const f of p.files) {
    const id = uuid4();
    const v = f.kind === 'video' ? await prepareVideo(f, compressVideo).catch(() => null) : { ok: true as const, file: f };
    if (v?.ok) ready.push({ file_id: id, picked: v.file });
    order.push(v?.ok ? { file_id: id } : { file_id: id, failed: true });
  }
  put(key, { preparing: false, tracks: order });
  const msgId = p.send(ready, (fileId, m) => {
    const o = all.get(key);
    if (o) put(key, { tracks: o.tracks.map((tk) => (tk.file_id === fileId ? { ...tk, msgId: m, failed: m === null } : tk)) });
  });
  put(key, { msgId, sentAt: Date.now() });
}

/** No acknowledgement in 30 seconds, or the line dropped: send the same one again, the computer opens it only once. */
export function resendOpening(key: string) {
  const o = all.get(key);
  if (!o?.msgId) return;
  if (sync.resendNow(o.msgId)) put(key, { sentAt: Date.now() });
}

/**
 * Another message written while the computer is still opening: record it on this one first, it appears in the conversation at once; once the task has an id send in order (check).
 * Already has an id, already known not to open, or this one no longer exists: not accepted, returns false, and the page sends it the usual way (or not at all).
 */
export function queueSay(key: string, text: string): boolean {
  const o = all.get(key);
  if (!o || o.taskId || o.failed) return false;
  put(key, { queued: [...o.queued, { text, at: Date.now() }] });
  return true;
}

/** "Go back and edit": put the text and images back into the writing page draft, this one is no longer kept. From Today no draft is recorded (the writing page reopens with the suggestion). The messages written in the meantime are appended. */
export function backToDraft(key: string) {
  const o = all.get(key);
  if (!o) return;
  if (!o.daily) keepDraft({ text: draftText(o.text, o.queued), projectId: o.newFolder ? undefined : o.projectId, files: o.files });
  all.delete(key);
  emit();
}

/** Ones where "Don't open" was tapped but the computer's reply has not arrived: the id of the sent message -> which computer it belongs to. When the reply arrives and it really opens, make it stop. */
const cancelled = new Map<string, { pc: string; at: number }>();

/**
 * Stop on the right tapped while still opening: this task is not opened, back to the writing page, text and images still there.
 * The computer may already have received it and be opening it: if there is a task id make it stop; if the id has not come back yet, remember it and make it stop when it does (check).
 * The phone cannot recall a message already sent, so a stopped task may be left on the computer.
 */
export function cancelOpening(key: string) {
  const o = all.get(key);
  if (!o) return;
  if (o.taskId) sync.stop(o.taskId);
  else if (o.msgId && !o.failed) cancelled.set(o.msgId, { pc: splitQid(o.projectId).pc, at: Date.now() });
  backToDraft(key);
  watch();
}

function watch() {
  if (watching) return;
  watching = true;
  onSyncChange(check);
}

/** The computer replied with a result: if opened, record the task id, record the message and images in this task's "Sent by me" (the real conversation page keeps drawing, swapped when the computer's copy arrives); if it cannot open, record the reason. */
function check() {
  const now = Date.now();
  // For ones where "Don't open" was tapped: if the computer replied that it opened, make that one stop
  for (const [msgId, c] of [...cancelled]) {
    const st = sync.statusOf(msgId);
    if (st?.kind === 'done') {
      cancelled.delete(msgId);
      const tid = st.result.outcome === 'started' && st.result.task_id ? (c.pc ? qid(c.pc, st.result.task_id) : st.result.task_id) : null;
      if (tid) sync.stop(tid);
    } else if (now - c.at > KEEP_MS) cancelled.delete(msgId);
  }
  for (const o of [...all.values()]) {
    if (now - o.at > KEEP_MS) {
      all.delete(o.key);
      continue;
    }
    if (o.failed || !o.msgId) continue;
    if (o.taskId) continue;
    const st = sync.statusOf(o.msgId);
    if (st?.kind !== 'done') continue;
    const r = st.result;
    const ok = r.outcome === 'started' || (!!o.daily && (r.outcome === 'applied' || r.outcome === 'already_applied'));
    if (!ok) {
      put(o.key, { failed: { outcome: r.outcome, ...(r.message ? { message: r.message } : {}) } });
      // Not lost even if the page is closed: put it back when the writing page draft is empty
      if (!o.daily && !keptDraft()) keepDraft({ text: o.text, projectId: o.newFolder ? undefined : o.projectId, files: o.files });
      continue;
    }
    // Today's result gives a window id, match it back by this computer's tasks (the task may only enter the ledger on the next sync)
    const pc = splitQid(o.projectId).pc;
    const pcTasks = (syncSnapshot().ledger?.tasks ?? []).filter((x) => splitQid(x.id).pc === pc);
    const id = openedTaskId(r, pc, (ref) => taskForRef(pcTasks, ref), qid);
    if (!id) continue;
    put(o.key, { taskId: id, queued: [] });
    if (o.daily) {
      if (o.files.length) void sendAfter(id, o.files);
    } else {
      // Each sent time is one millisecond apart: "Sent by me" identifies an entry by time (outbox.patch)
      outbox.add(id, { msgId: o.msgId, text: o.text, at: o.sentAt, opened: true });
      o.tracks.forEach((tk, i) => {
        const f = o.files[i];
        if (f && !tk.failed) outbox.add(id, { msgId: tk.msgId ?? null, text: f.name, at: o.sentAt + i + 1, file: { name: f.name, mime: f.mime, kind: f.kind, uri: f.uri, size: f.size }, opened: true });
      });
    }
    // Message written in the meantime: the task has an id now, send in the order written, one by one, through the same path as sending in the conversation page (recorded in "Sent by me", the bubble keeps drawing)
    for (const q of o.queued) outbox.add(id, { msgId: sync.say(id, q.text), text: q.text, at: q.at });
  }
}

async function sendAfter(taskQid: string, list: Picked[]) {
  const core = sync.coreOf(taskQid);
  if (!core) return;
  for (const f of list) {
    const r = await uploadFile(core, splitQid(taskQid).id, f, fileIo(f)).catch(() => null);
    if (r?.ok) outbox.add(taskQid, { msgId: r.msgId, text: f.name, at: Date.now(), file: { name: f.name, mime: f.mime, kind: f.kind, uri: f.uri, size: f.size } });
  }
}
