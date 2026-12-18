// Switching the clone on or off for a person leaves a grey line in the conversation that only I can see.
// The record is stored on the device with the contact row (ContactView.tierLog); a change made on another device of mine arrives via self.contact.meta and is recorded here too, without sending any extra message.
// Pure functions, testable under Node (tierLog.test.ts).
import type { ChatMsg } from './repo.ts';
import type { Report, Tier } from './clone.ts';

export type TierMove = { at: number; from: Tier; to: Tier };
/** At most this many entries are kept per person */
const KEEP = 50;

/** Record an entry: if never chosen it counts as "clone reception"; no entry if nothing really changed */
export function addMove(log: TierMove[] | undefined, from: Tier | undefined, to: Tier, at: number): TierMove[] | undefined {
  const was = from ?? 'receive';
  return was === to ? log : [...(log ?? []), { at, from: was, to }].slice(-KEEP);
}

const keyOf = (m: TierMove) => (m.to === 'me' ? 'clone.movedMe' : m.from === 'me' ? (m.to === 'receive' ? 'clone.movedOn' : 'clone.movedOnWork') : m.to === 'receive' ? 'clone.movedReceive' : 'clone.movedWork');

/** Merge into the main thread by time. If switched back and forth with no message in between, keep only the final state; those switched back to the original are dropped. more: if earlier ones are not yet loaded, older entries are not shown yet */
export function withTierLines(peer: string, msgs: ChatMsg[], log: TierMove[] | undefined, more: boolean, tr: (k: string) => string): ChatMsg[] {
  if (!log?.length) return msgs;
  const at = (m: ChatMsg) => m.server_ms ?? m.created_ms;
  const from = more && msgs.length ? at(msgs[0]) : 0;
  const net: TierMove[] = [];
  for (const x of [...log].sort((a, b) => a.at - b.at)) {
    const last = net[net.length - 1];
    if (last && !msgs.some((m) => at(m) > last.at && at(m) <= x.at)) net[net.length - 1] = { at: x.at, from: last.from, to: x.to };
    else net.push(x);
  }
  const add = net
    .filter((x) => x.from !== x.to && x.at >= from)
    .map((x) => ({ msg_id: `tier-${x.at}`, peer, dir: 'out', state: 'sent', type: 'x.note', text: tr(keyOf(x)), created_ms: x.at, server_ms: x.at, sent_at: null, from_device: null, by: 'human', retracted: false, revealed: false }) as unknown as ChatMsg);
  return add.length ? [...msgs, ...add].sort((a, b) => at(a) - at(b)) : msgs;
}

/** The stretches where the clone chatted with him for me: at the end of each stretch leave a grey line only I can see ("Your clone chatted for you for 11 minutes"):
 * what the clone replied counts as replied, with nothing on the home page and no sound, just one line in the conversation). more: if earlier ones are not yet loaded, older stretches are not shown yet */
export function withReportLines(peer: string, msgs: ChatMsg[], reports: readonly Report[], more: boolean, tr: (k: string, o?: Record<string, unknown>) => string): ChatMsg[] {
  if (!reports.length) return msgs;
  const at = (m: ChatMsg) => m.server_ms ?? m.created_ms;
  const from = more && msgs.length ? at(msgs[0]) : 0;
  const add = reports
    .filter((r) => r.peer === peer && r.at >= from)
    .map((r) => ({ msg_id: `report-${r.at}`, peer, dir: 'out', state: 'sent', type: 'x.note', text: r.made ? tr('clone.reportMade', { n: r.minutes, title: r.made }) : tr('clone.reportLine', { n: r.minutes }), created_ms: r.at, server_ms: r.at, sent_at: null, from_device: null, by: 'human', retracted: false, revealed: false }) as unknown as ChatMsg);
  // At the same moment, placed after the last message of that stretch
  return add.length ? [...msgs, ...add].sort((a, b) => at(a) - at(b) || (a.type === 'x.note' ? 1 : 0) - (b.type === 'x.note' ? 1 : 0)) : msgs;
}
