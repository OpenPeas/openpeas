// The Dynamic Island push checked from start to finish: phone registers token -> computer reports summary -> server merges, falls back -> the payload sent to Apple.
// When the server has APNS_OUTBOX set it does not send APNs and writes what it would send to a file (dev-stack.sh sets it by default). This reads that file
// and checks the pushed content-state equals what the phone computes from its own ledger (buildLaState in state.ts): the phone computes it itself while the app is open, the server pushes it while it is not, and the two must match.
// The simulator cannot get Live Activity push tokens (no push permission), so on the phone side a script sends requests with the app's own API client, and the tokens are fake.
// Needs PP_APNS_OUTBOX (file path) and PP_OUTBOX (verification-code outbox); skipped when the service is not running, api_version < 3, or no file is given.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PP_API, NO_API } from '../testing/devStack.test-helper.ts';

(globalThis as any).__DEV__ = true;
const BASE = PP_API;
const H = { 'x-forwarded-proto': 'https' };
const outbox = process.env.PP_OUTBOX ?? resolve(process.cwd(), '../../services/account/.run-dev/email-outbox.jsonl');
const APNS = process.env.PP_APNS_OUTBOX;
const conf: any = await fetch(`${BASE}/v1/server-config`, { headers: H }).then((r) => (r.ok ? r.json() : null), () => null);
const skip = NO_API ? NO_API : !conf ? 'account service not running' : (conf.api_version ?? 0) < 3 ? 'server api_version < 3 (no Dynamic Island endpoint)' : !APNS ? 'PP_APNS_OUTBOX not given' : false;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lines = (): any[] => (existsSync(APNS!) ? readFileSync(APNS!, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
/** Search from line `from` onward (earlier ones are previous pushes) */
async function waitFor(pred: (x: any) => boolean, from = 0, ms = 6000): Promise<any> {
  for (let t = 0; t < ms; t += 100) {
    const hit = lines().slice(from).findLast(pred);
    if (hit) return hit;
    await sleep(100);
  }
  assert.fail('this push did not show up in the file in time');
}

test('LA-E2E phone registers token, computer reports summary: the pushed content-state equals what the phone computes itself, secret-looking commands are handled the same on both sides; turning plaintext off pushes counts-only immediately', { skip }, async () => {
  const { api, setApiBase } = await import('../services/api.ts');
  const { actionMessage, newIdentity, sign } = await import('../pairing/identity.ts');
  const { qid } = await import('../sync/multi.ts');
  const { buildLaState } = await import('./state.ts');
  setApiBase(BASE);

  // Phone: register an account and register this phone
  const email = `la-e2e-${Date.now()}@example.com`;
  const st = await api.emailStart(email);
  let code: string | undefined;
  for (let i = 0; i < 30 && !code; i++) {
    if (existsSync(outbox)) code = readFileSync(outbox, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).findLast((x: any) => JSON.stringify(x).includes(email))?.code;
    if (!code) await sleep(100);
  }
  assert.ok(code, 'verification code received');
  const session = (await api.emailVerify(st.challenge_id, code!, 'pp-dev-password-1')).session;
  const phone = newIdentity();
  await api.registerPhone(session.access_token, phone, 'iPhone dev test', 'ios');

  // Computer: produce a code, the phone scans it (claim) and they are paired
  const pc = newIdentity();
  const call = async (method: string, p: string, body?: unknown, extra: Record<string, string> = {}) => {
    const r = await fetch(BASE + p, { method, headers: { ...H, 'content-type': 'application/json', ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : {} };
  };
  const pcSigned = async (method: string, p: string, body?: unknown) => {
    const c = (await call('POST', `/v1/devices/${pc.id}/challenge`)).body;
    return call(method, p, body, { 'x-device-id': pc.id, 'x-nonce': c.nonce, 'x-signature': sign(pc, actionMessage(pc.id, c.nonce, method, p)) });
  };
  const offer = await call('POST', '/v1/pc-offers', { pc_device_id: pc.id, sign_public_key: pc.signPub, agree_public_key: pc.agreePub, label: 'Dev Mac', platform: 'macos' });
  assert.equal(offer.status, 201);
  await api.claimOffer(session.access_token, offer.body.offer_id, phone.id);

  // The phone registers the token used to start the Dynamic Island (this is what uploadToken in the app's liveActivity.ts sends)
  const token = 'ab'.repeat(32);
  await api.putLiveActivityToken(phone, { kind: 'start', token, env: 'sandbox', lang: 'zh-CN', plain: true });

  // The computer computes the summary with the same rules as the phone: buildLaState's top minus pc_id and pc (filled in by the server)
  const since = '2026-11-12T09:00:00Z';
  const ledgerOf = (cmd: string, title: string) => ({
    cards: [{ id: qid(pc.id, 'c1'), kind: 'permission', task_id: qid(pc.id, 't1'), since, choices: ['allow', 'deny'], command: cmd, title }],
    tasks: [{ id: qid(pc.id, 't1'), name: 'Relay disconnect test', project: 'p', stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: since }],
  });
  const computers = [{ pc: pc.id, label: 'Dev Mac', online: true }] as any;
  let seq = Date.now();
  async function report(cmd: string, title: string, raw?: Record<string, unknown>) {
    const mine = buildLaState({ ledger: ledgerOf(cmd, title) as any, computers, plain: true })!;
    const { pc_id: _p, pc: _n, ...top } = mine.top as any;
    const r = await pcSigned('POST', '/v1/push/live-activity', { seq: ++seq, waiting: mine.w, running: mine.r, top: raw ? { ...top, ...raw } : top });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    return mine;
  }

  // 1. Ordinary command: the pushed content-state is exactly what the phone computes itself
  const before = lines().length;
  const mine1 = await report('node chaos.mjs --drop 0.3 --duration 60', 'Test whether messages survive a dropped connection');
  const l1 = await waitFor((x) => x.device_id === phone.id && x.kind === 'liveactivity', before);
  assert.equal(l1.event, 'start');
  assert.equal(l1.token_kind, 'start');
  assert.equal(l1.token, token);
  assert.equal(l1.env, 'sandbox');
  assert.equal(l1.headers['apns-push-type'], 'liveactivity');
  assert.match(l1.headers['apns-topic'], /\.push-type\.liveactivity$/);
  assert.equal(l1.payload.aps['attributes-type'], 'PPActivityAttributes', 'same as the Swift type name, otherwise the system cannot start it');
  assert.deepEqual(l1.payload.aps['content-state'], mine1, 'server push = what the phone computes itself');
  assert.equal(l1.payload.aps.alert?.body, '有 1 件事等你', 'in the language registered with the token'); // zh-ok: the token was registered with lang zh-CN

  // After it starts the system gives this block an update token and the app registers it (updateToken in liveActivity.ts); afterwards the server uses it to send update
  const upd = 'cd'.repeat(32);
  await api.putLiveActivityToken(phone, { kind: 'update', token: upd, env: 'sandbox', lang: 'zh-CN', plain: true, activity: 'ECDECE8E-A28B-42D3-BC9F-2A4B31FBBCDC' });

  // 2. The computer did not recognize it and passes up a secret-looking command as is: the server falls back by stripping it, and the result equals what the phone computes itself (same rules on both sides)
  await sleep(2500); // The same phone gets at most one push every 2 seconds
  const n2 = lines().length;
  const mine2 = await report(`docker login -u bob -p ${'hun'}${'ter2'}`, 'Log in to the image registry', { cmd: `docker login -u bob -p ${'hun'}${'ter2'}`, act: 'allow' });
  assert.equal(mine2.top!.cmd, undefined, 'the phone computes it itself: the command is dropped');
  assert.equal(mine2.top!.act, 'open');
  const l2 = await waitFor((x) => x.device_id === phone.id && x.kind === 'liveactivity', n2);
  assert.equal(l2.event, 'update');
  assert.equal(l2.token, upd, 'uses the update token');
  assert.deepEqual(l2.payload.aps['content-state'], mine2, 'after the server fallback = what the phone computes itself');
  assert.ok(!JSON.stringify(l2).includes('hunter2'), 'not one character of the secret was pushed');

  // 3. Turn plaintext off and re-register: the server immediately pushes once with counts only (does not wait for the computer's next report, nor for 2 seconds)
  const n3 = lines().length;
  await api.putLiveActivityToken(phone, { kind: 'start', token, env: 'sandbox', lang: 'zh-CN', plain: false });
  const l3 = await waitFor((x) => x.device_id === phone.id && x.kind === 'liveactivity', n3, 3000);
  const plainOff = buildLaState({ ledger: ledgerOf('npm test', 'Run tests') as any, computers, plain: false })!;
  assert.deepEqual(l3.payload.aps['content-state'], plainOff, 'counts only, equal to what the phone computes itself when plaintext is off');
  assert.ok(!JSON.stringify(l3.payload).includes('Relay disconnect test'), 'task name is not pushed');
});
