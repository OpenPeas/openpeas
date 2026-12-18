// Phone logic for short IDs (people/ids.ts): the first one to pre-fill, the local check, the hash matching the server's, and the various results of claiming.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { claimHash, claimId, firstGuess, idsApi, localCheck, outcomeOf, renameState, typed, type IdMe } from './ids.ts';
import type { Call } from './api.ts';

class ApiError extends Error {
  status: number;
  code: string;
  data?: unknown;
  constructor(status: number, code: string, data?: unknown) {
    super(code);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}
const seq = (...xs: number[]) => {
  let i = 0;
  return () => xs[i++ % xs.length];
};

test('pre-fill: pinyin joined together; fewer than 6 gets digits appended (at least three), not ones like 88 or 14; if it cannot be converted use the part of the email before @, and not for an Apple hidden email', () => {
  assert.equal(firstGuess('li qin ming', null), 'liqinming');
  assert.match(firstGuess('li qin', null, seq(0.5)), /^liqin\d{3}$/);
  // 0.0 → 100(not in the list), so what comes back is always valid
  for (const r of [0, 0.01, 0.99]) assert.equal(localCheck(firstGuess('wu', null, () => r)), null);
  assert.equal(firstGuess('', 'alex.chen@acme.com'), 'alex.chen');
  assert.match(firstGuess('', 'x7y8@privaterelay.appleid.com', seq(0.3)), /^me\d{4}$/);
});

test('input: uppercase becomes lowercase, whitespace removed; the phone first blocks too-short and other characters, with the same rules as the server', () => {
  assert.equal(typed('Li Qin'), 'liqin');
  assert.equal(localCheck('abc'), 'too_short');
  assert.equal(localCheck('li qin!'), 'bad_chars');
  assert.equal(localCheck('.liqin'), 'bad_chars');
  assert.equal(localCheck('li.qin_1'), null);
  assert.equal(localCheck('a'.repeat(31)), 'bad_chars');
});

test('the hash handed to Apple and Google matches the server’s claimHash exactly', () => {
  const want = createHash('sha256').update('couchship:id-claim|T|liqin|ps_x').digest();
  assert.deepEqual(Buffer.from(claimHash('T', 'liqin', 'ps_x')), want);
});

function fake(replies: Record<string, unknown>) {
  const sent: { method: string; path: string; body?: unknown }[] = [];
  const call: Call = async <T,>(method: string, path: string, body?: unknown) => {
    sent.push({ method, path, body });
    const r = replies[`${method} ${path.split('?')[0]}`];
    if (r instanceof Error) throw r;
    return r as T;
  };
  return { api: idsApi(call), sent };
}

test('claim: get a ticket -> phone check -> claim, the phone check result goes along; a server without a registry does not check the phone', async () => {
  const { api, sent } = fake({ 'POST /v1/ids/ticket': { ticket: 'T', phone_check: true }, 'POST /v1/ids/claim': { name: 'liqin1', person_id: 'ps_x' } });
  let hashed: Uint8Array | null = null;
  const r = await claimId(api, { name: 'liqin1', person: 'ps_x', proof: async (h) => ((hashed = h), { platform: 'test', phone: 'p1' }) });
  assert.deepEqual(r, { kind: 'ok', name: 'liqin1' });
  assert.deepEqual(Buffer.from(hashed!), Buffer.from(claimHash('T', 'liqin1', 'ps_x')));
  assert.deepEqual(sent[1].body, { ticket: 'T', name: 'liqin1', phone: { platform: 'test', phone: 'p1' } });

  const self = fake({ 'POST /v1/ids/ticket': { ticket: 'T', phone_check: false }, 'POST /v1/ids/claim': { name: 'abcdef' } });
  let asked = false;
  await claimId(self.api, { name: 'abcdef', person: 'ps_x', proof: async () => ((asked = true), null) });
  assert.equal(asked, false);
  assert.deepEqual(self.sent[1].body, { ticket: 'T', name: 'abcdef' });
});

test('claim results: phone cannot pass, taken by someone else, already have one, too many today, offline', async () => {
  const noPhone = fake({ 'POST /v1/ids/ticket': { ticket: 'T', phone_check: true } });
  assert.deepEqual(await claimId(noPhone.api, { name: 'abcdef', person: 'p', proof: async () => null }), { kind: 'phone' });
  assert.equal(noPhone.sent.length, 1, 'it is not sent when the check fails');
  assert.equal(outcomeOf(new ApiError(409, 'conflict', { result: 'taken' })).kind, 'taken');
  assert.equal(outcomeOf(new ApiError(409, 'conflict', { result: 'mine' })).kind, 'mine');
  assert.equal(outcomeOf(new ApiError(403, 'phone_full')).kind, 'phone');
  assert.equal(outcomeOf(new ApiError(429, 'too_many_today')).kind, 'busy');
  assert.equal(outcomeOf(new ApiError(0, 'network')).kind, 'net');
  assert.equal(outcomeOf(new ApiError(500, 'internal')).kind, 'other');
});

test('the "Me > Account" row: can change, can change again after some day, used up', () => {
  const me = (o: Partial<IdMe>): IdMe => ({ name: 'a', url: null, disabled: false, old: [], rename_after_ms: null, names_left: 2, add_by_id: true, card_public: true, directory: true, ...o });
  assert.deepEqual(renameState(me({}), 1000), { kind: 'can' });
  assert.deepEqual(renameState(me({ rename_after_ms: 5000 }), 1000), { kind: 'after', at: 5000 });
  assert.deepEqual(renameState(me({ names_left: 0, old: ['x', 'y'] }), 1000), { kind: 'full' });
});

test('ID on another server: recognizes https://chat.acme.com/u/{name} and asks that server directly; null if not found, 0 if unreachable 0', async () => {
  const { parseScanned } = await import('./qr.ts');
  const { lookupAt } = await import('./ids.ts');
  assert.deepEqual(parseScanned('https://chat.acme.com/u/Alex.Chen'), { kind: 'public_name', name: 'alex.chen', server: 'https://chat.acme.com' });
  assert.deepEqual(parseScanned('https://couchship.com/u/alex.chen'), { kind: 'public_name', name: 'alex.chen' });
  assert.equal(parseScanned('http://chat.acme.com/u/alex.chen').kind, 'other', 'https only https');
  const asked: string[] = [];
  const f = (async (u: string) => (asked.push(u), u.includes('nobody') ? new Response('{}', { status: 404 }) : new Response(JSON.stringify({ name: 'alex.chen', person_id: 'ps_x', server: 'https://chat.acme.com' }), { status: 200 }))) as typeof fetch;
  assert.equal((await lookupAt('https://chat.acme.com', 'alex.chen', f))?.person_id, 'ps_x');
  assert.equal(await lookupAt('https://chat.acme.com', 'nobody.here', f), null);
  assert.deepEqual(asked, ['https://chat.acme.com/v1/ids/alex.chen', 'https://chat.acme.com/v1/ids/nobody.here']);
  const down = (async () => { throw new Error('x'); }) as typeof fetch;
  await assert.rejects(lookupAt('https://chat.acme.com', 'alex.chen', down), (e: { status?: number }) => e.status === 0);
});
