// Every kind of request the phone sends to the account service is checked against the server real field list (services/account/src/http-input.ts):
// an extra field, a missing field or a malformed id all get a 400 from the server, so fail here first. Testing against samples alone cannot catch this kind of error.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkRequest } from './requests.test-helper.ts';
import { INPUT } from '../../../../services/account/src/http-input.ts';
import { cloneApi, peopleApi, type Call } from './api.ts';
import { reportBody } from './report.ts';

const A = `a_${'1'.repeat(24)}`;
const WEB = { web: { visitor: A } };
const KEY = Buffer.alloc(32, 1).toString('base64');
const V = JSON.parse(readFileSync(new URL('../../../../docs/protocol/vectors/identity-v1.json', import.meta.url), 'utf8'));
const sent: string[] = [];
const call = (async (method: string, path: string, body?: unknown) => {
  // Go through JSON as a real send does: fields that are undefined disappear
  checkRequest(method, path, body === undefined ? undefined : JSON.parse(JSON.stringify(body)));
  sent.push(`${method} ${path}`);
  return {};
}) as Call;

test('every request for contacts, clone and web visitors is accepted by the server', async () => {
  const p = peopleApi(call);
  const c = cloneApi(call);
  const REQ = `req_${'2'.repeat(24)}`;
  const THR = `thr_${'3'.repeat(24)}`;
  const RPL = `rpl_${'4'.repeat(24)}`;
  const D = `d_${'5'.repeat(24)}`;
  const all: Record<string, () => Promise<unknown>> = {
    cloneAddress: () => p.cloneAddress(),
    putPublicProfile: () => p.putPublicProfile({ display_name: 'Ning', avatar_jpeg_b64: Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString('base64') }),
    putSealedProfile: () => p.putSealedProfile(2, Buffer.alloc(64).toString('base64')),
    getSealedProfile: () => p.getSealedProfile(A),
    acceptTerms: () => p.acceptTerms(2),
    addContact: async () => (await p.addContact({ by: 'email', email: 'li@example.com' }), await p.addContact({ by: 'code', code: 'k7m2q4w6e3r5t2y4u6i3o5' }), await p.addContact({ by: 'public_name', name: 'ning.dev' }), await p.addContact({ by: 'public_name', name: 'alex.chen', server: 'https://chat.acme.com' }), p.addContact({ by: 'code', code: 'k7m2q4w6e3r5t2y4u6i3o5', server: 'https://chat.acme.com', person: `ps_${'a'.repeat(32)}` })),
    requests: () => p.requests(),
    accept: () => p.accept(REQ),
    decline: () => p.decline(REQ),
    contacts: () => p.contacts(),
    setNotify: () => p.setNotify(A, 'decisions'),
    removeContact: () => p.removeContact(A),
    myCode: () => p.myCode(),
    rotateCode: () => p.rotateCode(),
    blocks: () => p.blocks(),
    block: () => p.block(A),
    unblock: () => p.unblock(A),
    dropWebThread: () => p.dropWebThread(THR),
    report: () => p.report(reportBody(A, undefined, { reason: 'scam' })),
    putKeys: () => p.putKeys({ box_pub: KEY, sign_pub: KEY, caps: ['people/1', 'ask/1'], app_version: '1.2.0' }),
    getIdentity: () => p.getIdentity(),
    putIdentity: async () => (await p.putIdentity({ record: V.records[0], home: V.home }), await p.putIdentity({ records: V.records, home: V.home }), p.putIdentity({ home: V.home })),
    moveContacts: () => p.moveContacts([{ person_id: `ps_${'a'.repeat(32)}` }, { person_id: `ps_${'b'.repeat(32)}`, identity: { records: V.records, home: V.home } }, { person_id: `ps_${'c'.repeat(32)}`, blocked: true }]),
    moveAway: () => p.moveAway(V.home),
    ids: () => p.ids(),
    appendIdentity: () => p.appendIdentity([V.records[1]]),
    putAccountKey: () => p.putAccountKey(KEY),
    putDeviceList: () => p.putDeviceList({ type: 'device_list', schema: 1, account_id: A, version: 1, issued_at: '2026-12-12T00:00:00.000Z', account_sign_pub: KEY, devices: [{ device_id: D, kind: 'phone', name: 'iPhone', box_pub: KEY, sign_pub: KEY, caps: ['people/1'], added_at: '2026-12-12T00:00:00.000Z' }], sig: Buffer.alloc(64).toString('base64') } as never),
    getDeviceList: () => p.getDeviceList(A),
    // This server route is still being added; if it is in the field list, check as usual; if not yet, a 404 on the phone side is silently ignored (api.test.ts)
    pushSeen: () => ('POST /v1/people/push-seen' in INPUT ? p.pushSeen(42, A) : Promise.resolve()),
    settings: () => c.settings(),
    setOnline: () => c.setOnline(false),
    threads: () => c.threads(),
    webReply: () => c.webReply(THR, { text: 'Weekend works\nCome in the afternoon', by: 'owner', client_id: '0b5b0f8e-2f0a-4c1e-9c57-1d5f3a7b9c11' }),
    approveReply: async () => (await c.approveReply(RPL), c.approveReply(RPL, 'Starting at 8500')),
    dropReply: () => c.dropReply(RPL),
    deletePage: () => c.deletePage('pg_0eb236e50de35c59c03b6362'),
  };
  // A new endpoint was added but not tested here: fail first
  assert.deepEqual(Object.keys(all).sort(), [...Object.keys(p), ...Object.keys(c)].sort());
  for (const [name, f] of Object.entries(all)) await assert.doesNotReject(f, name);
  assert.ok(sent.length >= Object.keys(all).length);
});

test('report: a person from the web is written as his account; only one source is carried; a message I wrote with a newline is accepted; in-app ones and ones within a task are accepted', () => {
  const attach = [{ msg_id: 'm_1b', text: 'One line\nTwo lines', sent_at: '2026-12-12T09:00:00.000Z' }];
  const web = reportBody('web:thr_1', WEB, { reason: 'other', note: 'First line\nSecond line', attach });
  assert.deepEqual([web.target_account, web.context], [A, { thread: A }]);
  const ask = reportBody('web:thr_1', WEB, { reason: 'scam', ask_id: 'ask_1', attach });
  assert.deepEqual(ask.context, { ask_id: 'ask_1' });
  for (const b of [web, ask, reportBody(A, undefined, { reason: 'harassment', ask_id: 'ask_1' }), reportBody(A, undefined, { reason: 'harassment' })]) assert.doesNotThrow(() => checkRequest('POST', '/v1/reports', b));
  assert.throws(() => checkRequest('POST', '/v1/reports', { ...web, context: { thread: 'thr_1' } }), 'this check really checks');
});
