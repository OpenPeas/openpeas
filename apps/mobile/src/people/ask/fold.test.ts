// The phone's fold against all fixed data in docs/protocol/samples/people/fold/ (end of protocol-people 4.4):
// each file is {sender, taker, events, expect}, a split-off item also carries parent_events; items_<id> and fields_<field> in expect look up what that item / field is now.
// Then a few things the pages need beyond expect: every version, which version a line a person said was recorded into, whether each message counted, the original words of a decline, when the state was entered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { diffItems, foldAsk, lastEventId, speakerOf, type AskEvent } from './fold.ts';

const DIR = join(import.meta.dirname, '..', '..', '..', '..', '..', 'docs', 'protocol', 'samples', 'people', 'fold');
const files = readdirSync(DIR).filter((f) => f.endsWith('.json')).sort();
type Fixture = { sender: string; taker: string; events: AskEvent[]; parent_events?: AskEvent[]; expect: Record<string, unknown> };
const load = (f: string) => JSON.parse(readFileSync(join(DIR, f), 'utf8')) as Fixture;

test('no fixed-data file is missing (including the two added later)', () => {
  assert.ok(files.length >= 10, files.join(','));
  for (const f of ['clone-revise-twice.json', 'proxy-not-over-own.json', 'spinoff-auto-accept.json', 'forged-auto-accept.json']) assert.ok(files.includes(f), f);
});

for (const name of files) {
  test(`fold: ${name}`, () => {
    const fx = load(name);
    const got = foldAsk(fx.events, { sender: fx.sender, taker: fx.taker, ...(fx.parent_events ? { parent: fx.parent_events } : {}) });
    for (const [k, want] of Object.entries(fx.expect)) {
      if (k === 'parent_state') {
        const p = foldAsk(fx.parent_events ?? [], { sender: fx.sender, taker: fx.taker });
        assert.equal(p.state, want, `${name} parent_state`);
      } else if (k.startsWith('items_')) {
        const it = got.items.find((x) => x.item_id === k.slice(6));
        assert.equal(it?.text, want, `${name} ${k}`);
      } else if (k.startsWith('fields_')) {
        assert.deepEqual(got.fields[k.slice(7)], want, `${name} ${k}`);
      } else {
        assert.deepEqual((got as Record<string, unknown>)[k], want, `${name} ${k}`);
      }
    }
    // Whether or not expect says so: number of versions = 1 + number of revise messages that count; every message is in steps
    assert.equal(got.versions.length, got.version, `${name} versions`);
    assert.equal(got.steps.length, new Set(fx.events.map((e) => e.msg_id)).size, `${name} steps`);
  });
}

test('duplicates from re-receiving or history backfill: the same msg_id counts once; the same with shuffled order', () => {
  const fx = load('concurrent-revise.json');
  const a = foldAsk(fx.events, { sender: fx.sender, taker: fx.taker });
  const b = foldAsk([...fx.events].reverse().concat(fx.events), { sender: fx.sender, taker: fx.taker });
  assert.equal(b.version, a.version);
  assert.deepEqual(b.conflicts, a.conflicts);
  assert.deepEqual(b.items, a.items);
});

test('every version is kept and can be browsed: version 1 is the brief, each later version carries which items changed, following which line, said by whom', () => {
  const fx = load('clone-revise-twice.json');
  const f = foldAsk(fx.events, { sender: fx.sender, taker: fx.taker });
  assert.equal(f.versions[0].n, 1);
  assert.equal(f.versions[0].items.length, 3);
  const fromChat = f.versions.filter((v) => v.source_msg_id);
  assert.ok(fromChat.length >= 2);
  for (const v of fromChat) assert.equal(f.said_into[v.source_msg_id!] >= v.n, true);
  // Recorded for the other side: the speaker is the other side
  const proxy = f.versions.find((v) => v.source_account);
  if (proxy) assert.equal(speakerOf(proxy), proxy.source_account);
  // The old version's checklist is still the old one
  assert.notDeepEqual(f.versions[0].items, f.items);
});

test('declined: the original words are kept if given; with no words there is no reason; the state starts from that moment', () => {
  const S = 'a_aaaaaaaaaaaaaaaaaaaaaaaa';
  const T = 'a_bbbbbbbbbbbbbbbbbbbbbbbb';
  const brief: AskEvent = { msg_id: 'm_1', server_ms: 1000, from_account: S, body: { type: 'ask.brief', ask_id: 'ask_1', by: 'human', role: 'sender', title: 'Task', one_line: 'o', want: 'w', items: [{ item_id: 'it_1', text: 'x', level: 'must' }], origin_said: 's', decider: 'sender' } };
  const dec = (reason?: string): AskEvent => ({ msg_id: 'm_2', server_ms: 5000, from_account: T, body: { type: 'ask.decline', ask_id: 'ask_1', by: 'human', role: 'taker', ...(reason !== undefined ? { reason } : {}) } });
  const a = foldAsk([brief, dec('Booked solid this week')], { sender: S, taker: T });
  assert.equal(a.state, 'declined');
  assert.equal(a.decline?.reason, 'Booked solid this week');
  assert.equal(a.state_since, 5000);
  const b = foldAsk([brief, dec('  ')], { sender: S, taker: T });
  assert.equal(b.decline?.reason, undefined);
  // A cancel sent by the taker does not count
  const c = foldAsk([brief, { msg_id: 'm_3', server_ms: 2000, from_account: T, body: { type: 'ask.cancel', ask_id: 'ask_1', by: 'human', role: 'taker' } }], { sender: S, taker: T });
  assert.equal(c.state, 'sent');
  assert.deepEqual(c.skipped, ['m_3']);
  assert.equal(lastEventId(c), 'm_3');
});

test('questions: asked by the the other side clone, forwarded to the person, answered by me, all recorded in questions; unrecognised types are stored and skipped', () => {
  const S = 'a_aaaaaaaaaaaaaaaaaaaaaaaa';
  const T = 'a_bbbbbbbbbbbbbbbbbbbbbbbb';
  const ev = (n: number, from: string, body: Record<string, unknown>): AskEvent => ({ msg_id: `m_${n}`, server_ms: n * 1000, from_account: from, body: { ask_id: 'ask_1', ...body } });
  const f = foldAsk(
    [
      ev(1, S, { type: 'ask.brief', by: 'human', role: 'sender', title: 'Task', one_line: 'o', want: 'w', items: [{ item_id: 'it_1', text: 'x', level: 'must' }], origin_said: 's', decider: 'sender' }),
      ev(2, T, { type: 'ask.accept', by: 'human', role: 'taker', project: 'CouchShip' }),
      ev(3, T, { type: 'ask.question', by: 'clone', role: 'taker', question_id: 'q_1', text: 'Include it?', about_item_id: 'it_1', options: [{ label: 'Include', description: 'One more line' }, 'Skip'], to: 'clone' }),
      ev(4, S, { type: 'ask.escalate', by: 'clone', role: 'sender', question_id: 'q_1' }),
      ev(5, S, { type: 'ask.answer', by: 'human', role: 'sender', question_id: 'q_1', text: 'Include' }),
      ev(6, T, { type: 'ask.whatever', by: 'human', role: 'taker' }),
    ],
    { sender: S, taker: T },
  );
  assert.equal(f.state, 'working');
  assert.equal(f.accept?.project, 'CouchShip');
  assert.deepEqual(f.open_questions, []);
  const q = f.questions[0];
  assert.equal(q.options?.length, 2);
  assert.equal(q.options?.[1].label, 'Skip');
  assert.equal(q.escalated?.who, 'sender');
  assert.equal(q.answer?.text, 'Include');
  assert.deepEqual(f.unknown, ['m_6']);
  assert.deepEqual(f.skipped, []);
});

test('diffItems: changed text, one added, one removed', () => {
  const d = diffItems(
    [
      { item_id: 'it_1', text: 'a' },
      { item_id: 'it_2', text: 'b' },
    ],
    [
      { item_id: 'it_1', text: 'A' },
      { item_id: 'it_3', text: 'c' },
    ],
  );
  assert.deepEqual(d, [
    { item_id: 'it_1', from: 'a', to: 'A' },
    { item_id: 'it_3', from: null, to: 'c' },
    { item_id: 'it_2', from: 'b', to: null },
  ]);
});
