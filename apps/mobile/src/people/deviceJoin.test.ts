// A new device should go to which old device to tap Allow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { oldDevice } from './deviceJoin.ts';

test('which one: the one currently verifying; if none has started, the phone first, otherwise the first device; if there is none, none', () => {
  const pc = { device_id: 'd_pc', kind: 'pc' };
  const phone = { device_id: 'd_ph', kind: 'phone' };
  assert.equal(oldDevice('d_pc', [pc, phone]), 'd_pc');
  assert.equal(oldDevice(undefined, [pc, phone]), 'd_ph');
  assert.equal(oldDevice(undefined, [pc]), 'd_pc');
  assert.equal(oldDevice(undefined, []), undefined);
});

test('the name comes from the account’s own devices endpoint, not from the signed list (the list no longer has it)', () => {
  const store = readFileSync(new URL('./store.ts', import.meta.url), 'utf8');
  assert.match(store, /ownNames = Object\.fromEntries\(r\.devices\.map\(\(x\) => \[x\.id, x\.label/);
  assert.match(store, /oldName: \(old && ownNames\[old\]\) \|\|/);
});
