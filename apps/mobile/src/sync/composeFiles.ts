// Images and files on the conversation page's compose box: once chosen they upload in the background first, with a small chip on the compose box;
// on tapping "Send" they and the text appear in the conversation right away, and the PC is told only once the upload finishes (task.file). The upload state is kept here and not tied to the page, so leaving the page still finishes the upload and the delivery.
import { prepareVideo, type Compressor } from './video.ts';
import { announceFile, uploadBlob, type FileTarget, type Picked, type UploadFail, type Uploaded } from './upload.ts';
import { outbox } from './outbox.ts';
import type { SyncCore } from './core.ts';
import type { UploadIO } from './upload.ts';

export type Track = { f: Picked; done: number; total: number; result?: { ok: true; up: Uploaded; f: Picked } | { ok: false; reason: UploadFail } };
type Run = { track: Track; promise: Promise<Track['result']>; listeners: Set<() => void> };

const runs = new Map<string, Run>();

/** Start uploading as soon as one is chosen (a video is compressed first, same as the original "+" flow). Choosing the same one again does not upload twice. */
export function startUpload(f: Picked, io: (f: Picked) => UploadIO, compress?: Compressor): Run {
  const had = runs.get(f.uri);
  if (had) return had;
  const track: Track = { f, done: 0, total: 1 };
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());
  const promise = (async (): Promise<Track['result']> => {
    let file = f;
    if (f.kind === 'video' && compress) {
      const v = await prepareVideo(f, compress);
      if (!v.ok) return (track.result = { ok: false, reason: 'upload_failed' });
      file = v.file;
    }
    const r = await uploadBlob(file, io(file), (p) => {
      track.done = p.done;
      track.total = p.total;
      emit();
    });
    track.result = r.ok ? { ok: true, up: r.up, f: file } : r;
    emit();
    return track.result;
  })();
  const run = { track, promise, listeners };
  runs.set(f.uri, run);
  return run;
}

/** This one was removed from the compose box: it is no longer wanted (chunks already uploaded are deleted by the server itself after 24 hours). */
export function dropUpload(uri: string): void {
  runs.delete(uri);
}

/**
 * On tapping "Send": this one appears at once as a message in the conversation (a thin ring on the image while uploading), and is handed to the PC when the upload finishes; if it cannot upload it turns red and can be sent again.
 * taskQid is the conversation page's id, target is the id on the PC.
 */
export function sendPicked(taskQid: string, core: SyncCore | null, target: FileTarget, f: Picked, io: (f: Picked) => UploadIO, at: number, compress?: Compressor): void {
  const run = startUpload(f, io, compress);
  // Sent together with a sentence: the PC composes one delivery, the image is in that sentence's images, and this is how it knows it was delivered
  const withSay = typeof target === 'object' && 'say_msg_id' in target;
  outbox.add(taskQid, { msgId: null, text: '', at, file: { name: f.name, mime: f.mime, kind: f.kind, uri: f.uri, size: f.size }, uploading: true, ...(withSay ? { withSay: true as const } : {}) });
  void run.promise.then((r) => {
    runs.delete(f.uri);
    if (!r?.ok || !core) {
      // Sent together with a sentence: tell the PC this one is not coming, so that sentence need not wait
      if (core && typeof target === 'object' && 'say_msg_id' in target) core.request('task.file.skip', { say_msg_id: target.say_msg_id, file_id: target.file_id });
      return outbox.patch(taskQid, at, { uploading: 'failed' });
    }
    // For a compressed video what is handed to the PC is the compressed name and size: update this local one too, otherwise "same size" cannot recognize it as delivered
    outbox.patch(taskQid, at, { msgId: announceFile(core, target, r.f, r.up), uploading: undefined, file: { name: r.f.name, mime: r.f.mime, kind: f.kind, uri: f.uri, size: r.f.size } });
  });
}

/** Used on the compose box chip: how many chunks were uploaded, and whether it is done. */
export function trackOf(uri: string): Track | undefined {
  return runs.get(uri)?.track;
}
export function onTrack(uri: string, l: () => void): () => void {
  const r = runs.get(uri);
  if (!r) return () => {};
  r.listeners.add(l);
  return () => void r.listeners.delete(l);
}
