// Tests of the screen each scan result maps to, covering cases C-5, C-6, C-7, C-8, C-11 and PR-S.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { outcomeOfClaimError, outcomeOfParse } from './flow.ts';
import { encodePairPayload, parsePairPayload } from './payload.ts';
import { actionMessage, newIdentity, pcAllowMessage, sign, verify } from './identity.ts';

const now = 1_800_000_000;
const base = { v: 1 as const, s: 'https://pp.example.com', o: 'o_' + '1'.repeat(24), d: 'd_' + '2'.repeat(24), n: 'My Mac', sk: 'AAAA', ak: 'BBBB', e: now + 300 };

test('rejected locally: expired -> APE1, different server -> APE3, newer version -> please update, garbage -> not our code', () => {
  assert.equal(outcomeOfParse(parsePairPayload(encodePairPayload({ ...base, e: now - 1 }), now)), 'APE1');
  assert.equal(outcomeOfParse(parsePairPayload(encodePairPayload(base), now, 'https://other.example.com')), 'APE3');
  assert.equal(outcomeOfParse(parsePairPayload(encodePairPayload({ ...base, v: 2 as any }), now)), 'update_app');
  assert.equal(outcomeOfParse(parsePairPayload('https://example.com', now)), 'not_ours');
  assert.equal(outcomeOfParse(parsePairPayload(encodePairPayload(base), now, 'https://pp.example.com/')), null);
});

test('dev builds allow a local http server, release builds do not', () => {
  const dev = encodePairPayload({ ...base, s: 'http://127.0.0.1:8090' });
  assert.equal(parsePairPayload(dev, now).ok, false);
  assert.equal(parsePairPayload(dev, now, 'http://127.0.0.1:8090', { allowHttp: true }).ok, true);
});

test('rejected by the server: the error code maps to an APE screen', () => {
  assert.equal(outcomeOfClaimError(410, 'expired'), 'APE1');
  assert.equal(outcomeOfClaimError(409, 'other_account'), 'APE2');
  assert.equal(outcomeOfClaimError(422, 'limit_reached'), 'APE4');
  assert.equal(outcomeOfClaimError(409, 'already_linked'), 'APE5');
  assert.equal(outcomeOfClaimError(409, 'conflict'), 'scanned_already');
  assert.equal(outcomeOfClaimError(403, 'forbidden'), 'error', 'v3 has no "this phone is not allowed yet"');
  assert.equal(outcomeOfClaimError(0, 'network'), 'network');
});

test('device identity: ID format, signature verifies, the content to sign matches the protocol word for word', () => {
  const id = newIdentity();
  assert.match(id.id, /^d_[a-f0-9]{24}$/);
  const msg = actionMessage(id.id, 'n1', 'get', '/v1/notices?after=x');
  assert.equal(msg, `pp-action-v1\n${id.id}\nn1\nGET /v1/notices`);
  assert.equal(verify(id.signPub, msg, sign(id, msg)), true);
  assert.equal(verify(id.signPub, msg + 'x', sign(id, msg)), false);
  assert.equal(pcAllowMessage('ar_1', 'd_pc', 'd_ph', 'S', 'A'), 'pp-pcallow-v1\nar_1\nd_pc\nd_ph\nS\nA');
});

test('a code altered by the input method when pasted can still be decoded: both kinds of dash count as --, whitespace is removed (a code measured on the simulator, containing only public keys)', () => {
  const code =
    'pp1:eyJ2IjoxLCJzIjoiaHR0cDovLzEyNy4wLjAuMTo4MDkwIiwibyI6Im9fOWZhYWZjYzQ4ZDZjZjViM2NkZWY5MzdlIiwiZCI6ImRfNDJjMzM1OWY1NWQzNDIyODIyOTU0MzQxIiwibiI6IuW8gOWPkeeUteiEke-8iOaooeaLn--8iSIsInNrIjoicXYvNFhXY3RPUHZ3RVZjSGx5cTZTblhtc1BNaVVqQnUySXNITDhjOHhhST0iLCJhayI6ImxIQnBKL1M1cFZ2OXBWTkNzbG1EL21aY2hNai83aDNZODFBZExQSDl1a289IiwiZSI6MTc5NDAyNDc3MH0';
  const t0 = 1794024000;
  assert.ok(code.includes('--'));
  assert.equal(parsePairPayload(code, t0, 'http://127.0.0.1:8090', { allowHttp: true }).ok, true);
  for (const dash of ['\u2014', '\u2013']) {
    const mangled = code.replace(/--/g, dash).replace(/(.{40})/g, '$1\n ');
    assert.equal(parsePairPayload(mangled, t0, 'http://127.0.0.1:8090', { allowHttp: true }).ok, true, `dash ${dash}`);
  }
});
