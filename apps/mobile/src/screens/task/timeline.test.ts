// The rules of "conversation and process"; the Mac tests the same set in TaskDetailStatusTests.swift.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { staleChecklist, buildTimeline, durClock, endLine, foldSummary, heartbeat, holdLive, isDrawing, itemAt, itemKeys, LIVE_HOLD_MS, liveDrawings, sameItem, timeMarks } from './timeline.ts';
import { applyDetailAppend } from '../../sync/ledger.ts';
import { keepSame } from './stable.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const load = (l: string) => JSON.parse(readFileSync(path.resolve(here, `../../i18n/locales/${l}.json`), 'utf8'));
const en = load('en');
const mk = (dict: any) => (key: string, opts: Record<string, unknown> = {}) => {
  const get = (k: string) => k.split('.').reduce((o: any, x) => o?.[x], dict);
  const v = (opts.count === 1 ? get(`${key}_one`) : undefined) ?? get(key);
  if (typeof v !== 'string') throw new Error(`missing text ${key}`);
  return v.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(opts[k]));
};
const tr = mk(load('en'));
const now = Date.parse('2026-12-01T10:00:00Z');
const ago = (min: number) => new Date(now - min * 60_000).toISOString();

test('PD1 what was done between two sentences is collapsed into one row; a round end says how it ended', () => {
  const d: any = {
    task_id: 't',
    turn_started_at: ago(20),
    messages: [
      { who: 'you', via: 'phone', text: 'fix it', at: ago(20) },
      { who: 'claude', mid: true, text: 'First look.', at: ago(19) },
      { who: 'claude', text: 'Fixed.', at: ago(5) },
      { who: 'note', kind: 'turn', outcome: 'done', ms: 15 * 60_000, at: ago(5) },
      { who: 'note', kind: 'unknown', at: ago(4) },
    ],
    commands: [
      { command: 'npm test', at: ago(10), error: true },
      { command: 'npm test', at: ago(8) },
    ],
    steps: [
      { kind: 'read', file: 'a.ts', at: ago(18) },
      { kind: 'read', file: 'a.ts', at: ago(17) },
      { kind: 'read', file: 'b.ts', at: ago(16) },
      { kind: 'edit', file: 'a.ts', at: ago(12) },
    ],
  };
  const items = buildTimeline(d, { busy: false, window: 'open' });
  assert.deepEqual(
    items.map((i) => i.kind),
    ['message', 'message', 'fold', 'message', 'end'],
  );
  const fold = items[2];
  assert.ok(fold.kind === 'fold');
  assert.deepEqual(
    fold.steps.map((s) => s.kind),
    ['read', 'read', 'read', 'edit', 'run', 'run'],
  );
  assert.equal(foldSummary(fold.steps, tr), 'Ran 2 commands, changed 1 file, read 2 files');
  assert.equal(foldSummary(fold.steps, mk(en)), 'Ran 2 commands, changed 1 file, read 2 files');
  assert.equal(fold.steps.filter((s) => s.error).length, 1);
  const end = items[4];
  assert.ok(end.kind === 'end');
  assert.equal(endLine(end.m, tr), 'Completed · took 15 min');
  assert.equal(endLine({ who: 'note', kind: 'turn', outcome: 'stopped', at: ago(1) }, tr), 'Stopped');
  // One that stopped on an error does not say "Done" (a line as it was in the ledger on 2026-12-13: outcome is done, reason is error)
  assert.equal(endLine({ who: 'note', kind: 'turn', outcome: 'done', reason: 'error', ms: 1547037, at: ago(1) }, tr), 'Stopped by an error · ran 25 min');
  assert.equal(endLine({ who: 'note', kind: 'turn', outcome: 'done', reason: 'answer', ms: 1547037, at: ago(1) }, tr), 'Completed · took 25 min');
  // Not working: no small text under your sentence
  assert.ok(items[0].kind === 'message' && items[0].receipt === undefined);
});

test('PD2 the step in progress is expanded at the bottom; under your sentence it is made clear whether work has started or is queued', () => {
  const d: any = {
    task_id: 't',
    turn_started_at: ago(10),
    messages: [{ who: 'you', via: 'pc', text: 'add one more', at: ago(4) }],
    commands: [{ command: 'npm test', at: ago(2) }],
    running: [{ command: 'npm test', since: ago(2) }],
    steps: [{ kind: 'agent', what: 'look up docs', at: ago(3) }],
  };
  const items = buildTimeline(d, { busy: true, window: 'open' });
  assert.equal(items.length, 2, 'a command that is running no longer appears in the collapsed row');
  assert.deepEqual(items[0].kind === 'message' && items[0].receipt, { kind: 'queued' });
  assert.ok(items[1].kind === 'live');
  assert.deepEqual(
    items[1].rows.map((r) => r.kind),
    ['run', 'agent'],
  );
  const started = buildTimeline({ task_id: 't', turn_started_at: ago(4), messages: [{ who: 'you', text: 'a', at: ago(4) }] }, { busy: true, window: 'open' });
  assert.deepEqual(started[0].kind === 'message' && started[0].receipt, { kind: 'started', at: ago(4) });
  // Stopped on the computer: not written
  const stopped = buildTimeline({ task_id: 't', turn_started_at: ago(4), messages: [{ who: 'you', text: 'a', at: ago(4) }] }, { busy: true, window: 'stopped' });
  assert.equal(stopped[0].kind === 'message' && stopped[0].receipt, undefined);
});

test('when the computer reports what it is doing right now, say so (thinking, writing an answer, editing a file, running a command), counted from that moment for writing and tools', () => {
  const open = { busy: true, window: 'open' } as const;
  const think: any = { task_id: 't', turn_started_at: ago(1), live: { phase: 'thinking', since: ago(1) } };
  assert.equal(heartbeat(think, open, now + 22_000, tr), 'Working · thinking · 1 min 22 s');
  const write: any = { task_id: 't', turn_started_at: ago(1), live: { phase: 'writing', since: new Date(now - 4000).toISOString(), text: 'I will first' } };
  assert.equal(heartbeat(write, open, now, tr), 'Working · writing · 4s');
  const edit: any = { task_id: 't', live: { phase: 'tool', since: new Date(now - 3000).toISOString(), tool: 'Edit', what: 'app.ts' } };
  assert.equal(heartbeat(edit, open, now, tr), 'Working · editing a file · 3s');
  assert.equal(heartbeat({ ...edit, live: { ...edit.live, tool: 'Bash' } }, open, now, tr), 'Working · command · 3s');
  assert.equal(heartbeat({ ...edit, live: { ...edit.live, tool: 'mcp__couchship__ask' } }, open, now, tr), 'Working · about to ask you · 3s');
  assert.equal(heartbeat({ ...edit, live: { ...edit.live, tool: 'mcp__x__y' } }, open, now, tr), 'Working · using a tool · 3s');
  // A command really running takes priority over the one being written
  assert.equal(heartbeat({ ...edit, running: [{ command: 'ls', since: ago(2) }] }, open, now, tr), 'Working · command · 2 min 0 s');
  assert.equal(heartbeat(edit, open, now, mk(en)), 'Working · editing a file · 3s');
});

test('PD3 heartbeat: what is running and for how long, with seconds; not shown when not working', () => {
  const run: any = { task_id: 't', running: [{ command: 'npm test', since: ago(2) }] };
  assert.equal(heartbeat(run, { busy: true, window: 'open' }, now, tr), 'Working · command · 2 min 0 s');
  const two: any = { task_id: 't', running: [{ command: 'a', since: ago(2) }, { command: 'b', since: ago(1) }] };
  assert.equal(heartbeat(two, { busy: true, window: 'open' }, now, tr), 'Running 2 commands · 2 min 0 s');
  const helper: any = { task_id: 't', steps: [{ kind: 'agent', at: ago(1) }] };
  assert.equal(heartbeat(helper, { busy: true, window: 'open' }, now, tr), '1 helper working · 1 min 0 s');
  const thinking: any = { task_id: 't', turn_started_at: ago(1) };
  assert.equal(heartbeat(thinking, { busy: true, window: 'open' }, now + 5000, tr), 'Working · 1 min 5 s');
  assert.equal(heartbeat(thinking, { busy: false, window: 'open' }, now, tr), null);
  assert.equal(heartbeat(thinking, { busy: true, window: 'closed' }, now, tr), null);
  assert.equal(durClock(3725, tr), '1 h 2 min');
  assert.equal(heartbeat(two, { busy: true, window: 'open' }, now, mk(en)), 'Running 2 commands · 2 min 0 s');
});

test('PD4 when the phone only gets the most recent sentences, steps earlier than the first sentence are not shown', () => {
  const d: any = {
    task_id: 't',
    earlier: 5,
    messages: [{ who: 'claude', text: 'Done', at: ago(5) }],
    commands: [{ command: 'old', at: ago(30) }, { command: 'new', at: ago(3) }],
  };
  const items = buildTimeline(d, { busy: false, window: 'open' });
  assert.deepEqual(
    items.map((i) => i.kind),
    ['message', 'fold'],
  );
  assert.ok(items[1].kind === 'fold' && items[1].steps.length === 1 && items[1].steps[0].command === 'new');
});

test('PD5 one more sentence arrives and one is dropped from the head: the earlier ones keep their ids, are recognized as the same item, and are not redrawn', () => {
  const at = (i: number) => new Date(Date.parse('2026-12-04T00:00:00Z') + i * 60_000).toISOString();
  const messages = Array.from({ length: 12 }, (_, i) => ({ who: i % 3 ? 'claude' : 'you', text: `sentence ${i}`, at: at(i) }));
  const commands = Array.from({ length: 6 }, (_, i) => ({ command: 'npm test', at: new Date(Date.parse(at(i * 2)) + 1000).toISOString() }));
  const d = { task_id: 't', messages, commands } as any;
  const a = buildTimeline(d, { busy: false, window: 'open' });
  const b = buildTimeline({ ...d, messages: [...messages.slice(1), { who: 'claude', text: 'new', at: at(12) }] }, { busy: false, window: 'open' });
  const ka = itemKeys(a);
  const kb = itemKeys(b);
  assert.equal(new Set(ka).size, ka.length, 'ids are unique');
  const kept = kb.filter((k) => ka.includes(k));
  // The collapsed steps are identified by the sentence before them: when the head sentence is dropped, the group right after it becomes the top group with a new id, and everything else is unchanged
  assert.equal(kept.length, a.length - 2, 'only the head sentence and the group right after it are gone');
  for (const k of kept) assert.ok(sameItem(a[ka.indexOf(k)], b[kb.indexOf(k)]), k);
  const other = buildTimeline({ ...d, commands: commands.map((c, i) => (i === 2 ? { ...c, error: true } : c)) }, { busy: false, window: 'open' });
  assert.equal(other.filter((x, i) => !sameItem(x, a[i])).length, 1, 'one step failed: only that row changed');
  assert.deepEqual(itemKeys(buildTimeline({ task_id: 't', messages: [messages[1], messages[1]] } as any, undefined)).length, 2);
});

test('time in the conversation: written only after a gap of 20+ minutes or a change of day; no "queued" under your words', () => {
  const at = (d: string) => new Date(`2026-12-0${d}`).toISOString();
  const now = new Date('2026-12-04T15:00:00').getTime();
  const m = (who: 'you' | 'claude', when: string) => ({ who, text: who, at: at(when) });
  const d: any = { task_id: 't', turn_started_at: at('4T14:00:00'), messages: [m('you', '1T09:05:00'), m('claude', '3T21:40:00'), m('you', '4T14:10:00'), m('claude', '4T14:12:00'), m('you', '4T14:50:00')] };
  const items = buildTimeline(d, { busy: true, window: 'open' });
  assert.deepEqual(timeMarks(items, now, tr), ['12/1 09:05', 'Yesterday 21:40', '14:10', undefined, '14:50']);
  // A sentence sent from the phone or the Mac client is recorded in the conversation only at the moment it is handed into the window: once recorded, "queued" is no longer written; only a sentence typed in the computer's own window is
  assert.equal((items.at(-1) as any).receipt, undefined);
  const typed = buildTimeline({ ...d, messages: [...d.messages.slice(0, -1), { ...m('you', '4T14:50:00'), via: 'pc' }] }, { busy: true, window: 'open' });
  assert.equal((typed.at(-1) as any).receipt?.kind, 'queued');
  const phoned = buildTimeline({ ...d, messages: [...d.messages.slice(0, -1), { ...m('you', '4T14:50:00'), via: 'phone' }] }, { busy: true, window: 'open' });
  assert.equal((phoned.at(-1) as any).receipt, undefined);
  const more = buildTimeline({ ...d, messages: [...d.messages, m('claude', '4T14:51:00')] }, { busy: true, window: 'open' });
  assert.ok(more.every((x) => x.kind !== 'message' || !x.receipt));
});

test('2.4 the sentence you sent from the phone sorts at the time it was sent (sent_at) and does not move after a few groups of commands with the time the window accepted it', () => {
  const T = Date.parse('2026-12-05T02:20:00Z');
  const iso = (s: number) => new Date(T + s * 1000).toISOString();
  const d: any = {
    task_id: 't',
    turn_started_at: iso(0),
    messages: [
      { who: 'you', via: 'phone', text: 'Edit README first', at: iso(0) },
      // Sent at 02:21:23; handed in only at 02:23:23 when the step the window had in hand finished
      { who: 'you', via: 'phone', text: 'Also check whether the GitHub intro needs changes', at: iso(203), sent_at: iso(83) },
      { who: 'claude', text: 'OK, I will wait for the subagent editing README to finish and then go over the whole GitHub draft myself', at: iso(212) },
    ],
    commands: [
      { command: 'rg README', at: iso(30) },
      { command: 'git diff', at: iso(120) },
      { command: 'npm test', at: iso(180) },
    ],
  };
  const items = buildTimeline(d, { busy: true, window: 'open' });
  const order = items.map((x) => (x.kind === 'message' ? x.m.text.slice(0, 4) : x.kind === 'fold' ? `fold${x.steps.length}` : x.kind));
  assert.deepEqual(order, ['Edit', 'fold1', 'Also', 'fold2', 'OK, '], 'what is done after it is folded under it as usual');
  // Ones without sent_at (older computers) sort by the time the window accepted them
  const old = buildTimeline({ ...d, messages: d.messages.map((m: any) => ({ ...m, sent_at: undefined })) }, { busy: true, window: 'open' });
  assert.deepEqual(old.map((x) => x.kind), ['message', 'fold', 'message', 'message']);
});

test('the checklist finished in the previous round stays where it was finished, collapsed into one line; unfinished ones and this round\'s still do not enter the conversation', () => {
  const done = { items: [{ id: '1', text: 'a', status: 'completed' }, { id: '2', text: 'b', status: 'completed' }], at: '2026-12-06T03:00:00.000Z' };
  const d = { task_id: 't', messages: [
    { who: 'you' as const, text: 'first item', at: '2026-12-06T02:50:00.000Z' },
    { who: 'claude' as const, text: 'finished', at: '2026-12-06T03:01:00.000Z' },
    { who: 'you' as const, text: 'second item', at: '2026-12-06T03:10:00.000Z' },
  ] };
  const items = buildTimeline(d, { busy: true, window: 'open', checklist: done, last_turn_at: '2026-12-06T03:10:01.000Z' });
  assert.deepEqual(items.map((x) => x.kind), ['message', 'list', 'message', 'message'], 'the collapsed checklist is at the time it was finished');
  assert.equal(staleChecklist({ checklist: done, last_turn_at: '2026-12-06T03:10:01.000Z' }), true);
  assert.equal(staleChecklist({ checklist: done, last_turn_at: '2026-12-06T02:55:00.000Z' }), false, 'still this round\'s');
  const half = { ...done, items: [done.items[0], { id: '2', text: 'b', status: 'in_progress' }] };
  assert.equal(staleChecklist({ checklist: half, last_turn_at: '2026-12-06T03:10:01.000Z' }), false, 'an unfinished one stays at the bottom as before');
});

// ---- Pictures Claude draws for people to see ----

const SVG = '<svg width="100%" viewBox="0 0 680 120" role="img"><title>Two layouts</title><rect class="c-blue" x="40" y="40" width="200" height="44" rx="8"/></svg>';
const drew = (min: number, title: string, more: Record<string, unknown> = { outcome: 'ok', code: SVG }) => ({ who: 'note', kind: 'drawing', text: title, at: ago(min), ...more });

test('DR1 a picture Claude drew is placed where it was drawn: after the sentence announcing it, before the work that follows and the next sentence', () => {
  const d: any = {
    task_id: 't',
    turn_started_at: ago(10),
    messages: [
      { who: 'you', via: 'pc', text: 'How should the dots be laid out?', at: ago(10) },
      { who: 'claude', mid: true, text: 'Here are the two layouts.', at: ago(9) },
      drew(9, 'dot_layouts'),
      { who: 'claude', mid: true, text: 'Now the time and amount.', at: ago(8) },
      drew(8, 'time_and_cost', { outcome: 'ok', code: '<div>right-aligned</div>' }),
    ],
    steps: [{ kind: 'read', file: 'HomeRows.tsx', at: ago(8.5) }],
  };
  const items = buildTimeline(d, { busy: true, window: 'open' });
  const shape = items.map((it) => (it.kind === 'message' ? (isDrawing(it.m) ? `img:${it.m.text}` : it.m.who) : it.kind));
  // The sentence and the picture at the same moment: sentence first, then picture (in the order the computer sent them); the files looked at between the two pictures come after the picture
  assert.deepEqual(shape, ['you', 'claude', 'img:dot_layouts', 'fold', 'claude', 'img:time_and_cost']);
  // The last item is a picture: the question card waiting for your answer is drawn below the whole conversation, right under this picture
  assert.equal(isDrawing((items.at(-1) as any).m), true);
  // Each item has its own stable id, and two pictures drawn in the same minute do not clash
  const keys = itemKeys(items);
  assert.equal(new Set(keys).size, keys.length);
  // No time is written above a picture row (it is not something someone said)
  const marks = timeMarks(items, now, tr);
  assert.equal(marks[2], undefined);
  assert.equal(marks[5], undefined);
});

test('DR2 ones too large or sent without content still take one row (a sentence is written there); other markers this version does not recognize are still not shown', () => {
  const d: any = {
    task_id: 't',
    messages: [
      { who: 'claude', text: 'Drawn.', at: ago(9) },
      drew(8, 'big_chart', { outcome: 'too_big' }),
      drew(7, '', { outcome: 'missing' }),
      { who: 'note', kind: 'sticker', outcome: 'ok', text: 'x', at: ago(6) },
    ],
  };
  const items = buildTimeline(d, { busy: false, window: 'open' });
  assert.deepEqual(items.map((it) => (it.kind === 'message' && it.m.who === 'note' ? it.m.outcome : it.kind)), ['message', 'too_big', 'missing']);
});

test('DR3 the newest three are drawn directly and earlier ones only on tap (the number of web components open at once on a page is limited)', () => {
  const d: any = { task_id: 't', messages: [5, 4, 3, 2, 1].map((n) => drew(n, `p${n}`)) };
  const items = buildTimeline(d, { busy: false, window: 'open' });
  const live = liveDrawings(items, 3);
  assert.deepEqual(items.map((it) => (it.kind === 'message' ? live.has(it.m) : null)), [false, false, true, true, true]);
  assert.equal(liveDrawings(items, 9).size, 5);
  assert.equal(liveDrawings(buildTimeline({ task_id: 't', messages: [{ who: 'claude', text: 'x', at: ago(1) }] } as any, undefined), 3).size, 0);
});

test('DR4 the computer pushes an identical detail again: the picture row is still the original object and not redrawn (otherwise every push would flash the picture and re-measure its height)', () => {
  const mk = () => ({ task_id: 't', seq: 3, messages: [{ who: 'claude', text: 'Here it is for you to see.', at: ago(9) }, drew(9, 'dot_layouts')] }) as any;
  const a = mk();
  const b = keepSame(a, { ...mk(), seq: 4 });
  assert.equal(b, a);
  // Another sentence arrives after it: the picture is still the same object
  const c = keepSame(a, { ...mk(), seq: 5, messages: [...mk().messages, { who: 'claude', text: 'Which one?', at: ago(8) }] }) as any;
  assert.equal(c.messages[1], a.messages[1]);
  const i1 = buildTimeline(a, undefined);
  const i2 = buildTimeline(c, undefined);
  assert.equal(sameItem(i1[1], i2[1]), true);
});

test('DR5 a push that sends only what is new (task.detail.append): the picture is appended after, and not a word of content is missing', () => {
  const have: any = { task_id: 't', seq: 7, messages: [{ who: 'claude', text: 'Here it is for you to see.', at: ago(9) }] };
  const next = applyDetailAppend(have, { type: 'task.detail.append', task_id: 't', base: 7, seq: 8, messages: { drop: 0, keep: 1, add: [drew(9, 'dot_layouts')] } }) as any;
  assert.equal(next.messages.length, 2);
  assert.equal(next.messages[1].code, SVG);
  assert.equal(isDrawing(next.messages[1]), true);
});

test('DR6 older computer side: the detail has no picture row at all, the conversation is as before, and not a word extra', () => {
  const d: any = { task_id: 't', messages: [{ who: 'you', via: 'pc', text: 'How should it be laid out?', at: ago(3) }, { who: 'claude', text: 'See the picture on the computer.', at: ago(2) }] };
  assert.deepEqual(buildTimeline(d, { busy: false, window: 'open' }).map((it) => it.kind), ['message', 'message']);
});

test('a lone picture sorts at the moment Send was tapped, and ordering and the written time follow that moment (a later sentence is not placed before it)', () => {
  const T = Date.parse('2026-12-09T02:00:00Z');
  const iso = (s: number) => new Date(T + s * 1000).toISOString();
  // The picture was sent at second 0 and only recorded by the computer at second 40; the window did one step in between
  const pic: any = { who: 'you', via: 'phone', text: 'I sent a file from my phone: .phone-inbox/photo.jpg (image/jpeg, 293 KB). Look only.', at: iso(40) };
  const d: any = { task_id: 't', messages: [{ who: 'claude', text: 'ok', at: iso(-60) }, pic], commands: [{ command: 'ls', at: iso(20) }] };
  const placeAt = new Map([[pic, T + 1000]]);
  const items = buildTimeline(d, { busy: true, window: 'open' }, placeAt);
  const k = items.findIndex((x) => x.kind === 'message' && x.m === pic);
  assert.ok(k >= 0 && items[k + 1]?.kind === 'fold', 'the picture is placed before that step');
  assert.equal(itemAt(items[k], placeAt), T + 1000);
  const times = items.map((x) => itemAt(x, placeAt)).filter(Number.isFinite);
  assert.deepEqual(times, [...times].sort((a, b) => a - b), 'the times in this column go from early to late: a sentence sent at 10 seconds is placed after the picture');
  assert.equal(itemAt(items[k]), T + 40_000, 'without placeAt it is still the moment the computer recorded');
});

// Appearing as it is written: after writing finishes, that sentence enters the conversation a second or two later, and in between the text is kept as it was (simulator screen recording: the whole text first vanished and only popped out after more than a second)
test('the text being written is kept until its sentence has entered the conversation', () => {
  // Writing: draw whatever the computer reports
  let h = holdLive(undefined, 'First part', '', 1000);
  assert.equal(h?.text, 'First part');
  h = holdLive(h, 'First part, then more', '', 1700);
  assert.equal(h?.text, 'First part, then more');
  // Finished writing, the computer no longer reports it, and the conversation does not have the sentence yet: keep drawing it
  h = holdLive(h, undefined, '', 2400);
  assert.equal(h?.text, 'First part, then more');
  h = holdLive(h, undefined, '', 4000);
  assert.equal(h?.text, 'First part, then more');
  // The sentence entered the conversation (Claude's last sentence changed): drop it, not drawn twice
  assert.equal(holdLive(h, undefined, '2026-12-09T11:24:25Z|7', 4100), undefined);
});

test('the kept text never gets its sentence: dropped when the time is up; nothing that was never written appears from nowhere', () => {
  const h = holdLive(undefined, 'half written', 'a|3', 1000);
  assert.equal(holdLive(h, undefined, 'a|3', 1000 + LIVE_HOLD_MS)?.text, 'half written');
  assert.equal(holdLive(h, undefined, 'a|3', 1001 + LIVE_HOLD_MS), undefined);
  assert.equal(holdLive(undefined, undefined, 'a|3', 5000), undefined);
});

test('the previous sentence has just entered the conversation and the next part starts being written: draw the new part, and it is kept as well once written', () => {
  let h = holdLive(undefined, 'First look at the file', '', 1000);
  h = holdLive(h, undefined, 'a|6', 2000); // entered the conversation
  assert.equal(h, undefined);
  h = holdLive(h, 'Done looking, the conclusion is', 'a|6', 9000);
  assert.equal(h?.text, 'Done looking, the conclusion is');
  h = holdLive(h, undefined, 'a|6', 9500);
  assert.equal(h?.text, 'Done looking, the conclusion is');
  // When not a word changed it is still the original one (no pointless redraw)
  const same = holdLive(h, undefined, 'a|6', 9600);
  assert.equal(same, h);
});
