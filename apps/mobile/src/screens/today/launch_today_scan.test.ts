// Ignore, Don't mention again and the like count only when the PC replies applied; when only msg.ack arrives (the PC received it but has not handled it) write "Sent, waiting for the PC to confirm", never "Ignored".
// The judgment is written in TodayScreen.tsx (node cannot load it), so the source is read and checked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const src = readFileSync(path.join(here, 'TodayScreen.tsx'), 'utf8');

test('TDS-1 with only msg.ack (acked), no done-type text such as "Ignored / Chose do not mention again" is shown', () => {
  const m = src.match(/\} else if \(([^)]*)\) \{\s*const label = \{ start: 'doneStarted'/);
  assert.ok(m, 'cannot find the branch that shows "done"');
  assert.doesNotMatch(m![1], /acked/, `the condition for "done" contains acked: ${m![1]}`);
});
