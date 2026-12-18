// A self-written QR code: fixed results (on 2026-12-10 drawn as images and each read back with macOS's built-in CoreImage QR detector, matching the original text, then the module-matrix fingerprint was recorded),
// if the encoder changes later and the matrix changes, this goes red; check again with the detector before changing the fingerprint.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { encodeQr } from './qrcode.ts';

const fp = (t: string) => {
  const q = encodeQr(t);
  return { v: q.version, mask: q.mask, hash: createHash('sha256').update(q.modules.map((r) => r.map((b) => (b ? 1 : 0)).join('')).join('\n')).digest('hex') };
};

test('fixed results: my code, a short text, and the clone name card’s address; the matrix matches the one checked with the detector', () => {
  assert.deepEqual(fp('couchship://c/abcdefghijklmnopqrstuv#0123456789abcdef0123456789abcdef'), { v: 5, mask: 2, hash: '15be858d97a4b899e3d44cdf7c10b50528d07440125d0020c675cc5880f457fc' });
  assert.deepEqual(fp('hi'), { v: 1, mask: 2, hash: '81240590f3a630b03aa70a8aaf521ec30c4911af3307da27eeb2126afcb5b39a' });
  assert.deepEqual(fp('https://couchship.com/u/wangyi.shop'), { v: 3, mask: 3, hash: 'a0ee6e36b803c4e58a1e103ba3b2e4b43db9020b2343cd74dcb91f3f71bfca4f' });
});

test('the finder patterns at three corners, the timing lines, and the fixed dark module at the lower right are all present', () => {
  const q = encodeQr('couchship://c/abcdefghijklmnopqrstuv#0123456789abcdef0123456789abcdef');
  assert.equal(q.size, 37);
  const m = q.modules;
  for (const [x0, y0] of [[0, 0], [q.size - 7, 0], [0, q.size - 7]]) {
    for (let i = 0; i < 7; i++) {
      assert.ok(m[y0][x0 + i] && m[y0 + 6][x0 + i] && m[y0 + i][x0] && m[y0 + i][x0 + 6], 'outer frame');
    }
    assert.ok(m[y0 + 3][x0 + 3], 'center');
  }
  for (let i = 8; i < q.size - 8; i++) assert.equal(m[6][i], i % 2 === 0);
  assert.ok(m[q.size - 8][8]);
});

test('too long to encode raises an error (version 10 at most)', () => {
  assert.throws(() => encodeQr('x'.repeat(300)));
  assert.equal(encodeQr('x'.repeat(200)).version, 10);
});
