// Review item 5 and two of the "change together" items: the computer list and the time they last spoke, once read back, must be subscribable and change along; a failed read records no time; switching accounts clears them;
// a computer in the account that this phone never connected to counts as "not connected yet", not asleep.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makePcCache, pcStateFrom, type PcDevice } from './incomingPcCore.ts';

const tick = () => new Promise((r) => setTimeout(r, 0));

function rig() {
  let account: string | null = 'a_me';
  let list: { devices: PcDevice[] } | null = null;
  let heard: number | null = null;
  let calls = 0;
  let changed = 0;
  const c = makePcCache({
    account: () => account,
    listOf: async () => (calls++, list),
    lastHeard: async () => heard,
    changed: () => void changed++,
  });
  return { c, setAccount: (x: string | null) => (account = x), setList: (x: typeof list) => (list = x), setHeard: (x: number | null) => (heard = x), calls: () => calls, changed: () => changed };
}

test('a changed re-read: version goes up by one and subscribers are notified (the open page changes along)', async () => {
  const r = rig();
  let told = 0;
  r.c.subscribe(() => void told++);
  r.setList({ devices: [{ device_id: 'd1', kind: 'pc', name: 'Office Mac', caps: ['ask/1'] }] });
  assert.equal(r.c.accountPcs(1_000), null, 'first give the last value read (none yet)');
  await tick();
  assert.deepEqual(r.c.accountPcs(1_000), { account: 'a_me', has: true, names: { d1: 'Office Mac' } });
  assert.equal(r.c.rev(), 1);
  assert.equal(told, 1);
  assert.equal(r.changed(), 1);
  // the same value read again does not notify
  r.c.accountPcs(100_000);
  await tick();
  assert.equal(r.c.rev(), 1);
});

test('a failed read records no time: read again right away next time', async () => {
  const r = rig();
  r.setList(null);
  r.c.accountPcs(1_000);
  await tick();
  r.c.accountPcs(2_000);
  await tick();
  assert.equal(r.calls(), 2, 'the failed read does not count, still read again within a minute');
  r.setList({ devices: [] });
  r.c.accountPcs(3_000);
  await tick();
  r.c.accountPcs(4_000);
  await tick();
  assert.equal(r.calls(), 3, 'the read succeeded, no more reads within a minute');
});

test('the last time they spoke: notify when a re-read changes; a failed read records no time', async () => {
  const r = rig();
  r.setHeard(null);
  assert.equal(r.c.heardAt('a_li', 1_000), undefined);
  await tick();
  r.setHeard(5_000);
  r.c.heardAt('a_li', 1_100);
  await tick();
  assert.equal(r.c.heardAt('a_li', 1_200), 5_000, 'the failed read recorded no time, read again after 100 ms');
  assert.equal(r.c.rev(), 1);
});

test('switching accounts: the computer list is cleared', async () => {
  const r = rig();
  r.setList({ devices: [{ device_id: 'd1', kind: 'pc', caps: ['ask/1'] }] });
  r.c.accountPcs(1_000);
  await tick();
  assert.ok(r.c.accountPcs(1_000));
  r.setAccount('a_other');
  r.setList(null);
  assert.equal(r.c.accountPcs(2_000), null);
});

test('whether there is a computer, whether connected, asleep or awake', () => {
  const acct = (has: boolean) => ({ account: 'a', has, names: {} });
  const up = [{ pc: 'p1', up: true }];
  const down = [{ pc: 'p1', up: false }];
  assert.equal(pcStateFrom({ hasTake: false, acct: acct(false), paired: false, computers: [] }), 'none');
  assert.equal(pcStateFrom({ hasTake: true, acct: acct(false), paired: true, computers: up }), 'awake', 'if the computer has sent progress there is certainly a computer');
  assert.equal(pcStateFrom({ hasTake: false, acct: acct(true), paired: false, computers: [] }), 'unpaired', 'in the account, but this phone never connected');
  assert.equal(pcStateFrom({ hasTake: false, acct: null, paired: false, computers: [] }), 'asleep', 'list not read yet: do not treat as none');
  assert.equal(pcStateFrom({ hasTake: false, acct: acct(true), paired: true, computers: down }), 'asleep');
  assert.equal(pcStateFrom({ hasTake: false, want: 'p2', acct: acct(true), paired: true, computers: [{ pc: 'p1', up: true }, { pc: 'p2', up: false }] }), 'asleep', 'the one that claimed it is asleep');
});
