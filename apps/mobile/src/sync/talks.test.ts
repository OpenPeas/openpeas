// After leaving the app and coming back, the conversation first shows the stored copy; when the computer's copy arrives it is merged in, and anything stored that is earlier is still kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SyncCore } from './core.ts';
import type { TaskDetail } from './ledger.ts';

const at = (i: number) => new Date(Date.parse('2026-12-07T00:00:00Z') + i * 1000).toISOString();
const msgs = (from: number, to: number) => Array.from({ length: to - from }, (_, k) => ({ who: 'claude' as const, text: `Line ${from + k}`, at: at(from + k) }));

function core(): SyncCore {
  return new SyncCore({ now: () => Date.parse('2026-12-07T01:00:00Z'), send: () => {} } as never);
}

test('relaunch: before the copy from the computer arrives show the stored one; when it arrives merge it in, and the earlier stored part is not lost', () => {
  const c = core();
  c.importState({ ledger: null, lastSeen: 0, pending: [], talks: { t1: { task_id: 't1', messages: msgs(0, 50), earlier: 0 } } });
  assert.equal(c.detailView('t1')?.messages?.length, 50, 'there from the moment it opens');
  const fresh: TaskDetail = { task_id: 't1', messages: msgs(20, 60), earlier: 20 };
  (c as unknown as { setDetail: (id: string, d: TaskDetail) => void }).setDetail('t1', fresh);
  const v = c.detailView('t1')!;
  assert.equal(v.messages?.length, 60);
  assert.equal((v.messages![0] as { text: string }).text, 'Line 0');
  assert.equal(v.earlier, 0);
});
