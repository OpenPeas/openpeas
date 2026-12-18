import test from 'node:test';
import assert from 'node:assert/strict';
import { addMove, withTierLines, type TierMove } from './tierLog.ts';
import type { ChatMsg } from './repo.ts';

const tr = (k: string) => k;
const say = (at: number) => ({ msg_id: `m${at}`, peer: 'a', dir: 'in', type: 'chat.say', text: 'x', server_ms: at, created_ms: at }) as unknown as ChatMsg;
const show = (msgs: ChatMsg[], log: TierMove[] | undefined, more = false) => withTierLines('a', msgs, log, more, tr).map((m) => (m.type === 'x.note' ? m.text : m.msg_id));

test('record an entry: never chosen counts as "clone reception", no entry if nothing really changed, at most 50 entries kept', () => {
  assert.equal(addMove(undefined, undefined, 'receive', 1), undefined);
  assert.deepEqual(addMove(undefined, undefined, 'me', 1), [{ at: 1, from: 'receive', to: 'me' }]);
  let log: TierMove[] | undefined;
  for (let i = 0; i < 60; i++) log = addMove(log, i % 2 ? 'me' : 'receive', i % 2 ? 'receive' : 'me', i);
  assert.equal(log?.length, 50);
  assert.equal(log?.[49].at, 59);
});

test('merge into the main thread by time, each of the five kinds has its own text', () => {
  const log: TierMove[] = [{ at: 2, from: 'receive', to: 'me' }, { at: 4, from: 'me', to: 'receive' }, { at: 6, from: 'receive', to: 'receive_work' }, { at: 8, from: 'receive_work', to: 'receive' }, { at: 10, from: 'receive', to: 'me' }, { at: 12, from: 'me', to: 'receive_work' }];
  assert.deepEqual(show([1, 3, 5, 7, 9, 11].map(say), log), ['m1', 'clone.movedMe', 'm3', 'clone.movedOn', 'm5', 'clone.movedWork', 'm7', 'clone.movedReceive', 'm9', 'clone.movedMe', 'm11', 'clone.movedOnWork']);
});

test('switching back and forth with nobody speaking in between: keep only the final state, and nothing at all if switched back to the original', () => {
  const back: TierMove[] = [{ at: 2, from: 'receive', to: 'me' }, { at: 3, from: 'me', to: 'receive' }];
  assert.deepEqual(show([say(1)], back), ['m1']);
  assert.deepEqual(show([say(1)], [...back, { at: 4, from: 'receive', to: 'receive_work' }]), ['m1', 'clone.movedWork']);
  // after switching back someone spoke, and a later switch appears as usual
  assert.deepEqual(show([say(1), say(5)], [...back, { at: 6, from: 'receive', to: 'me' }]), ['m1', 'm5', 'clone.movedMe']);
});

test('earlier entries not yet loaded: older ones are not shown yet; also fine when never switched and nothing was said', () => {
  const log: TierMove[] = [{ at: 2, from: 'receive', to: 'me' }];
  assert.deepEqual(show([say(5)], log, true), ['m5']);
  assert.deepEqual(show([say(5)], log), ['clone.movedMe', 'm5']);
  assert.deepEqual(show([], log), ['clone.movedMe']);
  assert.deepEqual(show([say(5)], undefined), ['m5']);
});
