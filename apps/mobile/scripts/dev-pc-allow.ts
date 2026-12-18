// For development: simulate the computer tapping "Allow" when "a new phone is added to the account".
// After a second phone (e.g. the iPhone simulator used for regression) signs in to the same account it stops at "tap Allow at your computer"; run this to let it through.
// Usage: node apps/mobile/scripts/dev-pc-allow.ts [--cfg dev-relay-demo.local.json]
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { actionMessage, pcAllowMessage, sign, type Identity } from '../src/pairing/identity.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const cfgArg = process.argv.indexOf('--cfg');
const cfg = JSON.parse(readFileSync(path.resolve(here, '..', cfgArg > 0 ? process.argv[cfgArg + 1] : 'dev-relay-demo.local.json'), 'utf8'));
const API = process.env.PP_API ?? 'http://127.0.0.1:8090';
const H = { 'content-type': 'application/json', 'x-forwarded-proto': 'https' };
const pc: Identity = { id: cfg.pc.id, signPriv: cfg.pc.sign_priv, signPub: cfg.pc.sign_pub, agreePriv: cfg.pc.agree_priv, agreePub: cfg.pc.agree_pub };

async function pcCall(method: string, p: string, body?: unknown) {
  const c = await fetch(`${API}/v1/devices/${pc.id}/challenge`, { method: 'POST', headers: H }).then((r) => r.json());
  const r = await fetch(`${API}${p}`, {
    method,
    headers: { ...H, 'x-device-id': pc.id, 'x-nonce': c.nonce, 'x-signature': sign(pc, actionMessage(pc.id, c.nonce, method, p)) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : {} };
}

const list = await pcCall('GET', '/v1/access-requests');
const pending = ((list.body.requests ?? []) as any[]).filter((r) => r.status === 'pending' || r.status === undefined);
if (pending.length === 0) {
  console.log('no phone waiting for approval', list.status, JSON.stringify(list.body).slice(0, 300));
  process.exit(0);
}
for (const rq of pending) {
  const sig = sign(pc, pcAllowMessage(rq.request_id, pc.id, rq.phone_device_id, rq.phone_sign_public_key, rq.phone_agree_public_key));
  const r = await pcCall('POST', `/v1/access-requests/${rq.request_id}/allow`, { signature: sig });
  console.log('allowed', rq.phone_device_id, rq.phone_label ?? '', '→', r.status, JSON.stringify(r.body));
}
