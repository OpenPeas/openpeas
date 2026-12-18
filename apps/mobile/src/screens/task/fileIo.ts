// Read a file to send from the phone and upload it to the account service for staging: shared by the "+" on the conversation page and files attached to a new task.
import { read } from '@dr.pogodin/react-native-fs';
import { b64decode } from '../../sync/wire.ts';
import { SLICE } from '../../sync/blob.ts';
import { uploadBlobPart } from '../../pairing/store.ts';
import type { Picked, UploadIO } from '../../sync/upload.ts';

export const localPath = (uri: string) => decodeURIComponent(uri.replace(/^file:\/\//, ''));

/** Read in small chunks: reading a 1 MB block at once would stall the phone just converting it to bytes. */
export async function readSlices(path: string, offset: number, length: number): Promise<Uint8Array> {
  const out = new Uint8Array(length);
  let n = 0;
  while (n < length) {
    const b = b64decode(await read(path, Math.min(SLICE, length - n), offset + n, 'base64'));
    if (!b.length) break; // file shorter than stated: give as much as there is
    out.set(b, n);
    n += b.length;
  }
  return out.subarray(0, n);
}

/** How to read this file and where to upload it */
export const fileIo = (f: Picked): UploadIO => ({ read: (offset, length) => readSlices(localPath(f.uri), offset, length), put: uploadBlobPart });
