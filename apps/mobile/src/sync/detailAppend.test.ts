// Task detail sends only additions (task.detail.append): how the phone side joins them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyDetailAppend, type TaskDetail } from './ledger.ts';

const sample = (name: string) => JSON.parse(readFileSync(new URL(`../../../../docs/protocol/samples/sync/${name}.json`, import.meta.url), 'utf8'));

const m = (text: string, at: string) => ({ who: 'claude' as const, text, at });

const base: TaskDetail = {
  task_id: 't1',
  seq: 7,
  started_at: 'a',
  running: [{ command: 'npm test', since: 's' }],
  messages: [m('one', '1'), m('two', '2'), m('three', '3')],
  commands: [{ command: 'ls', at: '1' }],
  earlier: 0,
};

test('it connects: first drop the first `drop` entries, keep the first `keep`, join `add`; other fields are replaced, and null means gone', () => {
  const d = applyDetailAppend(base, {
    type: 'task.detail.append', task_id: 't1', base: 7, seq: 8,
    messages: { drop: 1, keep: 1, add: [m('three (shortened)', '3'), m('four', '4')] },
    running: null,
    earlier: 1,
    turn_done_at: 'x',
  });
  assert.ok(d);
  assert.equal(d.seq, 8);
  assert.deepEqual(d.messages?.map((x) => x.text), ['two', 'three (shortened)', 'four']);
  assert.equal(d.running, undefined);
  assert.equal(d.earlier, 1);
  assert.equal(d.turn_done_at, 'x');
  assert.deepEqual(d.commands, base.commands, 'a list not carried is unchanged');
  assert.equal(d.started_at, 'a');
  assert.deepEqual(base.messages?.length, 3, 'the original copy is left alone');
});

test('it does not connect: base is not the sequence number in hand, or the copy in hand has no sequence number: both return null (the whole copy is needed)', () => {
  assert.equal(applyDetailAppend(base, { type: 'task.detail.append', task_id: 't1', base: 6, seq: 7 }), null);
  assert.equal(applyDetailAppend({ ...base, seq: undefined }, { type: 'task.detail.append', task_id: 't1', base: 7, seq: 8 }), null);
  assert.equal(applyDetailAppend(undefined, { type: 'task.detail.append', task_id: 't1', base: 7, seq: 8 }), null);
});

test('the list was not there before: join onto empty', () => {
  const d = applyDetailAppend({ task_id: 't1', seq: 1 }, { type: 'task.detail.append', task_id: 't1', base: 1, seq: 2, steps: { drop: 0, keep: 0, add: [{ kind: 'read', file: 'a.ts', at: '1' }] } });
  assert.equal(d?.steps?.length, 1);
});

test('sample task.detail.append joined onto the detail with sequence number 7', () => {
  const whole = { ...sample('task.detail'), seq: 7 } as TaskDetail;
  const a = sample('task.detail.append');
  const msgs = Array.from({ length: 41 }, (_, i) => m(`Line ${i}`, String(i)));
  const d = applyDetailAppend({ ...whole, messages: msgs }, a);
  assert.ok(d);
  assert.equal(d.seq, 8);
  assert.equal(d.messages?.length, 41);
  assert.equal(d.messages?.[0].text, 'Line 1');
  assert.equal(d.messages?.at(-1)?.text, 'All tests pass.');
  assert.deepEqual(d.running, []);
  assert.equal(d.earlier, 13);
});

// A sentence being written sends only the added characters (text_add), not everything written so far each time; old PCs that send the whole passage still work as before.
test('a sentence being written: the whole passage first, then only added characters, joined at the end; a phase change and dismissal work as usual', () => {
  let d = applyDetailAppend(base, { type: 'task.detail.append', task_id: 't1', base: 7, seq: 8, live: { phase: 'writing', since: 's1', text: 'Let me' } });
  assert.equal(d?.live?.text, 'Let me');
  d = applyDetailAppend(d ?? undefined, { type: 'task.detail.append', task_id: 't1', base: 8, seq: 9, live: { phase: 'writing', since: 's1', text_add: ' look😀' } });
  assert.deepEqual(d?.live, { phase: 'writing', since: 's1', text: 'Let me look😀' });
  d = applyDetailAppend(d ?? undefined, { type: 'task.detail.append', task_id: 't1', base: 9, seq: 10, live: { phase: 'writing', since: 's1', text_add: ' at the code.' } });
  assert.equal(d?.live?.text, 'Let me look😀 at the code.');
  assert.equal((d?.live as Record<string, unknown>).text_add, undefined, 'the copy in hand does not keep text_add');
  // Start calling a tool: the whole is replaced, no more text
  d = applyDetailAppend(d ?? undefined, { type: 'task.detail.append', task_id: 't1', base: 10, seq: 11, live: { phase: 'tool', since: 's2', tool: 'Edit', what: 'app.ts' } });
  assert.deepEqual(d?.live, { phase: 'tool', since: 's2', tool: 'Edit', what: 'app.ts' });
  // This step is done: dismissed, and the sentence goes into messages
  d = applyDetailAppend(d ?? undefined, { type: 'task.detail.append', task_id: 't1', base: 11, seq: 12, live: null, messages: { drop: 0, keep: 3, add: [m('Let me look😀 at the code.', '4')] } });
  assert.equal(d?.live, undefined);
  assert.equal(d?.messages?.length, 4);
  assert.deepEqual(base.live, undefined, 'the original copy is left alone');
});
