// Phone sending files: read a 1 MB block, encrypt it, upload it to the account service, and send task.file when done.
// Reading files and uploading blocks are supplied by the caller (the app uses react-native-fs and device-signed requests, tests use memory); this does not touch native modules.
import { b64encode } from './wire.ts';
import { PART_SIZE, SLICE, checkFile, hasher, newBlobId, newFileKey, partCount, sealBlobPartGently, type FileCheck } from './blob.ts';
import type { SyncCore } from './core.ts';

export type Picked = { uri: string; name: string; size: number; mime: string; kind: 'image' | 'video' | 'file'; durationS?: number };

export type UploadIO = {
  read: (offset: number, length: number) => Promise<Uint8Array>;
  put: (blobId: string, index: number, dataB64: string) => Promise<void>;
};

/** After computing a stretch, pause to let taps be handled */
const rest = () => new Promise<void>((r) => setTimeout(() => r(), 0));

async function b64Gently(b: Uint8Array): Promise<string> {
  const out: string[] = [];
  for (let at = 0; at < b.length; at += SLICE) {
    if (at) await rest();
    out.push(b64encode(b.subarray(at, at + SLICE)));
  }
  return out.join('');
}

export type UploadProgress = { done: number; total: number };

/**
 * Who it is for: a task that is already open (task_id), or a new task not yet started (new_msg_id is the id of that task.new, file_id matches a file listed in task.new;
 * the computer opens the window only after receiving all of them).
 */
/** Where to hand it: a task id; the first message of a new task (new_msg_id); or the message sent together (say_msg_id, the text waits for the images to be complete and is handed over as one) */
export type FileTarget = string | { new_msg_id: string; file_id: string } | { task_id: string; say_msg_id: string; file_id: string };

/** First check whether it can be sent (over 100 MB, or video over 180 seconds, is refused at once), then upload block by block; task.file is sent only after everything is uploaded, returning that message's id. */
/** One that is uploaded but not yet told to the computer (once images are selected they upload in the background first, and the computer is told only when "Send" is tapped). */
export type Uploaded = { blobId: string; key: Uint8Array; parts: number; sha256: string };
export type UploadFail = Exclude<FileCheck, { ok: true }>['reason'] | 'upload_failed' | 'cancelled';

/** At most how many blocks are in flight at once (it used to wait for each block to finish before the next) */
const IN_FLIGHT = 3;

/** Only upload, do not tell the computer: reading, computing the checksum and encrypting go one block after another, while the blocks being put on the server go at the same time; a failed block retries itself twice. */
export async function uploadBlob(f: Picked, io: UploadIO, onProgress?: (p: UploadProgress) => void, signal?: AbortSignal): Promise<{ ok: true; up: Uploaded } | { ok: false; reason: UploadFail }> {
  const check = checkFile(f.size, f.kind, f.durationS);
  if (!check.ok) return { ok: false, reason: check.reason };
  const key = newFileKey();
  const blobId = newBlobId();
  const parts = partCount(f.size);
  const h = hasher();
  let done = 0;
  let failed = false;
  const flying = new Set<Promise<void>>();
  const put = async (i: number, sealed: string) => {
    for (let tries = 0; ; ) {
      try {
        await io.put(blobId, i, sealed);
        break;
      } catch {
        tries += 1;
        if (tries >= 3) {
          failed = true;
          return;
        }
        await new Promise<void>((r) => setTimeout(() => r(), 1000 * tries));
      }
    }
    done += 1;
    onProgress?.({ done, total: parts });
  };
  for (let i = 0; i < parts; i++) {
    // the user tapped "Stop": no further block is uploaded and the computer is not notified; blocks already uploaded are deleted by the server after 24 hours
    if (signal?.aborted) return { ok: false, reason: 'cancelled' };
    if (failed) return { ok: false, reason: 'upload_failed' };
    const plain = await io.read(i * PART_SIZE, Math.min(PART_SIZE, f.size - i * PART_SIZE));
    await h.updateGently(plain, rest);
    const sealed = await b64Gently(await sealBlobPartGently(key, blobId, i, plain, rest));
    const p = put(i, sealed).finally(() => flying.delete(p));
    flying.add(p);
    if (flying.size >= IN_FLIGHT) await Promise.race(flying);
  }
  await Promise.all(flying);
  if (failed) return { ok: false, reason: 'upload_failed' };
  if (signal?.aborted) return { ok: false, reason: 'cancelled' };
  return { ok: true, up: { blobId, key, parts, sha256: h.hex() } };
}

/** Hand the uploaded copy to the computer (task.file): the computer fetches it, puts it in the project, and tells the window. */
export function announceFile(core: SyncCore, taskId: FileTarget, f: Picked, up: Uploaded): string {
  return core.request(
    'task.file',
    { ...(typeof taskId === 'string' ? { task_id: taskId } : taskId), blob_id: up.blobId, name: f.name, size: f.size, mime: f.mime, parts: up.parts, sha256: up.sha256, key: b64encode(up.key), kind: f.kind, ...(f.durationS !== undefined ? { duration_s: Math.round(f.durationS) } : {}) },
    24 * 3600_000,
  );
}

export async function uploadFile(
  core: SyncCore,
  taskId: FileTarget,
  f: Picked,
  io: UploadIO,
  onProgress?: (p: UploadProgress) => void,
  signal?: AbortSignal,
): Promise<{ ok: true; msgId: string } | { ok: false; reason: UploadFail }> {
  const r = await uploadBlob(f, io, onProgress, signal);
  if (!r.ok) return r;
  return { ok: true, msgId: announceFile(core, taskId, f, r.up) };
}
