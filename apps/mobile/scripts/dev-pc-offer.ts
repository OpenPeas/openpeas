// For development: the simulated computer offers a code, waits for the phone to scan it, and after the scan gets the computer's relay credentials,
// and writes the config dev-relay.local.json (not committed) that the simulated computer (dev-fake-pc.ts) needs. On the phone side it goes through the real pairing flow in the app.
// Usage: node apps/mobile/scripts/dev-pc-offer.ts [--name "Dev computer"]
//   The code is printed and also written to apps/mobile/dev-pc-code.local.txt (not committed); paste it into the app's "Connect a computer" page (while the camera is not wired up).
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { actionMessage, challengeMessage, newIdentity, sign } from '../src/pairing/identity.ts';
import { encodePairPayload } from '../src/pairing/payload.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const API = process.env.PP_API ?? 'http://127.0.0.1:8090';
// The relay address is taken from the server config like the phone does (PP_RELAY can override it)
const RELAY_OVERRIDE = process.env.PP_RELAY;
const nameArg = process.argv.indexOf('--name');
const NAME = nameArg > 0 ? process.argv[nameArg + 1] : 'Dev computer (simulated)';
// Simulate a second computer: --cfg dev-relay-2.local.json (default dev-relay.local.json)
const cfgArg = process.argv.indexOf('--cfg');
const CFG = cfgArg > 0 ? process.argv[cfgArg + 1] : 'dev-relay.local.json';
const pc = newIdentity();

async function call(method: string, p: string, body?: unknown, extra: Record<string, string> = {}) {
  const r = await fetch(API + p, { method, headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https', ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  if (r.status >= 300) throw new Error(`${method} ${p} → ${r.status} ${text}`);
  return text ? JSON.parse(text) : {};
}

async function signed(method: string, p: string) {
  const c = await call('POST', `/v1/devices/${pc.id}/challenge`);
  return call(method, p, undefined, { 'x-device-id': pc.id, 'x-nonce': c.nonce, 'x-signature': sign(pc, actionMessage(pc.id, c.nonce, method, p)) });
}

async function offer() {
  const o = await call('POST', '/v1/pc-offers', { pc_device_id: pc.id, sign_public_key: pc.signPub, agree_public_key: pc.agreePub, label: NAME, platform: 'macos' });
  const code = encodePairPayload({ v: 1, s: API, o: o.offer_id, d: pc.id, n: NAME, sk: pc.signPub, ak: pc.agreePub, e: Math.floor(Date.parse(o.expires_at) / 1000) });
  writeFileSync(path.resolve(here, '../dev-pc-code.local.txt'), code + '\n');
  console.log(`computer offers a code (expires ${new Date(o.expires_at).toLocaleTimeString()}):\n${code}`);
  return o;
}

async function main() {
  let o = await offer();
  for (;;) {
    // Rotate the code every 5 minutes; long-poll in between, waiting for the phone to scan
    if (Date.parse(o.expires_at) - Date.now() < 15_000) o = await offer();
    const st = await signed('GET', `/v1/pc-offers/${o.offer_id}?wait=20`);
    if (st.status === 'claimed') {
      const c = st.claimed;
      console.log(`scanned: phone ${c.phone_device_id} (${c.phone_label}), account ${c.account_email ?? 'hidden email address'}`);
      const ch = await call('POST', `/v1/devices/${pc.id}/challenge`);
      const cred = await call('POST', `/v1/devices/${pc.id}/token`, { nonce: ch.nonce, signature: sign(pc, challengeMessage(pc.id, ch.nonce)) });
      const out = {
        note: 'For development, generated locally, not committed. Written by dev-pc-offer.ts, used by dev-fake-pc.ts',
        url: RELAY_OVERRIDE ?? (await (await fetch(`${API}/v1/server-config`, { headers: { 'x-forwarded-proto': 'https' } })).json()).relay_url,
        pc: { id: pc.id, username: cred.mqtt_username, password: cred.mqtt_password, agree_priv: pc.agreePriv, agree_pub: pc.agreePub, sign_priv: pc.signPriv, sign_pub: pc.signPub },
        phone: { id: c.phone_device_id, agree_pub: c.phone_agree_public_key },
        topics: { pc_inbox: `pp/v1/d/${pc.id}/#`, pc_to_phone: `pp/v1/d/${c.phone_device_id}/from/${pc.id}/` },
      };
      writeFileSync(path.resolve(here, '..', CFG), JSON.stringify(out, null, 2) + '\n', { mode: 0o600 });
      console.log(`wrote ${CFG}, you can now run dev-fake-pc.ts --cfg ${CFG}`);
      return;
    }
    if (st.status === 'expired' || st.status === 'cancelled') o = await offer();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
