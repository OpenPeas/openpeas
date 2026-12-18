// Algorithm for people in a window, checked against the two fixed example sets defined by the protocol (docs/protocol/samples/people/window/): the computer core and plugin use the same ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atLine, lastMineOf, changePlain, changesOf, peopleIn, peopleOut, stateOf, windowOf, type Said } from './window.ts';

const DIR = join(import.meta.dirname, '../../../../docs/protocol/samples/people/window');
const read = (f: string) => JSON.parse(readFileSync(join(DIR, f), 'utf8'));
const P = read('people.json');
const changes = P.changes.flatMap((c: any) => changesOf(c.msg_id, c.body, c.server_ms, 0));
const projectOf = (id: string) => P.tasks.find((t: any) => t.task_id === id)?.project as string | undefined;

test('who is in which window, how they were added, who was removed: exactly per the fixed examples', () => {
  for (const x of P.expect.people) {
    const w = { task_id: x.task_id, project: projectOf(x.task_id) };
    const by = (a: { peer: string }, b: { peer: string }) => (a.peer < b.peer ? -1 : 1);
    assert.deepEqual(peopleIn(changes, w, x.at_ms).sort(by), [...x.in].sort(by), `${x.task_id} ${x.at_ms}`);
    assert.deepEqual(peopleOut(changes, w, x.at_ms).sort(), [...x.out].sort(), `${x.task_id} ${x.at_ms} removed`);
  }
  // Arrival order does not matter: reversed gives the same result
  const back = [...changes].reverse();
  for (const x of P.expect.people) assert.deepEqual(peopleIn(back, { task_id: x.task_id, project: projectOf(x.task_id) }, x.at_ms), peopleIn(changes, { task_id: x.task_id, project: projectOf(x.task_id) }, x.at_ms));
});

test('which window a message is placed in: exactly per the fixed examples (a window written in by others is not accepted, and messages after removal do not enter)', () => {
  const said: Said[] = P.messages.map((m: any) => ({ msg_id: m.msg_id, peer: m.peer, dir: m.from_account === P.me ? 'out' : 'in', server_ms: m.server_ms, created_ms: m.server_ms, window: m.body.window, context: m.body.context, reply_to: m.body.reply_to }));
  const link = new Map<string, any>(P.links.map((l: any) => [l.ask_id, l]));
  const ctx = { changes, projectOf, askWindow: (a: string) => { const l = link.get(a); return l?.role === 'sender' ? l.origin_task_id : l?.task_id; }, message: (id: string) => said.find((m) => m.msg_id === id) };
  for (const m of said) assert.equal(windowOf(m, ctx), P.expect.window_of[m.msg_id], `${m.msg_id}`);
});

test('his direct reply in contacts: placed after my last message, counts only within 24 hours and if he was in that window at the time (the phone section of the fixed examples)', () => {
  const said: Said[] = [...P.messages, ...P.phone.messages].map((m: any) => ({ msg_id: m.msg_id, peer: m.peer, dir: m.from_account === P.me ? 'out' : 'in', server_ms: m.server_ms, created_ms: m.server_ms, window: m.body.window, context: m.body.context, reply_to: m.body.reply_to }));
  const link = new Map<string, any>(P.links.map((l: any) => [l.ask_id, l]));
  const ctx = { changes, projectOf, askWindow: (a: string) => { const l = link.get(a); return l?.role === 'sender' ? l.origin_task_id : l?.task_id; }, message: (id: string) => said.find((m) => m.msg_id === id), lastMine: lastMineOf(said) };
  for (const m of said) assert.equal(windowOf(m, ctx), { ...P.expect.window_of, ...P.phone.window_of }[m.msg_id], m.msg_id);
  // My message has not reached the server: he has not seen it, so it does not count as him replying to it
  const out: Said = { msg_id: 'o', peer: 'p', dir: 'out', server_ms: null, created_ms: 5, window: { task_id: 't' } };
  assert.equal(lastMineOf([out])({ msg_id: 'i', peer: 'p', dir: 'in', server_ms: 9, created_ms: 9 }), undefined);
});

test('replies pointing at each other do not loop forever', () => {
  const a: Said = { msg_id: 'a', peer: 'p', dir: 'in', server_ms: 1, created_ms: 1, reply_to: 'b' };
  const b: Said = { ...a, msg_id: 'b', reply_to: 'a' };
  assert.equal(windowOf(a, { changes: [], projectOf: () => undefined, askWindow: () => undefined, message: (id) => (id === 'a' ? a : b) }), null);
});

test('leading @: same examples as the plugin and computer core, exactly', () => {
  const L = read('at-lines.json');
  for (const c of L.cases) {
    const got = atLine(c.line, c.names ?? L.names);
    assert.equal(got?.name ?? null, c.name, JSON.stringify(c.line));
    if (c.name !== null) assert.equal(got!.text, c.text, JSON.stringify(c.line));
  }
  assert.deepEqual(atLine('@Alice are you there', ['Alice', 'Bob', 'Alice'])?.who, [0, 2], 'both of the same name are given, the caller decides');
});

test('my tap: a phone with a slow clock still ranks later; adding to the whole project carries the computer and project ids, removal does not; people not written are left alone', () => {
  const had = changesOf('m_1', { scope: 'task', task_id: 't', peers: ['a'], created_at: new Date(5_000_000).toISOString() }, 5_000_000, 0);
  const off = changePlain(had, { scope: 'window', task_id: 't', remove: ['a'] }, 1_000_000);
  assert.equal(Date.parse(off.created_at as string), 5_000_001);
  assert.deepEqual([off.scope, off.task_id, off.peers, off.removed], ['task', 't', [], ['a']]);
  assert.equal(stateOf([...had, ...changesOf('m_2', off, null, 0)], { task_id: 't' }, 'a').in, false);
  const all = changePlain([], { scope: 'project', project: 'X', project_id: 'p_1', device_id: 'd_1', add: ['a'] }, 9);
  assert.deepEqual([all.scope, all.project, all.project_id, all.device_id, all.peers, 'removed' in all], ['project', 'X', 'p_1', 'd_1', ['a'], false]);
  assert.equal('project_id' in changePlain([], { scope: 'project', project: 'X', project_id: 'p_1', device_id: 'd_1', remove: ['a'] }, 9), false);
  // Bad or unrecognized ones do not count; one both added and removed in the same entry counts as removed
  assert.deepEqual(changesOf('m', { scope: 'x', task_id: 't', peers: ['a'] }, 1, 0), []);
  assert.deepEqual(changesOf('m', { scope: 'task', peers: ['a'] }, 1, 0), []);
  assert.deepEqual(changesOf('m', { scope: 'task', task_id: 't', peers: ['a', 3, ''], removed: ['a'] }, 1, 0).map((c) => [c.peer, c.added]), [['a', false]]);
});
