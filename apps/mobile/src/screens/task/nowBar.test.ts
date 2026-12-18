// "Running" is fixed above the composer and always two lines; what the second line writes and whether this block shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { barShows, nowPieces, secondLine } from './nowBar.ts';

const T0 = Date.parse('2026-12-07T15:00:00Z');
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const list = (doing?: string): any => ({ at: at(0), items: [{ id: '1', text: 'read code', status: 'completed' }, { id: '2', text: doing ?? 'edit', status: doing ? 'in_progress' : 'pending' }] });

test('a running command writes that command; several running at once write the newest plus "N more waiting"', () => {
  const one: any = { task_id: 't', running: [{ command: 'npm test', since: at(5) }] };
  assert.deepEqual(secondLine(one, null), { kind: 'run', text: 'npm test', more: 0 });
  const two: any = { task_id: 't', running: [{ command: 'b', since: at(9) }, { command: 'a', since: at(5) }] };
  assert.deepEqual(secondLine(two, null), { kind: 'run', text: 'b', more: 1 });
  // A multi-line command is squashed into one line (truncation is done by the UI)
  const multi: any = { task_id: 't', running: [{ command: 'cat <<EOF\nhi\nEOF', since: at(5) }] };
  assert.equal(secondLine(multi, null).kind === 'run' && (secondLine(multi, null) as any).text, 'cat <<EOF hi EOF');
});

test('a helper at work writes the helper line', () => {
  const d: any = { task_id: 't', steps: [{ kind: 'agent', at: at(1), what: 'check login' }, { kind: 'agent', at: at(3), what: 'check payment' }, { kind: 'agent', at: at(0), what: 'finished earlier', done_at: at(2) }] };
  assert.deepEqual(secondLine(d, null), { kind: 'agent', text: 'check payment', more: 1 });
});

test('when none of these, write what was done this turn (counting only this turn); if nothing was done, write the step in progress on the checklist; if not even that, leave empty', () => {
  const ran: any = { task_id: 't', turn_started_at: at(0), commands: [{ command: 'old', at: at(-60) }, { command: 'git status', at: at(4) }], steps: [{ kind: 'read', at: at(2), file: 'a.ts' }, { kind: 'edit', at: at(-30), file: 'old.ts' }] };
  assert.deepEqual(secondLine(ran, list('fix home page')), {
    kind: 'sum',
    steps: [
      { kind: 'run', at: at(4), command: 'git status' },
      { kind: 'read', at: at(2), file: 'a.ts', what: undefined },
    ],
  });
  // Turn start time unknown: no step counts
  assert.deepEqual(secondLine({ ...ran, turn_started_at: undefined }, list('fix home page')), { kind: 'step', text: 'fix home page' });
  // What ran last turn does not count for this turn
  const before: any = { task_id: 't', turn_started_at: at(0), commands: [{ command: 'old', at: at(-60) }] };
  assert.deepEqual(secondLine(before, list('fix home page')), { kind: 'step', text: 'fix home page' });
  assert.deepEqual(secondLine(before, list()), { kind: 'none' });
  assert.deepEqual(secondLine(undefined, null), { kind: 'none' });
});

test('tapping opens the page that lists all of them', () => {
  const d: any = { task_id: 't', running: [{ command: 'a', since: at(1) }, { command: 'b', since: at(2) }], steps: [{ kind: 'agent', at: at(1), what: 'check login' }] };
  assert.deepEqual(nowPieces(d, null), [
    { kind: 'run', text: 'a' },
    { kind: 'run', text: 'b' },
    { kind: 'agent', text: 'check login' },
  ]);
  const ran: any = { task_id: 't', turn_started_at: at(0), commands: [{ command: 'git log\n--oneline', at: at(4) }] };
  assert.deepEqual(nowPieces(ran, null), [{ kind: 'ran', text: 'git log\n--oneline' }]);
  assert.deepEqual(nowPieces(undefined, null), []);
});

test('when a tool call is being written, write the file to change or the command to run; while it is not yet known which, carry on as before', () => {
  const d: any = { task_id: 't', turn_started_at: at(0), live: { phase: 'tool', since: at(3), tool: 'Edit', what: 'app.ts' }, commands: [{ command: 'ls', at: at(1) }] };
  assert.deepEqual(secondLine(d, null), { kind: 'prep', text: 'app.ts' });
  assert.deepEqual(nowPieces(d, null), [{ kind: 'step', text: 'app.ts' }]);
  const blank: any = { ...d, live: { phase: 'tool', since: at(3), tool: 'Edit' } };
  assert.equal(secondLine(blank, null).kind, 'sum');
  // A running command takes priority over the one being written
  assert.equal(secondLine({ ...d, running: [{ command: 'npm test', since: at(2) }] }, null).kind, 'run');
});

test('shows only while running or with the just-sent line drawn ahead; does not show when waiting for your decision, stopped in the computer window, offline, or when the first line cannot be written', () => {
  const on = { running: true, early: false, card: false, inWindow: false, offline: false, line: true };
  assert.equal(barShows(on), true);
  assert.equal(barShows({ ...on, running: false }), false); // finished, stopped
  assert.equal(barShows({ ...on, running: false, early: true }), true); // shown on the spot when send is tapped
  assert.equal(barShows({ ...on, card: true }), false);
  assert.equal(barShows({ ...on, inWindow: true }), false);
  assert.equal(barShows({ ...on, offline: true }), false);
  assert.equal(barShows({ ...on, line: false }), false);
});
