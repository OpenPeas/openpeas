// Account disabled (APB1) against the real backend: the phone's API client + the local dev environment (dev-stack.sh with ADMIN_ENABLED=1).
// Disable and restore go through the admin backend's endpoints (POST /admin/api/accounts/{id}/disable|enable). An admin must be created first, with the username and password in the environment variables
// PP_ADMIN_USER and PP_ADMIN_PW (services/account/src/admin/cli.ts create); skipped when /admin is not enabled or no admin is given.
// Backend behaviour:
//   - Sign-in: 403 account_disabled only after the identity check passes; a wrong password is still 401 invalid_credentials;
//   - Session refresh and device-signed requests (including getting a relay credential) return 403 account_disabled;
//   - Ordinary requests carrying a session: always 403 account_disabled, and the phone goes straight to the disabled page;
//   - The relay immediately disconnects this account's devices, and reconnecting with the old credential is refused (the phone gets bad_auth and fetches a credential again, disabled.ts relayRecheck);
//   - After recovery sign-in works normally; the refresh token from before disabling returns a plain 401 after recovery.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { resolve } from 'node:path';
import { PP_API, NO_API } from '../testing/devStack.test-helper.ts';

(globalThis as any).__DEV__ = true;
const BASE = PP_API;
const outbox = process.env.PP_OUTBOX ?? resolve(process.cwd(), '../../services/account/.run-dev/email-outbox.jsonl');
// Local development is http while the server accepts only https: send this header as the other integration tests do
const H = { 'x-forwarded-proto': 'https' };
const ADMIN_USER = process.env.PP_ADMIN_USER;
const ADMIN_PW = process.env.PP_ADMIN_PW;
const up = await fetch(`${BASE}/v1/server-config`, { headers: H }).then((r) => r.ok, () => false);
const adminUp = up ? await fetch(`${BASE}/admin/api/login`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: '{}' }).then((r) => r.status !== 404, () => false) : false;
const skip = NO_API ? NO_API : !up ? 'account service not running' : !adminUp ? 'account service has no admin backend (ADMIN_ENABLED=1)' : !ADMIN_USER || !ADMIN_PW ? 'no admin given (PP_ADMIN_USER, PP_ADMIN_PW)' : false;

const PW = 'pp-dev-password-1';
const host = BASE ? new URL(BASE).host : ''; // when PP_API is not set all the tests below are skipped, so this must not crash first

// Admin sign-in in two steps (two-step verification added 2026-11-16): a correct password returns 200 {next} with a pp_admin pending verification;
// if not yet bound (totp_setup) bind on the spot, if already bound (totp) compute the code with PP_ADMIN_TOTP_SECRET. Before running, couchship-admin reset-2fa can return it to unbound.
function totp(secretB32: string, now = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of secretB32.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const h = createHmac('sha1', key).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000)).padStart(6, '0');
}

async function admin() {
  const base = { ...H, 'content-type': 'application/json', 'x-pp-admin': '1', origin: `https://${host}` };
  const r = await fetch(`${BASE}/admin/api/login`, { method: 'POST', headers: base, body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PW }) });
  assert.equal(r.status, 200, 'admin password sign-in');
  const cookie = /pp_admin=[^;]+/.exec(r.headers.get('set-cookie') ?? '')?.[0];
  assert.ok(cookie, 'got pp_admin');
  const next = ((await r.json()) as any).next;
  const ch = { ...base, cookie: cookie! };
  // After the two steps pass, the server swaps in a formal session (a new pp_admin), and the new one is used afterwards
  let full = cookie!;
  const take = (x: Response) => (full = /pp_admin=[^;]+/.exec(x.headers.get('set-cookie') ?? '')?.[0] ?? full);
  if (next === 'totp_setup') {
    const s: any = await fetch(`${BASE}/admin/api/2fa/setup`, { method: 'POST', headers: ch, body: '{}' }).then((x) => x.json());
    const e = await fetch(`${BASE}/admin/api/2fa/enable`, { method: 'POST', headers: ch, body: JSON.stringify({ code: totp(s.secret) }) });
    assert.equal(e.status, 200, 'bind two-step verification');
    take(e);
  } else {
    assert.ok(process.env.PP_ADMIN_TOTP_SECRET, 'the admin has already bound two-step verification: give PP_ADMIN_TOTP_SECRET, or run couchship-admin reset-2fa first');
    const v = await fetch(`${BASE}/admin/api/2fa/verify`, { method: 'POST', headers: ch, body: JSON.stringify({ code: totp(process.env.PP_ADMIN_TOTP_SECRET!) }) });
    assert.equal(v.status, 204, 'two-step verification');
    take(v);
  }
  const h = { ...H, cookie: full, 'x-pp-admin': '1', origin: `https://${host}`, 'content-type': 'application/json' };
  return {
    async accountId(email: string): Promise<string> {
      const j: any = await fetch(`${BASE}/admin/api/accounts?q=${encodeURIComponent(email)}`, { headers: h }).then((x) => x.json());
      const list = j.accounts ?? j.items ?? j;
      const a = (Array.isArray(list) ? list : []).find((x: any) => (x.email ?? '').toLowerCase() === email.toLowerCase()) ?? list[0];
      assert.ok(a?.id?.startsWith('a_'), `account found: ${JSON.stringify(j).slice(0, 200)}`);
      return a.id;
    },
    async set(id: string, on: 'disable' | 'enable') {
      // Disabling carries a note; restoring takes no body (400 if one is sent)
      const r = await fetch(`${BASE}/admin/api/accounts/${id}/${on}`, on === 'disable' ? { method: 'POST', headers: h, body: JSON.stringify({ note: 'phone integration APB1' }) } : { method: 'POST', headers: (({ 'content-type': _c, ...rest }) => rest)(h) });
      assert.ok(r.status >= 200 && r.status < 300, `${on} returned ${r.status} ${await r.text()}`);
    },
  };
}

test('APB1 against the real backend: after disabling, sign-in, refresh and getting a relay credential go to the disabled page, requests carrying a session get 401, the relay refuses the old credential; sign in again after restoring', { skip }, async () => {
  const { api, setApiBase, setOnAccountDisabled } = await import('./api.ts');
  const { newIdentity } = await import('../pairing/identity.ts');
  const { connectMqtt } = await import('../relay/mqttClient.ts');
  setApiBase(BASE);
  const email = `apb1-${Date.now()}@example.com`;

  // Sign up, sign in, register this phone, get a relay credential
  const start = await api.emailStart(email);
  let code: string | undefined;
  for (let i = 0; i < 30 && !code; i++) {
    if (existsSync(outbox)) code = readFileSync(outbox, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).findLast((x: any) => x.to === email || JSON.stringify(x).includes(email))?.code;
    if (!code) await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(code, 'received the verification code');
  const s0 = (await api.emailVerify(start.challenge_id, code!, PW)).session;
  const me = newIdentity();
  await api.registerPhone(s0.access_token, me, 'iPhone integration', 'ios');
  const cred = await api.relayCredentials(me);
  const relay = ((await fetch(`${BASE}/v1/server-config`, { headers: H }).then((r) => r.json())) as any).relay_url as string;

  let hits = 0;
  setOnAccountDisabled(() => {
    hits += 1;
  });
  try {
    const ad = await admin();
    const id = await ad.accountId(email);
    await ad.set(id, 'disable');

    // Wrong password: still 401, does not go to the disabled page (does not reveal that the account is disabled)
    await assert.rejects(api.emailLogin(email, 'wrong-password-123'), (e: any) => e.status === 401 && e.code === 'invalid_credentials');
    assert.equal(hits, 0);
    // Correct password: 403 account_disabled, goes to the disabled page
    await assert.rejects(api.emailLogin(email, PW), (e: any) => e.status === 403 && e.code === 'account_disabled');
    assert.equal(hits, 1);
    // Refresh session: 403 (an invalidated old session is also 403, not 401)
    await assert.rejects(api.refresh(s0.refresh_token), (e: any) => e.status === 403 && e.code === 'account_disabled');
    assert.equal(hits, 2);
    // Ordinary request carrying a session: always 403 account_disabled, straight to the disabled page
    await assert.rejects(api.devices(s0.access_token), (e: any) => e.status === 403 && e.code === 'account_disabled');
    assert.equal(hits, 3, '403 goes to the disabled page');
    // Device-signed relay credential: 403
    await assert.rejects(api.relayCredentials(me), (e: any) => e.status === 403 && e.code === 'account_disabled');
    assert.equal(hits, 4);
    // Relay: reconnecting with the old credential is refused (bad_auth), and the phone fetches a credential again because of it
    const err = await new Promise<string>((done) => {
      const c = connectMqtt({
        url: relay,
        clientId: me.id,
        username: cred.mqtt_username,
        password: cred.mqtt_password,
        clean: false,
        keepaliveSec: 30,
        subscribe: [],
        onMessage: () => {},
        onStatus: (u) => {
          if (u) (c.close(), done('connected'));
        },
        onError: (e) => {
          if (e === 'socket') return;
          c.close();
          done(e);
        },
      });
      setTimeout(() => (c.close(), done('timeout')), 8000);
    });
    assert.equal(err, 'bad_auth', 'the relay refuses the old credential of a disabled account');

    // Restore: sign-in works normally; the refresh token from before disabling returns a plain 401
    await ad.set(id, 'enable');
    hits = 0;
    const s1 = (await api.emailLogin(email, PW)).session;
    assert.ok(s1.access_token);
    await assert.rejects(api.refresh(s0.refresh_token), (e: any) => e.status === 401);
    assert.equal(hits, 0);
  } finally {
    setOnAccountDisabled(null);
  }
});
