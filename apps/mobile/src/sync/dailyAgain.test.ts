// What the "Think again" button and the line under it should look like: what the PC says rules, it spins at once on tap, and says offline at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { againView, NOTE_MS, type AgainPress, type AgainState } from './dailyAgain.ts';
import type { AgainSeen } from './core.ts';

const now = Date.parse('2026-12-07T08:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const idle: AgainState = { kind: 'idle' };
const seen = (x: Partial<AgainSeen>): AgainSeen => ({ thinking_since: null, last: null, ...x });

test('the PC says it is thinking: spin (the same when tapped from another phone or Mac)', () => {
  assert.deepEqual(againView(seen({ thinking_since: iso(now - 5000) }), null, 0, idle, now), { kind: 'thinking' });
});

test('tap spins at once without waiting for the PC to reply; if the PC never says it is thinking, stop spinning after 20 seconds', () => {
  const p: AgainPress = { at: now - 1000, msgId: 'm1', rev: 'r' };
  assert.deepEqual(againView(seen({}), p, p.at, idle, now), { kind: 'thinking' });
  assert.deepEqual(againView(seen({}), p, p.at, idle, now + 25_000), { kind: 'idle' });
});

test('tapped while the PC is offline: red text says offline at once, no spinning', () => {
  const p: AgainPress = { at: now, msgId: null, rev: 'r', offline: true };
  assert.deepEqual(againView(seen({}), p, p.at, idle, now + 100), { kind: 'failed', why: 'offline' });
});

test('finished thinking: says how many were added; if nothing new was found: grey text that goes away after 4 seconds; if it failed: red text says why', () => {
  const p: AgainPress = { at: now - 60_000, msgId: 'm1', rev: 'r' };
  const end = now - 1000;
  assert.deepEqual(againView(seen({ last: { outcome: 'added', added: 3, at: iso(end) } }), p, p.at, idle, now), { kind: 'added', n: 3, at: end });
  assert.deepEqual(againView(seen({ last: { outcome: 'nothing_new', added: 0, at: iso(end) } }), p, p.at, idle, now), { kind: 'nothing', until: end + NOTE_MS });
  assert.deepEqual(againView(seen({ last: { outcome: 'nothing_new', added: 0, at: iso(end) } }), p, p.at, idle, end + NOTE_MS + 1), { kind: 'idle' });
  assert.deepEqual(againView(seen({ last: { outcome: 'failed', added: 0, reason: 'timeout', at: iso(end) } }), p, p.at, idle, now), { kind: 'failed', why: 'timeout' });
  assert.deepEqual(againView(seen({ last: { outcome: 'failed', added: 0, reason: 'no_batch', at: iso(end) } }), p, p.at, idle, now), { kind: 'failed', why: 'other' });
});

test('one that ended before this phone was opened is not announced', () => {
  const end = now - 600_000;
  assert.deepEqual(againView(seen({ last: { outcome: 'nothing_new', added: 0, at: iso(end) } }), null, now - 1000, idle, now), { kind: 'idle' });
  assert.deepEqual(againView(seen({ last: { outcome: 'failed', added: 0, at: iso(end) } }), null, 0, idle, now), { kind: 'idle' });
});

test('the PC says daily suggestions are off: turns into the "Turn on daily suggestions" line', () => {
  const p: AgainPress = { at: now - 1000, msgId: 'm1', rev: 'r', refused: 'off' };
  assert.deepEqual(againView(seen({}), p, p.at, idle, now), { kind: 'failed', why: 'off' });
});

test('old PC (no again): keeps waiting for a new copy as before, at most 10 minutes', () => {
  const legacy: AgainState = { kind: 'thinking', at: now - 60_000, msgId: 'm', rev: 'r' };
  assert.deepEqual(againView(null, null, 0, legacy, now), { kind: 'thinking' });
  assert.deepEqual(againView(null, null, 0, legacy, now + 10 * 60_000), { kind: 'idle' });
});

test('the PC clock is 10 seconds behind the phone: this result is still announced, and "nothing new this time" stops for 4 seconds from the moment the phone saw it', () => {
  const p: AgainPress = { at: now - 30_000, msgId: 'm1', rev: 'r' };
  const end = seen({ last: { outcome: 'nothing_new', added: 0, at: iso(now - 40_000) } }); // the end time the PC recorded is earlier than the moment of the tap
  assert.deepEqual(againView(end, p, p.at, idle, now), { kind: 'idle' }, 'the moment it was seen is unknown: treat it as old');
  assert.deepEqual(againView(end, p, p.at, idle, now, now - 1000), { kind: 'nothing', until: now - 1000 + NOTE_MS });
  assert.deepEqual(againView(end, p, p.at, idle, now + NOTE_MS, now - 1000), { kind: 'idle' });
});
