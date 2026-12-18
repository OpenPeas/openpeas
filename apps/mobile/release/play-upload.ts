// Upload an AAB to a Google Play track (default internal testing, internal), using the Play Developer API v3, without fastlane.
// Usage: PLAY_SERVICE_ACCOUNT_JSON=<service account JSON key> node apps/mobile/release/play-upload.ts <app.aab> [internal|alpha|beta|production]
// The service account must be added under "Users and permissions" in Play Console, with the "release to testing tracks" permission for this app.
// While the app has never been officially released Play accepts only drafts: set PLAY_RELEASE_STATUS=draft (default completed).
// Docs: https://developers.google.com/android-publisher/edits
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const PKG = 'com.contrarian.couchship';
const API = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PKG}`;
const UPLOAD = `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${PKG}`;

const [aab, track = 'internal'] = process.argv.slice(2);
const keyPath = process.env.PLAY_SERVICE_ACCOUNT_JSON;
if (!aab || !keyPath) {
  console.error('Usage: PLAY_SERVICE_ACCOUNT_JSON=<key> node play-upload.ts <app.aab> [track]');
  process.exit(2);
}
const status = process.env.PLAY_RELEASE_STATUS ?? 'completed';

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

async function token(): Promise<string> {
  const sa = JSON.parse(readFileSync(keyPath!, 'utf8')) as { client_email: string; private_key: string };
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  const sig = b64url(createSign('RSA-SHA256').update(`${head}.${body}`).sign(sa.private_key));
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${body}.${sig}` }),
  });
  if (!r.ok) throw new Error(`failed to get token ${r.status} ${await r.text()}`);
  return ((await r.json()) as { access_token: string }).access_token;
}

async function call<T>(tok: string, method: string, url: string, body?: unknown, raw?: Buffer): Promise<T> {
  const r = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${tok}`, 'content-type': raw ? 'application/octet-stream' : 'application/json' },
    body: raw ? new Uint8Array(raw) : body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${method} ${url} → ${r.status} ${await r.text()}`);
  return (await r.json()) as T;
}

const tok = await token();
const edit = await call<{ id: string }>(tok, 'POST', `${API}/edits`, {});
console.log(`edit ${edit.id}, uploading ${aab}…`);
const bundle = await call<{ versionCode: number }>(tok, 'POST', `${UPLOAD}/edits/${edit.id}/bundles?uploadType=media`, undefined, readFileSync(aab));
await call(tok, 'PUT', `${API}/edits/${edit.id}/tracks/${track}`, { track, releases: [{ versionCodes: [String(bundle.versionCode)], status }] });
await call(tok, 'POST', `${API}/edits/${edit.id}:commit`);
console.log(`✓ versionCode ${bundle.versionCode} released to ${track} (${status})`);
