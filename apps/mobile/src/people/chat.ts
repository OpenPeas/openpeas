// The layer between the chat page and the send/receive core (used in the app, connects to native modules, so not tested in Node; layout is tested in chatView.ts and sending/receiving in core.ts):
// - when a conversation changes, tell that page to re-read (useChat);
// - text appears immediately when sent; for images and files first show an "uploading" bubble, encrypt and upload in chunks in the background and send the message afterwards (a tap gives an instant result);
// - retract, resend, open covered ones, report a message (with that message attached), fetch a file (download, decrypt, verify, kept in the cache).
import { useCallback, useEffect, useRef, useState } from 'react';
import * as RNFS from '@dr.pogodin/react-native-fs';
import type { PeopleCore } from './core.ts';
import { isWeb, LOCAL_ID, type ChatMsg, type FileRef } from './repo.ts';
import { signedDownload } from '../services/api';
import { fetchWhole } from './download.ts';
import { uploadBlob, type Picked } from '../sync/upload.ts';
import { hasher, openBlobPart, partCount } from '../sync/blob.ts';
import { b64decode, b64encode } from '../sync/wire.ts';
import { downloadBlobPart, existingIdentity, uploadBlobPart } from '../pairing/store.ts';
import { localPath, readSlices } from '../screens/task/fileIo.ts';

let core: PeopleCore | null = null;
/** A person coming back from the web (connected in people/cloneApp.ts) */
let webTalk: { say: (peer: string, text: string) => Promise<unknown>; resend: (msgId: string) => Promise<void> } | null = null;
export const attachWebTalk = (x: typeof webTalk) => void (webTalk = x);
const peerLs = new Map<string, Set<() => void>>();
const anyLs = new Set<() => void>();

export function attachChatCore(c: PeopleCore | null) {
  core = c;
  anyLs.forEach((l) => l());
  peerLs.forEach((s) => s.forEach((l) => l()));
}
export const chatCore = () => core;
/** This conversation changed (called when the store receives an event from the core) */
export function bumpChat(peer: string) {
  peerLs.get(peer)?.forEach((l) => l());
  everyLs.forEach((l) => l());
}
/** A conversation with anyone changed (the task window shows several people's messages) */
const everyLs = new Set<() => void>();
export function onAnyChat(l: () => void): () => void {
  everyLs.add(l);
  return () => void everyLs.delete(l);
}
function listen(peer: string, l: () => void) {
  let s = peerLs.get(peer);
  if (!s) peerLs.set(peer, (s = new Set()));
  s.add(l);
  return () => void s!.delete(l);
}

// ---------------------------------------------------------------- images and files being uploaded (not yet a message)
/** Source, and which task window it was sent from (people/windowApp.ts) */
export type SayFrom = { context?: ChatMsg['context']; window?: { task_id: string } };
export type Pending = { id: string; peer: string; file: Picked; created_ms: number; state: 'uploading' | 'failed'; reason?: string; from?: SayFrom };
let pending: Pending[] = [];
const setPending = (next: Pending[], peer: string) => {
  pending = next;
  bumpChat(peer);
};

// ---------------------------------------------------------------- read
export type ChatState = { ready: boolean; msgs: ChatMsg[]; pending: Pending[]; gapAt: number | null };
const PAGE = 80;

export function useChat(peer: string): ChatState & { loadMore: () => Promise<void>; /** the last read filled the page: there may be older ones */ more: boolean } {
  const [st, setSt] = useState<ChatState>({ ready: false, msgs: [], pending: [], gapAt: null });
  const limit = useRef(PAGE);
  const load = useCallback(async () => {
    const c = core;
    if (!c) return setSt((s) => ({ ...s, ready: false }));
    const [msgs, gapAt] = await Promise.all([c.messages(peer, limit.current), c.staleGap(peer)]);
    setSt({ ready: true, msgs, pending: pending.filter((p) => p.peer === peer), gapAt });
  }, [peer]);
  useEffect(() => {
    void load();
    const off = listen(peer, () => void load());
    anyLs.add(load);
    // A gap "may have missed one message" is judged only after 10 minutes: while this page is open look again every minute
    const timer = setInterval(() => void load(), 60_000);
    return () => {
      off();
      anyLs.delete(load);
      clearInterval(timer);
    };
  }, [peer, load]);
  const loadMore = useCallback(async () => {
    limit.current += PAGE;
    await load();
  }, [load]);
  return { ...st, loadMore, more: st.msgs.length >= limit.current };
}

// ---------------------------------------------------------------- send
export const chat = {
  ready: () => core !== null,
  async sendText(peer: string, text: string): Promise<void> {
    const s = text.trim();
    if (!s || !core) return;
    // A person from the web: goes back to the web via the account service, not the end-to-end route (protocol-people section 9)
    if (isWeb(peer)) return void (await webTalk?.say(peer, s));
    await core.say(peer, { text: s });
  },
  /** Chosen images and files: first show "uploading", send the message once uploaded; if the upload fails mark not delivered and tap to re-upload */
  sendFiles(peer: string, files: Picked[], from?: SayFrom): void {
    for (const f of files) {
      const p: Pending = { id: `up_${Date.now()}_${Math.random().toString(16).slice(2)}`, peer, file: f, created_ms: Date.now(), state: 'uploading', ...(from ? { from } : {}) };
      setPending([...pending, p], peer);
      void upload(p);
    }
  },
  retryUpload(id: string): void {
    const p = pending.find((x) => x.id === id);
    if (!p) return;
    const again = { ...p, state: 'uploading' as const };
    setPending(pending.map((x) => (x.id === id ? again : x)), p.peer);
    void upload(again);
  },
  dropUpload(id: string): void {
    const p = pending.find((x) => x.id === id);
    if (p) setPending(pending.filter((x) => x.id !== id), p.peer);
  },
  resend: (msgId: string) => (msgId.startsWith(LOCAL_ID) ? webTalk?.resend(msgId) : core?.resend(msgId)),
  retract: async (msgId: string) => (core ? core.retract(msgId) : ('no' as const)),
  canRetract: (m: ChatMsg) => !!core && core.canRetract(m),
  reveal: (msgId: string) => core?.reveal(msgId),
};

async function upload(p: Pending) {
  const r = await uploadBlob(p.file, { read: (o, n) => readSlices(localPath(p.file.uri), o, n), put: uploadBlobPart }).catch(() => ({ ok: false as const, reason: 'upload_failed' as const }));
  if (!r.ok || !core) {
    setPending(pending.map((x) => (x.id === p.id ? { ...x, state: 'failed', reason: r.ok ? 'upload_failed' : r.reason } : x)), p.peer);
    return;
  }
  const ref: FileRef = { blob_id: r.up.blobId, file_key: b64encode(r.up.key), sha256: r.up.sha256, mime: p.file.mime, size: p.file.size, name: p.file.name };
  // Insert the message first, then remove "uploading", with no flicker in between
  await core.say(p.peer, { files: [ref], ...p.from });
  setPending(
    pending.filter((x) => x.id !== p.id),
    p.peer,
  );
}

// ---------------------------------------------------------------- fetch file
const DIR = `${RNFS.CachesDirectoryPath}/people-files`;
const safe = (s: string) => s.replace(/[/\\:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120) || 'file';
const fetching = new Map<string, Promise<string | null>>();

/** Received and sent files: use the cache if present; otherwise fetch chunk by chunk, decrypt and verify sha256. Returns the local path; null if it cannot be fetched */
export function fileOf(ref: FileRef): Promise<string | null> {
  const known = fetching.get(ref.blob_id);
  if (known) return known;
  const p = (async () => {
    const dir = `${DIR}/${safe(ref.blob_id)}`;
    const path = `${dir}/${safe(ref.name)}`;
    if (await RNFS.exists(path).catch(() => false)) return path;
    try {
      if (ref.web) {
        // From a web visitor, sent to him by the clone: on the account service, fetching returns the file itself
        const id = await existingIdentity();
        if (!id) return null;
        const g = await signedDownload(id, `/v1/web/files/${encodeURIComponent(ref.blob_id)}`);
        const ok = await fetchWhole(
          { mkdir: RNFS.mkdir, get: async (toFile) => (await RNFS.downloadFile({ fromUrl: g.url, toFile, headers: g.headers }).promise).statusCode, size: async (x) => Number((await RNFS.stat(x)).size), move: RNFS.moveFile, unlink: RNFS.unlink },
          { dir, path, size: ref.size, id: safe(ref.blob_id) },
        );
        if (ok) return path;
        return null;
      }
      const key = b64decode(ref.file_key);
      const h = hasher();
      const parts: string[] = [];
      for (let i = 0; i < partCount(ref.size); i++) {
        const plain = openBlobPart(key, ref.blob_id, i, b64decode(await downloadBlobPart(ref.blob_id, i)));
        h.update(plain);
        parts.push(b64encode(plain));
      }
      if (h.hex() !== ref.sha256) return null;
      await RNFS.mkdir(dir);
      await RNFS.writeFile(path, parts[0] ?? '', 'base64');
      for (const part of parts.slice(1)) await RNFS.appendFile(path, part, 'base64');
      return path;
    } catch {
      return null;
    } finally {
      fetching.delete(ref.blob_id);
    }
  })();
  fetching.set(ref.blob_id, p);
  return p;
}

/** Retract, after deleting a person: the plaintext cache of these files is deleted (encrypted storage notes "later", see the reply) */
export function dropFiles(blobIds: string[]): void {
  for (const id of blobIds) {
    fetching.delete(id);
    void RNFS.unlink(`${DIR}/${safe(id)}`).catch(() => {});
  }
}
/** Sign out, switch account: the whole cache directory is deleted */
export async function dropAllFiles(): Promise<void> {
  fetching.clear();
  await RNFS.unlink(DIR).catch(() => {});
}

/** Sent in this task window and still uploading */
export const pendingIn = (task_id: string): Pending[] => pending.filter((p) => p.from?.window?.task_id === task_id);
/** Images just sent from this device: the copy before upload is already on this device, use it directly */
export const localUriOf = (p: Pending) => p.file.uri;
