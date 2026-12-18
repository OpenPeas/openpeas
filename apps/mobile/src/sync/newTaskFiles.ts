// A new task sends pictures and files along: previously the phone sent them separately after the task had started, when the computer did not yet know the task's folder,
// so it put the pictures in the project's main folder without telling the window, and Claude said it could not see them. Now task.new first lists the files to bring (file_id, name, type, size),
// then they are uploaded one by one using the chunked encrypted upload, each task.file carrying new_msg_id (the id of that task.new) and file_id in place of task_id.
// The computer opens the window only once everything has arrived, with the paths appended after the first message; after 60 seconds without all of them it opens anyway, and the one on the phone is marked "not delivered".
// How the state is computed is a pure function (fileStates), tested in Node; the real sending is sync.newTaskWithFiles in store.ts.
import type { SendStatus } from './core.ts';
import type { Picked } from './upload.ts';

/** The longest the computer waits for files, after which it opens anyway */
export const FILES_WAIT_MS = 60_000;

export type NewFile = { file_id: string; picked: Picked };
/** One item listed in task.new */
export type FileEntry = { file_id: string; name: string; mime: string; size: number };

export const fileEntries = (files: NewFile[]): FileEntry[] => files.map((f) => ({ file_id: f.file_id, name: f.picked.name, mime: f.picked.mime, size: f.picked.size }));

/** Where one file is: uploading; uploaded (the computer acknowledged task.file); not delivered (the upload failed, the computer said it did not receive properly, or 60 seconds passed without all arriving and the computer no longer waits for it) */
export type FileState = 'sending' | 'sent' | 'missing';

/** The record of one file along the way: msgId is the task.file sent after the upload finishes; failed means it did not upload (unreadable, chunk upload failed, too large) */
export type FileTrack = { file_id: string; msgId?: string | null; failed?: boolean };

export function fileState(tr: FileTrack, st: SendStatus | undefined, startedAt: number, now: number): FileState {
  if (tr.failed) return 'missing';
  if (st?.kind === 'acked') return 'sent';
  if (st?.kind === 'done') return st.result.outcome === 'saved' || st.result.outcome === 'queued' ? 'sent' : 'missing';
  if (st?.kind === 'expired') return 'missing';
  return startedAt > 0 && now - startedAt >= FILES_WAIT_MS ? 'missing' : 'sending';
}
