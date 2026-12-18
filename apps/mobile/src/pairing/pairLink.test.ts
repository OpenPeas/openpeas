// A code wrapped as a link (https://openpeas.com/pair#cs1:..., older computers use couchship.com): scanning with the system camera can open the app directly (universal link / app link).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodePairPayload, pairCodeFromLink, pairLinkOf, parsePairPayload, type PairPayload } from './payload.ts';

const base: PairPayload = {
  v: 1,
  s: 'https://api.couchship.com',
  o: 'o_0123456789abcdef01234567',
  d: 'd_0123456789abcdef01234567',
  n: 'My Mac',
  sk: 'c2lnbmF0dXJlLXB1YmxpYy1rZXktMzItYnl0ZXM=',
  ak: 'YWdyZWVtZW50LXB1YmxpYy1rZXktMzItYnl0ZXM=',
  e: 2000,
};
const code = encodePairPayload(base);

test('PL1 the code in a link parses the same as scanning directly', () => {
  const r = parsePairPayload(pairLinkOf(code), 1000);
  assert.equal(r.ok, true);
  if (r.ok) assert.deepEqual(r.payload, base);
});

test('PL2 accepts www, a language prefix, a trailing slash, percent encoding', () => {
  for (const u of [
    `https://www.couchship.com/pair#${code}`,
    `https://couchship.com/zh/pair#${code}`,
    `https://couchship.com/pair/#${code}`,
    `https://couchship.com/pair#${encodeURIComponent(code)}`,
    `https://openpeas.com/pair#${code}`,
    `https://www.openpeas.com/pair#${code}`,
    `https://openpeas.com/ja/pair/#${code}`,
  ]) assert.equal(pairCodeFromLink(u), code, u);
});

test('PL2b a generated link uses the new site openpeas.com', () => {
  assert.ok(pairLinkOf(code).startsWith('https://openpeas.com/pair#'));
});

test('PL3 other sites, http, other paths, or no code are not accepted', () => {
  for (const u of [
    `https://evil.example/pair#${code}`,
    `https://couchship.com.evil.example/pair#${code}`,
    `https://openpeas.com.evil.example/pair#${code}`,
    `https://openpeas.com/download#${code}`,
    `http://couchship.com/pair#${code}`,
    `https://couchship.com/download#${code}`,
    'https://couchship.com/pair',
    'https://couchship.com/pair#hello',
    null,
  ]) assert.equal(pairCodeFromLink(u), null, String(u));
  assert.equal(parsePairPayload(`https://evil.example/pair#${code}`, 1000).ok, false);
});

test('PL4 a code in a link that expired or with the wrong server is still rejected', () => {
  assert.deepEqual(parsePairPayload(pairLinkOf(code), 3000), { ok: false, reason: 'expired' });
  assert.deepEqual(parsePairPayload(pairLinkOf(code), 1000, 'https://other.example'), { ok: false, reason: 'server_url' });
});

test('PL5 the new code is cs1:, and pp1: from before the rename is also accepted (bare code, full-width colon, inside a link)', () => {
  assert.ok(code.startsWith('cs1:'));
  const old = 'pp1:' + code.slice(4);
  for (const t of [old, old.replace('pp1:', 'pp1：'), pairLinkOf(old), code.replace('cs1:', 'cs1：')]) {
    const r = parsePairPayload(t, 1000);
    assert.equal(r.ok, true, t.slice(0, 12));
  }
  assert.equal(parsePairPayload('xx1:' + code.slice(4), 1000).ok, false);
});
