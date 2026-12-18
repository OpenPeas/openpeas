// State of viewing originals: which are being requested, which arrived, which are missing. Data only, touching neither the phone's files nor the network;
// the sync layer (core.ts) uses it when the computer replies; the actual fetching, decrypting and caching is in fullImage.ts (which needs phone-only libraries).
export type FullBlob = { blob_id: string; key: string; parts: number; sha256: string; size: number };
export type FullState = { kind: 'loading' } | { kind: 'ready'; uri: string } | { kind: 'failed' };

const states = new Map<string, FullState>();
const listeners = new Set<() => void>();
export const emitFull = () => listeners.forEach((l) => l());

export function fullImageState(imageId: string): FullState | undefined {
  return states.get(imageId);
}
export function setFullState(imageId: string, s: FullState): void {
  states.set(imageId, s);
}
export function onFullImage(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}

/** Start requesting an original: the same one is not requested twice. The caller does the actual request to the computer (sync.requestImageFull). */
export function markLoading(imageId: string): boolean {
  const s = states.get(imageId);
  if (s && s.kind !== 'failed') return false;
  states.set(imageId, { kind: 'loading' });
  emitFull();
  return true;
}

/** The computer did not keep this one (only the latest 500 are kept): keep showing the preview. */
export function fullMissing(imageId: string): void {
  if (states.get(imageId)?.kind === 'loading') {
    states.set(imageId, { kind: 'failed' });
    emitFull();
  }
}

/** The original is ready, who fetches it: fullImage.ts registers itself as soon as it loads; if unregistered (in tests) treat it as not obtained. */
let receiver: ((imageId: string, mime: string, blob: FullBlob) => Promise<void>) | null = null;
export function setFullReceiver(r: typeof receiver): void {
  receiver = r;
}
export function receiveFull(imageId: string, mime: string, blob: FullBlob): Promise<void> {
  if (receiver) return receiver(imageId, mime, blob);
  fullMissing(imageId);
  return Promise.resolve();
}
