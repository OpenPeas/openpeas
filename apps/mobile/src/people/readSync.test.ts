// How far read (readSync.ts): tell on opening, batch new arrivals into one per second while open, and tell the server the mailbox number at the same time; how the unread count increases and decreases; the person whose conversation is open in the foreground makes no sound.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quietPeerTeller, readSync, unreadOnMessage, unreadOnRead, type Mark } from './readSync.ts';

/** Fake clock: advanced manually */
function clock() {
  let t = 0;
  const due: { at: number; f: () => void; id: number }[] = [];
  let n = 0;
  return {
    setTimer: (f: () => void, ms: number) => {
      const id = ++n;
      due.push({ at: t + ms, f, id });
      return id;
    },
    clearTimer: (id: unknown) => {
      const i = due.findIndex((d) => d.id === id);
      if (i >= 0) due.splice(i, 1);
    },
    async tick(ms: number) {
      t += ms;
      for (const d of due.filter((x) => x.at <= t)) {
        due.splice(due.indexOf(d), 1);
        d.f();
      }
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
    },
  };
}

function setup(marks: Record<string, Mark>) {
  const told: [string, string][] = [];
  const seen: [number, string][] = [];
  const c = clock();
  let latest = 'm1';
  const rs = readSync({
    mark: async (peer, upto) => marks[upto ?? latest] ?? null,
    tell: async (peer, id) => void told.push([peer, id]),
    pushSeen: async (s, peer) => void seen.push([s, peer]),
    setTimer: c.setTimer,
    clearTimer: c.clearTimer,
  });
  return { rs, told, seen, c, setLatest: (id: string) => (latest = id) };
}

const flush = () => new Promise((r) => setImmediate(r));

test('open a conversation: tell other devices at once about the last message seen, and tell the server which mailbox number was seen', async () => {
  const s = setup({ m1: { msg_id: 'm1', seq: 7 } });
  await s.rs.opened('a');
  assert.deepEqual(s.told, [['a', 'm1']]);
  assert.deepEqual(s.seen, [[7, 'a']]);
});

test('new arrivals while open: batched once per second, reporting only the last message', async () => {
  const s = setup({ m1: { msg_id: 'm1', seq: 7 }, m3: { msg_id: 'm3', seq: 9 } });
  s.rs.arrived('a');
  s.rs.arrived('a');
  await s.c.tick(500);
  s.setLatest('m3');
  s.rs.arrived('a');
  assert.deepEqual(s.told, []);
  await s.c.tick(500);
  assert.deepEqual(s.told, [['a', 'm3']]);
  assert.deepEqual(s.seen, [[9, 'a']]);
  // Another message: batch again
  s.rs.arrived('a');
  await s.c.tick(1000);
  assert.equal(s.told.length, 2);
});

test('conversation closed before 1 second: report at once, nothing lost; on opening the pending one is merged', async () => {
  const s = setup({ m1: { msg_id: 'm1', seq: 7 } });
  s.rs.arrived('a');
  s.rs.closed('a');
  await flush();
  assert.deepEqual(s.told, [['a', 'm1']]);
  await s.c.tick(1000);
  assert.equal(s.told.length, 1);
  s.rs.arrived('b');
  await s.rs.opened('b');
  await s.c.tick(1000);
  assert.deepEqual(s.told.slice(1), [['b', 'm1']]);
});

test('seen up to a message in a task window: what is reported is that message and the number up to it; a mismatch is not sent', async () => {
  const s = setup({ m2: { msg_id: 'm2', seq: 8 } });
  await s.rs.seen('a', 'm2');
  await s.rs.seen('a', 'm_none');
  assert.deepEqual(s.told, [['a', 'm2']]);
  assert.deepEqual(s.seen, [[8, 'a']]);
});

test('mailbox number 0 (only backfilled old chat and what was just said on this device): do not call the server', async () => {
  const s = setup({ m1: { msg_id: 'm1', seq: 0 } });
  await s.rs.opened('a');
  assert.deepEqual(s.told, [['a', 'm1']]);
  assert.deepEqual(s.seen, []);
});

test('unread count: not increased for the open conversation, backfilled old chat or what I said myself; anything else adds one', () => {
  assert.equal(unreadOnMessage(2, { dir: 'in', open: false }), 3);
  assert.equal(unreadOnMessage(undefined, { dir: 'in', open: false }), 1);
  assert.equal(unreadOnMessage(2, { dir: 'in', open: true }), 2);
  assert.equal(unreadOnMessage(2, { dir: 'in', open: false, history: true }), 2);
  assert.equal(unreadOnMessage(2, { dir: 'out', open: false }), 2);
});

test('seen on another device: clear only up to the message it names (however many remain after it stay), the count never grows; a mismatch clears all', () => {
  assert.equal(unreadOnRead(3, 1), 1);
  assert.equal(unreadOnRead(3, 0), 0);
  assert.equal(unreadOnRead(1, 4), 1);
  assert.equal(unreadOnRead(3, null), 0);
  assert.equal(unreadOnRead(3, undefined), 0);
});

test('tell native whose conversation is open in the foreground (new messages from that person make no sound and show no banner); going to the background or closing the conversation says none; do not repeat when unchanged', () => {
  const said: (string | null)[] = [];
  const tell = quietPeerTeller((p) => said.push(p));
  tell('a', true);
  tell('a', true);
  tell('a', false);
  tell('a', true);
  tell(null, true);
  tell('b', false);
  assert.deepEqual(said, ['a', null, 'a', null]);
});
