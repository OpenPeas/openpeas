import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lastOnly } from './lastOnly.ts';

test('a rename twice in a row: the slow one arriving later cannot overwrite the new one, the middle one is not sent, and a failed one does not block later ones', async () => {
  const there: string[] = [];
  const open: (() => void)[] = [];
  const put = lastOnly<string>((x) => new Promise((ok, no) => open.push(() => (x === 'bad' ? no(new Error('net')) : (there.push(x), ok())))));
  const all = [put('n'), put('nn'), put('zn')];
  assert.equal(open.length, 1, 'the first has no result yet, so the later ones must not be sent');
  open[0]();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(open.length, 2);
  open[1]();
  await Promise.all(all);
  assert.deepEqual(there, ['n', 'zn']);
  const bad = put('bad');
  open[2]();
  await bad;
  const good = put('good');
  open[3]();
  await good;
  assert.equal(there.at(-1), 'good');
});
