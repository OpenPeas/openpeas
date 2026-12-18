// Test helper: made-up thing (not real data), shared by the review page and home card tests.
import { foldAsk, type AskEvent } from '../../people/ask/fold.ts';
import type { AskRec } from '../../people/ask/book.ts';
import type { AskSelf } from '../../people/ask/types.ts';

export const ME = 'a_me';
export const PEER = 'a_zhou';
let n = 0;
const ev = (from: string, ms: number, body: Record<string, any>): AskEvent => ({ msg_id: `m_${++n}`, server_ms: ms, from_account: from, body: { schema: 1, ask_id: 'ask_1', by: 'human', ...body } });

export const ITEMS = [
  { item_id: 'it_1', text: 'Export button is visible in iPad two-column', level: 'must' },
  { item_id: 'it_2', text: 'Exported file name includes date', level: 'must' },
  { item_id: 'it_3', text: 'Keep old data for 30 days', level: 'nice' },
];

export const brief = (from = ME, extra: Record<string, any> = {}) => ev(from, 1000, { type: 'ask.brief', role: 'sender', title: 'Export button', one_line: 'o', want: 'w', items: ITEMS, decider: 'sender', ...extra });
export const accept = (from = PEER, ms = 2000) => ev(from, ms, { type: 'ask.accept', role: 'taker' });
export const deliver = (ms = 3000, extra: Record<string, any> = {}, from = PEER) =>
  ev(from, ms, {
    type: 'ask.deliver',
    role: 'taker',
    summary: 'Done',
    items: [
      { item_id: 'it_1', result: 'done', where: 'ExportBar.tsx', how_verified: 'iPad two-column screenshot', evidence: [] },
      { item_id: 'it_2', result: 'done', where: 'export.ts', how_verified: 'export one and check the file name', evidence: [] },
      { item_id: 'it_3', result: 'unknown', where: '', how_verified: '', evidence: [] },
    ],
    ...extra,
  });
export const review = (ms: number, body: Record<string, any>, from = ME) => ev(from, ms, { type: 'ask.review', role: 'sender', ...body });

/** A thing I handed off (mine); pass mine=false for one handed to me (the sender is the other side) */
export function rec(events: AskEvent[], self: AskSelf = {}, mine = true): AskRec {
  const sender = mine ? ME : PEER;
  const taker = mine ? PEER : ME;
  return { ask_id: 'ask_1', peer: PEER, mine, events, f: foldAsk(events, { sender, taker }), self };
}

/** The tr in tests: the key plus its params, so you can see which sentence was used and what was filled in */
export const tr = (k: string, o?: Record<string, unknown>) => (o && Object.keys(o).length ? `${k}${JSON.stringify(o)}` : k);
