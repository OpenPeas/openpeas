// "Running" appears right when send is tapped; once the computer really starts it takes over in place; after 20 seconds without moving it says which step it is stuck at; not delivered does not show.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { EARLY_MAX_MS, EARLY_SLOW_MS, earlyView, nextEarly, openingStep, sayStep, stuckKey, type Early, type EarlyIn } from './early.ts';
import { heartbeat } from './timeline.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const en = JSON.parse(readFileSync(path.resolve(here, '../../i18n/locales/en.json'), 'utf8'));
const tr = (key: string, opts: Record<string, unknown> = {}) => {
  const v = key.split('.').reduce((o: any, x) => o?.[x], en);
  if (typeof v !== 'string') throw new Error(`missing copy ${key}`);
  return v.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(opts[k]));
};

const T0 = Date.parse('2026-12-07T14:07:17Z');
const iso = (ms: number) => new Date(ms).toISOString();
const base: EarlyIn = { key: null, at: 0, turnDone: null, claude: [], stopAt: 0, running: false, now: T0 };
const step = (prev: Early | null, x: Partial<EarlyIn>) => nextEarly(prev, { ...base, ...x });

test('at the moment send is tapped it is drawn as if running, timing from the tap on send', () => {
  const e = step(null, { key: 'a', at: T0, now: T0 });
  assert.ok(e && !e.done && e.idle);
  const v = earlyView(e, 'send', false, T0);
  assert.deepEqual(v, { from: T0, stuck: null });
  // Same line as when really running: "Running · N seconds" (Now draws it with proc.beatThinking)
  assert.equal(tr('proc.beatThinking', { d: '3 s' }), 'Working · 3 s');
});

test('once the computer says it is busy it takes over in place, and the timing does not jump back', () => {
  // The window only took that line after 2 seconds, and this turn started at 2.5 seconds: counting as before would start from 2.5 seconds and jump back
  const d: any = { task_id: 't', turn_started_at: iso(T0 + 2500), messages: [{ who: 'you', text: 'take a look', at: iso(T0 + 2000) }] };
  const now = T0 + 10_000;
  assert.equal(heartbeat(d, { busy: true, window: 'open' }, now, tr), 'Working · 7s');
  assert.equal(heartbeat(d, { busy: true, window: 'open' }, now, tr, T0), 'Working · 10s');
  // After a step has run: count from that step (a new stretch)
  const d2: any = { ...d, steps: [{ kind: 'read', at: iso(T0 + 8000) }] };
  assert.equal(heartbeat(d2, { busy: true, window: 'open' }, now, tr, T0), 'Working · 2s');
  // While the computer is busy that row is still the same copy (no "stuck at" line), counted from the tap on send
  const e = step(null, { key: 'a', at: T0 });
  assert.deepEqual(earlyView(step(e, { running: true, now: T0 + 30_000 }), 'start', true, T0 + 30_000), { from: T0, stuck: null });
});

test('once the computer has a result (Claude spoke, this turn finished) it is withdrawn and no longer drawn ahead', () => {
  const e = step(null, { key: 'a', at: T0, claude: [T0 - 60_000], turnDone: iso(T0 - 50_000) });
  assert.equal(step(e, { now: T0 + 3000 })?.done, false);
  assert.equal(step(e, { claude: [T0 - 60_000, T0 + 3000], now: T0 + 3000 })?.done, true);
  assert.equal(step(e, { turnDone: iso(T0 + 3300), claude: [T0 - 60_000], now: T0 + 3300 })?.done, true);
  // Once withdrawn it stays withdrawn however much time passes (the same line never reappears)
  const done = step(e, { turnDone: iso(T0 + 3300), now: T0 + 3300 });
  assert.equal(earlyView(step(done, { turnDone: iso(T0 + 3300), now: T0 + 4000 }), 'start', false, T0 + 4000), null);
  // The phone's copy was withdrawn (the computer's copy arrived): keep using the remembered line
  assert.equal(step(e, { key: null, now: T0 + 5000 })?.key, 'a');
  // Another line sent: count from the new one
  assert.equal(step(done, { key: 'b', at: T0 + 9000, now: T0 + 9000 })?.from, T0 + 9000);
});

test('a detail that arrives later than the line (a just-opened new task) only treats what is from before sending as the original; a reply that arrives late still counts as a result', () => {
  const e = step(null, { key: 'first', at: T0, claude: null });
  assert.equal(e?.claude0, null);
  const got = step(e, { claude: [], now: T0 + 2000 });
  assert.equal(got?.claude0, 0);
  assert.equal(step(got, { claude: [T0 + 20_000], now: T0 + 20_000 })?.done, true);
  // The whole turn finished before the detail arrived: a reply after sending counts
  assert.equal(step(e, { claude: [T0 + 20_000], turnDone: iso(T0 + 24_600), now: T0 + 30_000 })?.done, true);
});

test('after 20 seconds without really starting, grey text says which step it is stuck at; once it really moves it switches back', () => {
  const e = step(null, { key: 'first', at: T0 });
  assert.deepEqual(earlyView(e, 'open', false, T0 + EARLY_SLOW_MS - 1), { from: T0, stuck: null });
  assert.deepEqual(earlyView(e, 'open', false, T0 + EARLY_SLOW_MS), { from: T0, stuck: 'open' });
  assert.deepEqual(earlyView(e, 'wake', false, T0 + 25_000), { from: T0, stuck: 'wake' });
  assert.deepEqual(earlyView(e, 'open', true, T0 + 25_000), { from: T0, stuck: null });
  // Every step has plain language
  assert.equal(tr(stuckKey('send')), 'The computer hasn’t received this yet, still sending');
  assert.equal(tr(stuckKey('open')), 'The computer is still opening this task');
  assert.equal(tr(stuckKey('wake')), 'The computer is still waking this window');
  assert.equal(tr(stuckKey('hand')), 'The computer got it and hasn’t passed it to the window yet');
  assert.equal(tr(stuckKey('start')), 'The window got it and hasn’t started yet');
  // Too long: no longer left hanging
  assert.equal(step(e, { now: T0 + EARLY_MAX_MS + 1 })?.done, true);
});

test('not delivered, rejected, expired, computer offline do not show; one already shown is withdrawn immediately', () => {
  const sent = { msgId: 'm1' } as const;
  const e = step(null, { key: 'a', at: T0 });
  assert.equal(sayStep(sent, undefined, 'sending', false), 'send');
  assert.equal(sayStep(sent, undefined, 'slow', false), 'send');
  for (const [st, phase] of [
    [undefined, 'failed'],
    [{ kind: 'expired' }, 'expired'],
    [undefined, 'queued'], // computer offline
    [{ kind: 'done', result: { outcome: 'window_closed' } }, 'done'],
    [{ kind: 'done', result: { outcome: 'failed' } }, 'done'],
  ] as const) {
    const s = sayStep(sent, st as any, phase as any, false);
    assert.equal(s, 'off', JSON.stringify([st, phase]));
    assert.equal(earlyView(e, s, false, T0 + 1000), null);
  }
  assert.equal(sayStep({ msgId: null }, undefined, null, false), 'off'); // never sent
  assert.equal(sayStep({ msgId: 'm', uploading: 'failed' }, undefined, null, false), 'off'); // image failed to upload
  // New task: not delivered, expired, cannot open, not connected to the computer, computer offline and queued all do not show
  for (const w of ['failed', 'expired', 'refused', 'lost', 'queued'] as const) assert.equal(openingStep(w, null), 'off');
  assert.equal(openingStep('opening', 'sending'), 'send');
  assert.equal(openingStep('slow', 'slow'), 'send');
  assert.equal(openingStep('opening', 'taken'), 'open');
});

test('each step of a sent line maps to where it is stuck', () => {
  const sent = { msgId: 'm1' } as const;
  assert.equal(sayStep(sent, { kind: 'acked' }, 'taken', false), 'hand');
  assert.equal(sayStep(sent, { kind: 'acked' }, 'taken', true), 'wake'); // window stopped or collapsed: the computer is waking it
  assert.equal(sayStep(sent, { kind: 'done', result: { outcome: 'delivered' } } as any, 'done', false), 'start');
  // With images or files: uploading and the computer fetching are both "still sending"
  assert.equal(sayStep({ msgId: null, uploading: true }, undefined, null, false), 'send');
  assert.equal(sayStep({ msgId: 'f', file: { name: 'a.png', mime: 'image/png', kind: 'image' } }, { kind: 'acked' }, 'taken', false), 'send');
  // The first line of a new task, once the task has an id
  assert.equal(sayStep({ msgId: 'o', opened: true }, undefined, null, false), 'open');
});

test('a line sent while the window is busy and a typed answer to a card stay as before, not drawn ahead', () => {
  // The window is busy: the computer replies queued (handed over when this turn finishes)
  assert.equal(sayStep({ msgId: 'm' }, { kind: 'done', result: { outcome: 'queued' } } as any, 'done', false), 'off');
  // The computer was busy at the moment of sending: this line is not drawn ahead (the line that is really running is still the computer's)
  const busy = step(null, { key: 'a', at: T0, running: true });
  assert.equal(busy?.idle, false);
  assert.equal(earlyView(busy, 'send', false, T0 + 1000), null);
  // Typed text counted as the answer to a card
  assert.equal(sayStep({ msgId: 'm', answer: true }, undefined, 'sending', false), 'off');
});

test('stop tapped in this period withdraws it', () => {
  const e = step(null, { key: 'a', at: T0 });
  assert.equal(step(e, { stopAt: T0 + 2000, now: T0 + 2000 })?.done, true);
  // A stop tapped earlier does not count
  assert.equal(step(null, { key: 'a', at: T0, stopAt: T0 - 60_000 })?.done, false);
});

test('an earlier line seen only after the page opened, if it already has a reply, is no longer drawn ahead', () => {
  // Sent a minute ago, Claude replied 30 seconds ago, and only now is this page opened
  const e = step(null, { key: 'a', at: T0, claude: [T0 - 600_000, T0 + 30_000], turnDone: iso(T0 + 35_000), now: T0 + 60_000 });
  assert.equal(e?.done, true);
  // One with no reply yet is still drawn (counted from the tap on send)
  const e2 = step(null, { key: 'b', at: T0, claude: [T0 - 600_000], turnDone: iso(T0 - 590_000), now: T0 + 10_000 });
  assert.equal(e2?.done, false);
  assert.equal(step(e2, { key: 'b', at: T0, claude: [T0 - 600_000, T0 + 12_000], turnDone: iso(T0 - 590_000), now: T0 + 12_000 })?.done, true);
});

test('seen the computer busy, then not busy: withdrawn (the window crashed after taking the line, no 10 minutes of grey text)', () => {
  let e = step(null, { key: 'a', at: T0 });
  e = step(e, { running: true, now: T0 + 2000 });
  assert.equal(e?.sawBusy, true);
  assert.equal(e?.done, false);
  e = step(e, { running: false, now: T0 + 9000 });
  assert.equal(e?.done, true);
  assert.equal(earlyView(e, 'start', false, T0 + 30_000), null);
  // One that was never busy is not withdrawn because of this
  const quiet = step(step(null, { key: 'b', at: T0 }), { running: false, now: T0 + 9000 });
  assert.equal(quiet?.done, false);
});

test('stop tapped while waking: this line is "stopped", not an error, and no longer drawn ahead', async () => {
  const { sayState } = await import('../../sync/outbox.ts');
  const st: any = { kind: 'done', result: { outcome: 'stopped' } };
  assert.equal(sayState(st, 'done', false), 'stopped');
  assert.equal(sayStep({ msgId: 'm' }, st, 'done', true), 'off');
  assert.equal(tr('detail.saidStopped'), 'Stopped. This message wasn’t sent');
});
