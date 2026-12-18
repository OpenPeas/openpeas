import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errorReport, errorText, mergeErrors } from './model.ts';

test('error log: newest first, at most 5, bad formats dropped, native and UI entries merged together', () => {
  const n = [{ at: 5, kind: 'native', text: 'a' }, { at: 1, kind: 'native', text: 'b' }];
  const j = [{ at: 9, kind: 'page', text: 'c' }, { at: 3, kind: 'code', text: 'd' }, { at: 4, text: 'e' }, { at: 2, kind: 'x', text: 'f' }, null, { at: 'x', text: 'g' }, { at: NaN, text: 'h' }];
  assert.deepEqual(mergeErrors(n, j).map((x) => x.text), ['c', 'a', 'e', 'd', 'f']);
  assert.deepEqual(mergeErrors(undefined, 'not a list', null), []);
});

test('error as text: has the cause and the steps it happened in, works when what is thrown is not an Error, and too long is cut', () => {
  const e = new TypeError('cannot read x');
  const t = errorText(e);
  assert.ok(t.startsWith('TypeError: cannot read x\n'));
  assert.equal(t.split('TypeError: cannot read x').length, 2, 'the cause is written only once');
  assert.equal(errorText('a string'), 'a string');
  assert.equal(errorText(undefined), 'undefined');
  assert.equal(errorText(new Error('x'.repeat(9000))).length, 6000);
  assert.match(errorText(Object.assign(new Error('a'), { componentStack: '\n    in TodayScreen' })), /in TodayScreen/);
});

test('the text sent to us carries version, time and source', () => {
  assert.equal(errorReport([{ at: 0, kind: 'native', text: 'X.y' }], '1.0.0 (3)'), 'OpenPeas 1.0.0 (3)\n\n1970-01-01T00:00:00.000Z native\nX.y');
});

test('the log does not keep the long path from the building computer, only the file name and line number', () => {
  const e = Object.assign(new Error('x'), { stack: 'Error: x\n    at Boom (/build/a/b-c/Release-iphoneos/main.jsbundle:50122:26)' });
  assert.equal(errorText(e), 'Error: x\nat Boom (main.jsbundle:50122:26)');
  assert.equal(mergeErrors([{ at: 1, kind: 'native', text: 'f@/var/containers/x/main.jsbundle:1:2' }])[0].text, 'f@main.jsbundle:1:2');
});
