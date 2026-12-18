// Each recording made in task details.
// Release → record an item (transcribing) → hand it to the recognition service → once transcribed, send in the order spoken / drop if empty / keep on failure.
// Recordings exist only on this phone: ones sent from task details are kept 30 days for playback, and sign-out or account deletion removes all; they are not sent to the computer or other phones.
// Storage, files, recognition, sending and the clock are all passed in from outside, so node --test can test it directly (clips.test.ts).
import { type Clip, type ErrorReason, errorReason, expired, nextSeq, readyToSend } from './model.ts';

export interface ClipDeps {
  /** Save the manifest (only id, duration, text, status; not the recording itself). */
  load(): Promise<string | null>;
  save(json: string): Promise<void>;
  /** Delete the recording file (counts as success if it is already gone). */
  remove(path: string): Promise<void>;
  /** Hand the whole recording to the recognition service. On success returns the text; on error throws { status, code, retryAfterSec, timeout }. */
  transcribe(path: string, durationMs: number): Promise<string>;
  /** Send it the same way as typing (task.say with input: "voice"), returning the message id; null if that computer is not connected. */
  say(task: string, text: string, opts?: { resume?: boolean }): string | null;
  now(): number;
  newId(): string;
}

export type ClipEvent = { kind: 'empty'; task: string } | { kind: 'sent'; clip: Clip };

export class ClipStore {
  private d: ClipDeps;
  private list: Clip[] = [];
  private loaded = false;
  private listeners = new Set<() => void>();
  private eventListeners = new Set<(e: ClipEvent) => void>();
  /** Some things must be asked before sending (the window is not open): returning false here means do not send yet and let the UI side handle it. */
  canAutoSend: (task: string) => boolean = () => true;

  constructor(d: ClipDeps) {
    this.d = d;
  }

  async init(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = await this.d.load();
      const parsed = raw ? (JSON.parse(raw) as Clip[]) : [];
      // One that was closed before finishing last time: treated as a failed transcription, the recording is still there and can be transcribed again
      this.list = parsed.map((c) => (c.status === 'transcribing' ? { ...c, status: 'failed', error: { key: 'network' } } : c));
    } catch {
      this.list = [];
    }
    await this.purgeExpired();
    this.emit();
  }

  all(): Clip[] {
    return this.list;
  }
  forTask(task: string): Clip[] {
    return this.list.filter((c) => c.task === task).sort((a, b) => a.seq - b.seq);
  }
  get(id: string): Clip | undefined {
    return this.list.find((c) => c.id === id);
  }

  subscribe(f: () => void): () => void {
    this.listeners.add(f);
    return () => {
      this.listeners.delete(f);
    };
  }
  onEvent(f: (e: ClipEvent) => void): () => void {
    this.eventListeners.add(f);
    return () => {
      this.eventListeners.delete(f);
    };
  }

  /** Release below: record an item and start transcribing right away. Returns that item. */
  async add(task: string, path: string, durationMs: number): Promise<Clip> {
    const c: Clip = { id: this.d.newId(), task, seq: nextSeq(this.list, task), path, durationMs, createdAt: this.d.now(), status: 'transcribing' };
    this.list = [...this.list, c];
    await this.persist();
    void this.run(c.id);
    return c;
  }

  /** Release on "Transcribe to text": record an item but do not auto-send; once transcribed the UI takes the text for the person to edit, and tapping "Send" calls sendEdited. */
  async addForReview(task: string, path: string, durationMs: number): Promise<{ clip: Clip; result: Promise<{ text: string } | { error: ErrorReason }> }> {
    const c: Clip = { id: this.d.newId(), task, seq: nextSeq(this.list, task), path, durationMs, createdAt: this.d.now(), status: 'transcribing' };
    // Do not enter the manifest yet: before transcription finishes no bubble appears in the conversation (a white card says "Transcribing...") ; cancel counts as never spoken
    const result = this.d
      .transcribe(path, durationMs)
      .then((text) => ({ text: text.trim() }))
      .catch((e) => ({ error: errorReason(e ?? {}) }));
    return { clip: c, result };
  }

  /** Tap "Send" after editing: send with the edited text, and the recording is stored with that sentence (it can be played back). */
  async sendEdited(clip: Clip, text: string, opts: { resume?: boolean } = {}): Promise<Clip> {
    const msgId = this.d.say(clip.task, text, opts);
    const sent: Clip = { ...clip, seq: nextSeq(this.list, clip.task), status: 'sent', text, msgId, sentAt: this.d.now() };
    this.list = [...this.list, sent];
    await this.persist();
    this.fire({ kind: 'sent', clip: sent });
    return sent;
  }

  /** Transcription failed while waiting on the edit card: it goes into the conversation as a failure card, and the recording is kept so it can be transcribed again. */
  async keepFailed(clip: Clip, error: ErrorReason): Promise<Clip> {
    const failed: Clip = { ...clip, seq: nextSeq(this.list, clip.task), status: 'failed', error };
    this.list = [...this.list, failed];
    await this.persist();
    this.emit();
    return failed;
  }

  /** The window is not open; after asking, the user taps "Continue in the background": send this item with resume. */
  sendAsked(id: string, opts: { resume?: boolean } = {}): void {
    const c = this.get(id);
    if (!c || c.status !== 'ready') return;
    const msgId = this.d.say(c.task, c.text ?? '', opts);
    this.patch(id, { status: 'sent', msgId, sentAt: this.d.now() });
    void this.persist();
    this.fire({ kind: 'sent', clip: this.get(id)! });
  }

  /** Tap "Cancel" on the edit card: discard the recording. */
  async discardReview(clip: Clip): Promise<void> {
    await this.d.remove(clip.path).catch(() => {});
  }

  /** "Transcribe again" on a failure card: uses the same recording. */
  async retry(id: string): Promise<void> {
    const c = this.get(id);
    if (!c || c.status !== 'failed') return;
    this.patch(id, { status: 'transcribing', error: undefined });
    await this.persist();
    await this.run(id);
  }

  /** "Delete" on a failure card: both the recording and that item are deleted. */
  async delete(id: string): Promise<void> {
    const c = this.get(id);
    if (!c) return;
    this.list = this.list.filter((x) => x.id !== id);
    await this.d.remove(c.path).catch(() => {});
    await this.persist();
    this.flush(c.task);
  }

  /** Delete items kept a full 30 days (together with the recording file); the playback row disappears with it. */
  async purgeExpired(): Promise<number> {
    const old = expired(this.list, this.d.now());
    if (old.length === 0) return 0;
    const ids = new Set(old.map((c) => c.id));
    this.list = this.list.filter((c) => !ids.has(c.id));
    for (const c of old) await this.d.remove(c.path).catch(() => {});
    await this.persist();
    this.emit();
    return old.length;
  }

  /** Sign-out, account deletion, clean up: delete all. */
  async clearAll(): Promise<void> {
    const all = this.list;
    this.list = [];
    for (const c of all) await this.d.remove(c.path).catch(() => {});
    await this.d.save('[]');
    this.emit();
  }

  private async run(id: string): Promise<void> {
    const c = this.get(id);
    if (!c) return;
    let text: string;
    try {
      text = (await this.d.transcribe(c.path, c.durationMs)).trim();
    } catch (e: any) {
      if (!this.get(id)) return; // it was deleted while transcribing
      this.patch(id, { status: 'failed', error: errorReason(e ?? {}) });
      await this.persist();
      this.flush(c.task); // a failed one does not block the following ones
      return;
    }
    if (!this.get(id)) return;
    if (!text) {
      // Nothing heard (empty transcript): collapse the bubble, delete the recording, send nothing
      this.list = this.list.filter((x) => x.id !== id);
      await this.d.remove(c.path).catch(() => {});
      await this.persist();
      this.fire({ kind: 'empty', task: c.task });
      this.flush(c.task);
      return;
    }
    this.patch(id, { status: 'ready', text });
    await this.persist();
    this.flush(c.task);
  }

  /** Send in the order spoken: if earlier ones are still transcribing, later ones that finish wait. */
  flush(task: string): void {
    if (!this.canAutoSend(task)) {
      this.emit();
      return;
    }
    for (const c of readyToSend(this.list, task)) {
      const msgId = this.d.say(task, c.text ?? '');
      this.patch(c.id, { status: 'sent', msgId, sentAt: this.d.now() });
      this.fire({ kind: 'sent', clip: this.get(c.id)! });
    }
    void this.persist();
  }

  private patch(id: string, p: Partial<Clip>) {
    this.list = this.list.map((c) => (c.id === id ? { ...c, ...p } : c));
    this.emit();
  }
  private emit() {
    for (const f of this.listeners) f();
  }
  private fire(e: ClipEvent) {
    for (const f of this.eventListeners) f(e);
  }
  private async persist() {
    await this.d.save(JSON.stringify(this.list)).catch(() => {});
  }
}
