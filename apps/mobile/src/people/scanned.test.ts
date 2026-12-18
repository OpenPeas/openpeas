// Which fingerprint to compare for a person added by scanning (people/scanned.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addedOf, expectedFor, remember, type Added } from './scanned.ts';
import { mergeContacts } from './ops.ts';

const F1 = 'a'.repeat(32);
const F2 = 'b'.repeat(32);
const C1 = 'c'.repeat(22);
const C2 = 'd'.repeat(22);
const now = 1_800_000_000_000;
const o = { mine: true, now };
const scan = (code: string, fpr: string | null, at = now - 1000): Added => addedOf({ by: 'code', code }, fpr, at);

test('the server says which code: compare with that code fingerprint', () => {
  const all = [scan(C1, F1), scan(C2, F2)];
  assert.deepEqual(expectedFor({ email: 'a@x.com', by_code: C2 }, all, o), [F2]);
  // scanned by my other phone, or an old-version code without a fingerprint: treated as not scanned
  assert.equal(expectedFor({ email: 'a@x.com', by_code: 'e'.repeat(22) }, all, o), null);
  assert.equal(expectedFor({ email: 'a@x.com', by_code: C1 }, [scan(C1, null)], o), null);
});

test('the server did not say: if I did not add him another way on this phone, assume it was the scanned one; when it is clear how he came, no comparison', () => {
  const row = { email: 'Bob@X.com' };
  assert.deepEqual(expectedFor(row, [scan(C1, F1), scan(C2, F2)], o), [F1, F2]);
  assert.equal(expectedFor(row, [scan(C1, F1), addedOf({ by: 'email', email: ' bob@x.com' }, null, now)], o), null);
  assert.equal(expectedFor(row, [scan(C1, F1), addedOf({ by: 'public_name', name: 'bob-bob' }, null, now)], o), null);
  assert.equal(expectedFor(row, [scan(C1, F1)], { ...o, mine: false }), null, 'I have other phones');
  assert.equal(expectedFor(row, [scan(C1, F1, now - 40 * 86_400_000)], o), null, 'scanned long ago');
  assert.equal(expectedFor(row, [], o), null);
  assert.equal(expectedFor(row, undefined, o), null);
});

test('remember who was added: adding the same one again keeps only the newest', () => {
  const a = remember(remember(undefined, scan(C1, F1)), scan(C1, F2, now));
  assert.deepEqual(a.map((x) => x.fpr), [F2]);
});

test('pull the roster: only new arrivals are asked about; those already in the roster (requests I accepted) are not', () => {
  const row = (id: string, by_code?: string) => ({ account_id: id, email: null, since_ms: 1, notify: 'all' as const, sealed_profile_version: null, reach: 'ok' as const, ...(by_code ? { by_code } : {}) });
  const asked: string[] = [];
  const out = mergeContacts([{ account_id: 'a_old', email: null, notify: 'all', reach: 'ok', since_ms: 1 }], [row('a_old'), row('a_new', C1)], new Set(), (r) => (asked.push(r.account_id), [F1]));
  assert.deepEqual(asked, ['a_new']);
  assert.equal(out[0].scannedFpr, undefined);
  assert.deepEqual([out[1].scannedFpr, out[1].byCode], [[F1], C1]);
});
