// Contacts API client: paths, methods and request bodies follow the samples (docs/protocol/samples/people/http/); sample replies stand in as fake server replies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { errorKey, peopleApi, type Call } from './api.ts';

const sample = (n: string) => JSON.parse(readFileSync(new URL(`../../../../docs/protocol/samples/people/http/${n}.json`, import.meta.url), 'utf8'));

function fake(replies: Record<string, unknown> = {}) {
  const sent: { method: string; path: string; body?: unknown }[] = [];
  const call: Call = async <T,>(method: string, path: string, body?: unknown) => {
    sent.push({ method, path, body });
    const r = replies[`${method} ${path}`];
    if (r instanceof Error) throw r;
    return (r ?? {}) as T;
  };
  return { api: peopleApi(call), sent };
}

test('add a person: request bodies for the three ways match the samples; the reply is only ok (does not reveal whether the other side is registered)', async () => {
  const { api, sent } = fake({ 'POST /v1/contacts/requests': sample('contacts.requests.create.response') });
  assert.deepEqual(await api.addContact(sample('contacts.requests.create.email')), { ok: true });
  await api.addContact(sample('contacts.requests.create.code'));
  await api.addContact(sample('contacts.requests.create.public_name'));
  assert.deepEqual(sent.map((s) => s.body), [sample('contacts.requests.create.email'), sample('contacts.requests.create.code'), sample('contacts.requests.create.public_name')]);
  assert.ok(sent.every((s) => s.method === 'POST' && s.path === '/v1/contacts/requests'));
});

test('requests and contact list: sample replies are handed through unchanged', async () => {
  const { api } = fake({ 'GET /v1/contacts/requests': sample('contacts.requests.list.response'), 'GET /v1/contacts': sample('contacts.list.response') });
  const r = await api.requests();
  assert.equal(r.items.length, 2);
  assert.equal(r.items[1].public_profile?.display_name, 'Wang Yi');
  const c = await api.contacts();
  assert.equal(c.items[0].notify, 'all');
  assert.equal(c.items[0].reach, 'ok');
});

test('accept, decline, notify level, delete, block, report, terms, profile, keys: path and request body are right', async () => {
  const { api, sent } = fake();
  const a = 'a_ff572c28f6c8bb8b94058dac';
  await api.accept('req_19f1064b619d49d35392eac7');
  await api.decline('req_19f1064b619d49d35392eac7');
  await api.setNotify(a, 'decisions');
  await api.removeContact(a);
  await api.block(a);
  await api.unblock(a);
  await api.report(sample('reports.post'));
  await api.acceptTerms(2);
  await api.putSealedProfile(4, 'x');
  await api.putKeys(sample('people.keys.put'));
  await api.putAccountKey(sample('people.account-key.put').account_sign_pub);
  await api.myCode();
  await api.rotateCode();
  assert.deepEqual(
    sent.map((s) => `${s.method} ${s.path}`),
    [
      'POST /v1/contacts/requests/req_19f1064b619d49d35392eac7/accept',
      'POST /v1/contacts/requests/req_19f1064b619d49d35392eac7/decline',
      `PATCH /v1/contacts/${a}`,
      `DELETE /v1/contacts/${a}`,
      'POST /v1/blocks',
      `DELETE /v1/blocks/${a}`,
      'POST /v1/reports',
      'POST /v1/terms/accept',
      'PUT /v1/profile/sealed',
      'PUT /v1/people/keys',
      'PUT /v1/people/account-key',
      'GET /v1/contacts/code',
      'POST /v1/contacts/code/rotate',
    ],
  );
  assert.deepEqual(sent[2].body, sample('contacts.patch'));
  assert.deepEqual(sent[4].body, sample('blocks.post'));
  assert.deepEqual(sent[6].body, sample('reports.post'));
  assert.deepEqual(sent[7].body, sample('terms.accept'));
  assert.deepEqual(Object.keys(sent[8].body as object), Object.keys(sample('profile.sealed.put')));
  assert.deepEqual(sent[10].body, sample('people.account-key.put'));
});

test('odd characters in an id do not break the path', async () => {
  const { api, sent } = fake();
  await api.removeContact('a/../x');
  assert.equal(sent[0].path, '/v1/contacts/a%2F..%2Fx');
});

test('error code -> which UI line: offline, too many attempts, must accept terms, must update, other', () => {
  assert.equal(errorKey({ code: 'network', status: 0 }), 'net');
  assert.equal(errorKey({ code: 'own_daily_limit', status: 429 }), 'tooMany');
  assert.equal(errorKey({ code: 'terms_required', status: 428 }), 'terms');
  assert.equal(errorKey({ code: 'upgrade_required', status: 426 }), 'update');
  assert.equal(errorKey(sample('error.unreachable').error), 'other');
  assert.equal(errorKey(undefined), 'other');
});

test('tell the server how far I have seen (push-seen): only the mailbox id is sent; old servers without it (404) do not raise an error', async () => {
  const { api, sent } = fake();
  assert.equal(await api.pushSeen(42, 'a_000000000000000000000071'), true);
  assert.equal(await api.pushSeen(43), true);
  assert.deepEqual(sent, [
    { method: 'POST', path: '/v1/people/push-seen', body: { upto_seq: 42, peer: 'a_000000000000000000000071' } },
    { method: 'POST', path: '/v1/people/push-seen', body: { upto_seq: 43 } },
  ]);
  const old = fake({ 'POST /v1/people/push-seen': Object.assign(new Error('not_found'), { status: 404, code: 'not_found' }) });
  assert.equal(await old.api.pushSeen(42), false);
  const down = fake({ 'POST /v1/people/push-seen': Object.assign(new Error('network'), { status: 0, code: 'network' }) });
  await assert.rejects(down.api.pushSeen(42));
});
