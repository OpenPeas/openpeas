// Opening a picture on the computer: full-screen viewing used to show the small preview (longest side 480), too blurry to read.
// On open, ask the computer for the original (task.image.request full); the computer puts it on the server in the same encrypted chunks as phone file sending and replies task.image (outcome blob);
// here the chunks are fetched, decrypted and verified, then stored in the phone cache, and the full-screen picture swaps seamlessly from preview to original. Ones already seen open without waiting; the cache keeps at most 120 MB, oldest cleared first.
import * as RNFS from '@dr.pogodin/react-native-fs';
import { hasher, openBlobPart } from './blob.ts';
import { b64decode, b64encode } from './wire.ts';
import { deleteBlob, downloadBlobPart } from '../pairing/store.ts';
import { emitFull as emit, fullImageState, setFullReceiver, setFullState, type FullBlob } from './fullImageState.ts';

export { fullImageState, fullMissing, markLoading, onFullImage } from './fullImageState.ts';

const DIR = `${RNFS.CachesDirectoryPath}/couchship-images`;
const CACHE_MAX = 120 * 1024 * 1024;
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/heic': 'heic' };


const pathOf = (imageId: string, mime: string) => `${DIR}/${imageId}.${EXT[mime] ?? 'jpg'}`;

/** Seen before: use it straight from the cache and do not ask the computer again. */
export async function cachedFull(imageId: string): Promise<string | null> {
  const known = fullImageState(imageId);
  if (known?.kind === 'ready') return known.uri;
  for (const ext of Object.values(EXT)) {
    const p = `${DIR}/${imageId}.${ext}`;
    if (await RNFS.exists(p).catch(() => false)) {
      const uri = `file://${p}`;
      setFullState(imageId, { kind: 'ready', uri });
      return uri;
    }
  }
  return null;
}

/** The computer says the original is ready (task.image outcome blob): fetch, decrypt, verify, store. */
async function receiveFull(imageId: string, mime: string, blob: FullBlob): Promise<void> {
  try {
    const key = b64decode(blob.key);
    const h = hasher();
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < blob.parts; i++) {
      const sealed = b64decode(await downloadBlobPart(blob.blob_id, i));
      const plain = openBlobPart(key, blob.blob_id, i, sealed);
      h.update(plain);
      chunks.push(plain);
    }
    if (h.hex() !== blob.sha256) throw new Error('sha256');
    const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const c of chunks) {
      all.set(c, at);
      at += c.length;
    }
    await RNFS.mkdir(DIR).catch(() => {});
    const p = pathOf(imageId, mime);
    await RNFS.writeFile(p, b64encode(all), 'base64');
    void deleteBlob(blob.blob_id);
    setFullState(imageId, { kind: 'ready', uri: `file://${p}` });
    void trimCache();
  } catch {
    setFullState(imageId, { kind: 'failed' });
  }
  emit();
}
setFullReceiver(receiveFull);

/** Cache over the limit: delete the least recently touched first. */
async function trimCache(): Promise<void> {
  const list = await RNFS.readDir(DIR).catch(() => []);
  let total = list.reduce((n, f) => n + Number(f.size ?? 0), 0);
  if (total <= CACHE_MAX) return;
  const old = [...list].sort((a, b) => (a.mtime?.getTime() ?? 0) - (b.mtime?.getTime() ?? 0));
  for (const f of old) {
    if (total <= CACHE_MAX) break;
    await RNFS.unlink(f.path).catch(() => {});
    total -= Number(f.size ?? 0);
  }
}
