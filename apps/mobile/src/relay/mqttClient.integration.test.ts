// Connects to the local development relay (the dev-stack WebSocket port, address taken from server-config). Skipped when PP_API is not set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { connectMqtt } from './mqttClient.ts';
import { PP_API } from '../testing/devStack.test-helper.ts';

(globalThis as any).__DEV__ = true; // the way api.ts does it in dev builds (the local http server needs x-forwarded-proto)

// No longer reads the old-format dev-relay.local.json or hard-codes 18792. Follows pairing.integration:
// register the phone and have the computer scan into the account on the spot, get both sides relay credentials (POST /v1/devices/{id}/token), and take the relay address from relay_url in server-config.
type Dev = { id: string; username: string; password: string };
type Pair = { url: string; pc: Dev; phone: Dev; topics: { phone_inbox: string; pc_inbox: string; pc_to_phone: string; phone_to_pc: string } };
const H = { 'content-type': 'application/json', 'x-forwarded-proto': 'https' };
const outbox = process.env.PP_OUTBOX ?? path.resolve(process.cwd(), '../../services/account/.run-dev/email-outbox.jsonl');

let cached: Promise<Pair | null> | null = null;
function ready(): Promise<Pair | null> {
  return (cached ??= (async () => {
    if (!PP_API) return null;
    const conf = await fetch(`${PP_API}/v1/server-config`, { headers: H }).then((r) => (r.ok ? r.json() : null), () => null);
    if (!conf?.relay_url) return null;
    const { api, setApiBase } = await import('../services/api.ts');
    const { newIdentity } = await import('../pairing/identity.ts');
    setApiBase(PP_API);
    const email = `mqtt-${Date.now()}-${rnd()}@example.com`;
    const pw = 'pp-dev-password-1';
    const st = await api.emailStart(email);
    let code: string | undefined;
    for (let i = 0; i < 50 && !code; i++) {
      if (existsSync(outbox)) code = readFileSync(outbox, 'utf8').trim().split('\n').filter((l) => l.includes(email)).map((l) => JSON.parse(l).code).at(-1);
      if (!code) await sleep(100);
    }
    assert.ok(code, 'no verification code received');
    const tok = (await api.emailVerify(st.challenge_id, code!, pw)).session.access_token;
    const phone = newIdentity();
    await api.registerPhone(tok, phone, 'mqtt test phone', 'ios');
    const pc = newIdentity();
    const offer = await fetch(`${PP_API}/v1/pc-offers`, { method: 'POST', headers: H, body: JSON.stringify({ pc_device_id: pc.id, sign_public_key: pc.signPub, agree_public_key: pc.agreePub, label: 'mqtt test computer', platform: 'macos' }) }).then((r) => r.json());
    await api.claimOffer(tok, offer.offer_id, phone.id);
    const cp = await api.relayCredentials(phone);
    const cc = await api.relayCredentials(pc);
    return {
      url: conf.relay_url,
      phone: { id: phone.id, username: cp.mqtt_username, password: cp.mqtt_password },
      pc: { id: pc.id, username: cc.mqtt_username, password: cc.mqtt_password },
      topics: { phone_inbox: `pp/v1/d/${phone.id}/#`, pc_inbox: `pp/v1/d/${pc.id}/#`, pc_to_phone: `pp/v1/d/${phone.id}/from/${pc.id}/`, phone_to_pc: `pp/v1/d/${pc.id}/from/${phone.id}/` },
    } as Pair;
  })());
}

function waitFor(cond: () => boolean, ms = 5000): Promise<void> {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const iv = setInterval(() => {
      if (cond()) (clearInterval(iv), resolve());
      else if (Date.now() - t0 > ms) (clearInterval(iv), reject(new Error('timeout')));
    }, 20);
  });
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rnd = () => Math.random().toString(36).slice(2, 8);

test('computer to phone and phone to computer both arrive (including Chinese)', async (t) => {
  const p = await ready();
  if (!p) return t.skip('PP_API not set or the server gave no relay_url');
  const toPhone: string[] = [];
  const toPc: string[] = [];
  const phone = connectMqtt({ url: p.url, clientId: p.phone.id, username: p.phone.username, password: p.phone.password, clean: true, subscribe: [{ topic: p.topics.phone_inbox, qos: 1 }], onMessage: (_t, m) => toPhone.push(m) });
  const pc = connectMqtt({ url: p.url, clientId: `pc-${p.pc.id}`, username: p.pc.username, password: p.pc.password, clean: true, subscribe: [{ topic: p.topics.pc_inbox, qos: 1 }], onMessage: (_t, m) => toPc.push(m) });
  try {
    await waitFor(() => phone.connected() && pc.connected());
    await sleep(200);
    pc.publish(p.topics.pc_to_phone + 'ctl', '有一张卡要你决定'); // zh-ok
    phone.publish(p.topics.phone_to_pc + 'ctl', '允许 ✓'); // zh-ok
    await waitFor(() => toPhone.length === 1 && toPc.length === 1);
    assert.deepEqual(toPhone, ['有一张卡要你决定']); // zh-ok
    assert.deepEqual(toPc, ['允许 ✓']); // zh-ok
  } finally {
    phone.close();
    pc.close();
  }
});

test('wrong password: reports bad_auth, does not count as connected, cannot publish', async (t) => {
  const p = await ready();
  if (!p) return t.skip('PP_API not set or the server gave no relay_url');
  const errs: string[] = [];
  const c = connectMqtt({ url: p.url, clientId: `x-${rnd()}`, username: p.phone.username, password: 'wrong', reconnectMinMs: 60000, onError: (e) => errs.push(e) });
  try {
    await waitFor(() => errs.includes('bad_auth'));
    assert.equal(c.connected(), false);
    assert.equal(c.publish(p.topics.phone_to_pc + 'ctl', 'y'), false);
  } finally {
    c.close();
  }
});

test('persistent session: messages the computer sent while the phone was offline are filled in order after the phone reconnects (connection layer)', async (t) => {
  const p = await ready();
  if (!p) return t.skip('PP_API not set or the server gave no relay_url');
  const opts = { url: p.url, clientId: p.phone.id, username: p.phone.username, password: p.phone.password };
  const a = connectMqtt({ ...opts, clean: true });
  await waitFor(() => a.connected());
  a.close();
  // create a persistent session and subscribe, then disconnect
  const b = connectMqtt({ ...opts, subscribe: [{ topic: p.topics.phone_inbox, qos: 1 }] });
  await waitFor(() => b.connected());
  await sleep(200);
  b.close();
  await sleep(100);
  const pc = connectMqtt({ url: p.url, clientId: `pc-${p.pc.id}`, username: p.pc.username, password: p.pc.password, clean: true });
  await waitFor(() => pc.connected());
  for (const m of ['one', 'two', 'three']) pc.publish(p.topics.pc_to_phone + 'ctl', m);
  await sleep(300);
  pc.close();
  const got: string[] = [];
  const c = connectMqtt({ ...opts, onMessage: (_t, m) => got.push(m) });
  try {
    await waitFor(() => got.length >= 3);
    assert.deepEqual(got, ['one', 'two', 'three']);
  } finally {
    c.close();
  }
});

test('cannot publish to an unpaired device: the relay drops it and the other side does not receive it', async (t) => {
  const p = await ready();
  if (!p) return t.skip('PP_API not set or the server gave no relay_url');
  const toPc: string[] = [];
  const pc = connectMqtt({ url: p.url, clientId: `pc-${p.pc.id}`, username: p.pc.username, password: p.pc.password, clean: true, subscribe: [{ topic: p.topics.pc_inbox, qos: 1 }], onMessage: (_t, m) => toPc.push(m) });
  const phone = connectMqtt({ url: p.url, clientId: p.phone.id, username: p.phone.username, password: p.phone.password, clean: true });
  try {
    await waitFor(() => phone.connected() && pc.connected());
    await sleep(200);
    // impersonating another sender
    phone.publish(`pp/v1/d/${p.pc.id}/from/d_000000000000000000000000/ctl`, 'Impersonation');
    await sleep(500);
    assert.deepEqual(toPc, []);
  } finally {
    phone.close();
    pc.close();
  }
});
