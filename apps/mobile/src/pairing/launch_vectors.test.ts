// Checks the fixed pairing data pairing-v3.json more fully: field by field, a Chinese computer name, both pp1: and cs1: prefixes, and wrapped into https://couchship.com/pair#... then decoded.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parsePairPayload, pairCodeFromLink, pairLinkOf } from './payload.ts';

const v = JSON.parse(readFileSync(new URL('../../../../docs/protocol/vectors/pairing-v3.json', import.meta.url), 'utf8'));
const now = v.payload.fields.e - 60;

test('LV-1 the code from the fixed data decodes field by field the same as the doc (including a Chinese computer name)', () => {
  const r: any = parsePairPayload(v.payload.text, now);
  assert.equal(r.ok, true);
  assert.deepEqual(r.payload, v.payload.fields);
  assert.equal(r.payload.n, 'Office MacBook Pro');
});

test('LV-2 the same code with the pre-rename pp1: prefix is also accepted and decodes the same', () => {
  const old = 'pp1:' + v.payload.text.slice(4);
  const r: any = parsePairPayload(old, now);
  assert.equal(r.ok, true);
  assert.deepEqual(r.payload, v.payload.fields);
});

test('LV-3 a code wrapped as an https://couchship.com/pair#... link, with www, or with a language prefix decodes the same once extracted; other sites are not accepted', () => {
  for (const url of [pairLinkOf(v.payload.text), `https://www.couchship.com/pair#${v.payload.text}`, `https://couchship.com/zh/pair#${v.payload.text}`]) {
    const code = pairCodeFromLink(url);
    assert.equal(code, v.payload.text, url);
    assert.deepEqual((parsePairPayload(code!, now) as any).payload, v.payload.fields);
  }
  assert.equal(pairCodeFromLink(`https://couchship.evil.com/pair#${v.payload.text}`), null);
});
