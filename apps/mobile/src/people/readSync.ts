// How far read (the computer-side contacts feature):
// - opening a conversation immediately tells my other devices (self.read, carrying the last message seen), and while open each new message is also told (batched once per second);
// - at the same time tell the server which mailbox item was seen (POST /v1/people/push-seen), and drop what the computer holds back unpushed before it pushes;
// - how the unread count increases and how it decreases after another device has seen it;
// - tell native whose conversation is open in the foreground (that person's new messages make no sound and show no banner).
// Does not touch React Native and can be tested under Node (readSync.test.ts); store.ts connects the real core, the API and native.

export type Mark = { msg_id: string; seq: number };

/** How long newly arrived messages are batched into one self.read while open */
export const READ_BATCH_MS = 1000;

export type ReadSyncDeps = {
  /** How far seen: without upto it is the last message of this conversation (core.readMark) */
  mark: (peer: string, upto?: string) => Promise<Mark | null>;
  /** Send self.read to my other devices */
  tell: (peer: string, uptoMsgId: string) => Promise<unknown>;
  /** POST /v1/people/push-seen (carries the person of this conversation; the server only drops what it holds back for him) */
  pushSeen: (uptoSeq: number, peer: string) => Promise<unknown>;
  delayMs?: number;
  setTimer?: (f: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
};

export function readSync(d: ReadSyncDeps) {
  const delay = d.delayMs ?? READ_BATCH_MS;
  const setT = d.setTimer ?? ((f: () => void, ms: number) => setTimeout(f, ms));
  const clearT = d.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));
  /** Pending and not yet sent: person -> timer */
  const wait = new Map<string, unknown>();
  const cancel = (peer: string) => {
    if (!wait.has(peer)) return false;
    clearT(wait.get(peer));
    wait.delete(peer);
    return true;
  };
  const send = async (peer: string, upto?: string) => {
    const m = await d.mark(peer, upto).catch(() => null);
    if (!m) return;
    await d.tell(peer, m.msg_id).catch(() => {});
    // Only backfilled old chat and what was just said on this device: no mailbox number, so no need to tell the server
    if (m.seq > 0) await d.pushSeen(m.seq, peer).catch(() => {});
  };
  return {
    /** Open a conversation (or return to the foreground while open): tell at once and merge the pending one */
    opened(peer: string): Promise<void> {
      cancel(peer);
      return send(peer);
    },
    /** His message arrived while open: ones arriving within 1 second go together, and when due the last one seen is reported */
    arrived(peer: string): void {
      if (wait.has(peer)) return;
      wait.set(
        peer,
        setT(() => {
          wait.delete(peer);
          void send(peer);
        }, delay),
      );
    },
    /** Conversation closed: what is still pending is sent at once, not lost */
    closed(peer: string): void {
      if (cancel(peer)) void send(peer);
    },
    /** Seen in a task window up to the upto message */
    seen(peer: string, upto: string): Promise<void> {
      return send(peer, upto);
    },
    /** Sign out: nothing pending is sent */
    reset(): void {
      for (const p of [...wait.keys()]) cancel(p);
    },
  };
}
export type ReadSync = ReturnType<typeof readSync>;

/** The unread count after receiving a message: not increased for the open conversation, backfilled old chat, or what I said myself */
export function unreadOnMessage(prev: number | undefined, o: { dir: 'in' | 'out'; open: boolean; history?: boolean }): number | undefined {
  return o.dir === 'in' && !o.open && !o.history ? (prev ?? 0) + 1 : prev;
}

/** Seen on another device (self.read): clear only up to the message it names; however many remain after it stay, and the count never grows; if this device cannot match that message (left is null) clear all */
export function unreadOnRead(prev: number | undefined, left: number | null | undefined): number {
  return left == null ? 0 : Math.min(prev ?? 0, left);
}

/** Tell native "whose conversation is open in the foreground": null when in the background or no conversation is open; do not repeat when unchanged */
export function quietPeerTeller(set: (peer: string | null) => void) {
  let said: string | null | undefined;
  return (open: string | null, active: boolean) => {
    const now = active ? open : null;
    if (now === said) return;
    said = now;
    set(now);
  };
}
