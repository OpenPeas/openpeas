// Before sending a video, compress it on the phone so the short side is 720 (720p, portrait 720x1280),
// then check it against the 100 MB and 180 second rules (blob.ts checkFile). The compression itself is native (iOS AVFoundation, Android Media3 Transformer, src/sync/videoNative.ts).
// Pure logic, tested in Node: the compression function is supplied by the caller.
import { checkFile, MAX_VIDEO_S, type FileCheck } from './blob.ts';
import type { Picked } from './upload.ts';

export const SHORT_SIDE = 720;

export function needsCompress(width: number, height: number): boolean {
  return Math.min(width, height) > SHORT_SIDE;
}

/** The compressed file; null means no compression needed (the short side is already no more than 720). */
export type Compressed = { path: string; size: number; durationS?: number } | null;
export type Compressor = (localPath: string) => Promise<Compressed>;

export type Prepared = { ok: true; file: Picked; compressed: boolean } | { ok: false; reason: Exclude<FileCheck, { ok: true }>['reason'] };

const localPath = (uri: string) => decodeURIComponent(uri.replace(/^file:\/\//, ''));
const mp4Name = (name: string) => `${name.replace(/\.[^./]+$/, '')}.mp4`;

export async function prepareVideo(f: Picked, compress: Compressor): Promise<Prepared> {
  if (f.kind !== 'video') return { ok: true, file: f, compressed: false };
  // too long ones are not compressed, just refused (saves power and time)
  if (f.durationS !== undefined && f.durationS > MAX_VIDEO_S) return { ok: false, reason: 'too_long' };
  let out: Picked = f;
  let compressed = false;
  try {
    const c = await compress(localPath(f.uri));
    if (c) {
      out = { ...f, uri: `file://${c.path}`, size: c.size, mime: 'video/mp4', name: mp4Name(f.name), durationS: f.durationS ?? c.durationS };
      compressed = true;
    }
  } catch {
    // compression failed (encoder not supported, etc.): if the original is within the limit send it as is; if over, the check below refuses as usual
  }
  const check = checkFile(out.size, 'video', out.durationS);
  return check.ok ? { ok: true, file: out, compressed } : { ok: false, reason: check.reason };
}
