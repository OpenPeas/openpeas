// "Window received" and Claude's first words this turn each give a light "tap".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstWords, gotBuzz, GOT_BUZZ_GAP_MS, spokeIn } from './buzz.ts';

const T = '2026-12-09T09:40:37.000Z';
const after = (s: number) => new Date(Date.parse(T) + s * 1000).toISOString();

test('BZ1 spoken this turn: the first chunk of streamed text and what is said this turn count; last turn\'s words and blanks do not', () => {
  assert.equal(spokeIn(undefined), null);
  assert.equal(spokeIn({ task_id: 't', messages: [{ who: 'claude', text: 'hi', at: after(1) }] } as any), null, 'turn start time unknown');
  const base: any = { task_id: 't', turn_started_at: T, messages: [{ who: 'claude', text: 'from last turn', at: after(-60) }, { who: 'you', text: 'question', at: after(0) }] };
  assert.equal(spokeIn(base), null);
  assert.equal(spokeIn({ ...base, live: { phase: 'thinking', since: T } }), null);
  assert.equal(spokeIn({ ...base, live: { phase: 'writing', since: T, text: ' ' } }), null);
  assert.equal(spokeIn({ ...base, live: { phase: 'writing', since: T, text: 'Let me first' } }), T);
  assert.equal(spokeIn({ ...base, messages: [...base.messages, { who: 'claude', text: 'Okay', at: after(20) }] }), T);
});

test('BZ2 no buzz if it had already spoken when opened; afterwards buzz once on the first words of each turn, later words in the same turn do not buzz', () => {
  assert.deepEqual(firstWords(undefined, T), { buzz: false, seen: T });
  assert.deepEqual(firstWords(undefined, null), { buzz: false, seen: null });
  assert.deepEqual(firstWords(null, null), { buzz: false, seen: null });
  assert.deepEqual(firstWords(null, T), { buzz: true, seen: T });
  assert.deepEqual(firstWords(T, T), { buzz: false, seen: T });
  // Next turn started but not spoken yet: what is remembered does not change; buzz when it speaks
  assert.deepEqual(firstWords(T, null), { buzz: false, seen: T });
  assert.deepEqual(firstWords(T, after(90)), { buzz: true, seen: after(90) });
});

test('BZ3 the green tick shows once under the local bubble and once under the pushed-back item: buzz only once within a few seconds', () => {
  const t0 = 1_000_000_000;
  assert.equal(gotBuzz(t0), true);
  assert.equal(gotBuzz(t0 + 1500), false);
  assert.equal(gotBuzz(t0 + GOT_BUZZ_GAP_MS), true);
});
