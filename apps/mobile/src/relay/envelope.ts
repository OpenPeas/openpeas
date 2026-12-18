// Envelope of relay messages: id, time, encrypted content. Pure logic with no network dependency, testable under Node.
// Rules: the sender retries and the receiver deduplicates by id; the same message executes only once; expired ones do not execute.
export type Envelope = { id: string; sentAt: number; expiresAt: number; body: string };

export function makeEnvelope(id: string, body: string, now: number, ttlMs = 5 * 60 * 1000): Envelope {
  return { id, sentAt: now, expiresAt: now + ttlMs, body };
}

export function encodeEnvelope(e: Envelope): string {
  return JSON.stringify(e);
}

export function decodeEnvelope(raw: string): Envelope {
  const v = JSON.parse(raw);
  if (typeof v?.id !== 'string' || typeof v?.sentAt !== 'number' || typeof v?.expiresAt !== 'number' || typeof v?.body !== 'string') {
    throw new Error('bad_envelope');
  }
  return v as Envelope;
}

/** Whether a received message should be executed: expired ones are not, and the same id executes only once. */
export class Inbox {
  private seen = new Set<string>();
  private limit: number;
  constructor(limit = 10_000) {
    this.limit = limit;
  }
  accept(e: Envelope, now: number): 'ok' | 'expired' | 'duplicate' {
    if (now > e.expiresAt) return 'expired';
    if (this.seen.has(e.id)) return 'duplicate';
    this.seen.add(e.id);
    if (this.seen.size > this.limit) {
      const first = this.seen.values().next().value;
      if (first !== undefined) this.seen.delete(first);
    }
    return 'ok';
  }
}

/** Resend interval when no ack is received: 2, 4, 8 seconds, at most 30 seconds. */
export function retryDelayMs(attempt: number): number {
  return Math.min(2000 * 2 ** attempt, 30_000);
}
