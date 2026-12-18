// Session sign-out, sign-out-and-wipe, and account deletion (services/session.tsx; node cannot load .tsx, so these tests can only read the source and check it).
// Once the logic moves into a .ts file, turn this into real unit tests and delete this one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const src = readFileSync(path.join(here, 'session.tsx'), 'utf8');
function body(name: string): string {
  const i = src.indexOf(`async ${name}(`);
  assert.ok(i >= 0, `${name} not found in session.tsx`);
  let depth = 0;
  for (let j = src.indexOf('{', i); j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(i, j + 1);
  }
  throw new Error('unbalanced parentheses');
}
const calls = (b: string, f: string) => new RegExp(`\\b${f}\\(`).test(b);

test('SS-1 after account deletion the device is wiped: login, device key and connected PCs, recordings and voice settings, and the last email are all cleared, back to the sign-in page', () => {
  const b = body('deleteAccount');
  for (const f of ['clearSession', 'clearVoice', 'afterAccountDeleted']) assert.ok(calls(b, f), `deleteAccount did not call ${f}`);
  assert.match(b, /clearVoice\(\{\s*prefs:\s*true\s*\}\)/, 'voice settings must be deleted too');
  assert.match(b, /saveLastEmail\(null\)/, 'the last email must be cleared');
  assert.match(b, /setAccount\(null\)/);
});

test('SS-2 after account deletion no more push for this account and the Dynamic Island is dismissed (both sign-out paths do it)', () => {
  for (const name of ['signOutWith', 'signOutClean']) {
    const b = body(name);
    assert.ok(calls(b, 'stopPush') && calls(b, 'stopLiveActivity'), `${name} did not stop push or the Dynamic Island`);
  }
  const b = body('deleteAccount');
  assert.ok(calls(b, 'stopPush'), 'deleteAccount did not call stopPush: the push token would still be registered after deletion');
  assert.ok(calls(b, 'stopLiveActivity'), 'deleteAccount did not call stopLiveActivity: the Dynamic Island would still be up after deletion');
});

test('SS-3 sign out and wipe: first have the server remove this phone; if offline, stop there and clear nothing', () => {
  const b = body('signOutClean');
  const iLogout = b.indexOf('api.logout(');
  const iClear = b.indexOf('clearSession(');
  assert.ok(iLogout >= 0 && iClear > iLogout, 'api.logout must come before the wipe');
  assert.doesNotMatch(b.slice(iLogout, iClear), /api\.logout\([^)]*\)\s*\.catch/, 'the logout error is swallowed, so the wipe would continue offline');
  assert.doesNotMatch(b.slice(0, iClear), /try\s*\{[^}]*api\.logout/s, 'logout is wrapped in try, so the wipe would continue offline');
});

// ---- added after review ----
test('SS-4 when sign-out-and-wipe is offline the UI says a connection is needed (SignOutSheet in AccountScreen catches the error and shows one line)', () => {
  const a = readFileSync(path.join(here, '../screens/me/AccountScreen.tsx'), 'utf8');
  const i = a.indexOf('await signOutClean()');
  assert.ok(i > 0);
  assert.match(a.slice(i, i + 300), /catch \{[\s\S]*setErr\(true\)/);
  assert.match(a, /\{err \?[\s\S]{0,200}tr\('[\w.]+'\)/, 'no message shown on error');
});

test('SS-5 pairing/store.ts wipeLocal: every keychain item this phone has written is cleared, and the sync cache too', () => {
  const st = readFileSync(path.join(here, '../pairing/store.ts'), 'utf8');
  const written = new Set([...st.matchAll(/setGenericPassword\([^;]*?service: (\w+_SERVICE)/g)].map((m) => m[1]));
  const i = st.indexOf('async function wipeLocal(');
  const w = st.slice(i, st.indexOf('\n}\n', i));
  const cleared = new Set([...w.matchAll(/(\w+_SERVICE)/g)].map((m) => m[1]));
  assert.ok(written.size >= 6, `only found ${written.size} keychain services being written`);
  assert.deepEqual([...written].filter((s) => !cleared.has(s)), [], 'wipeLocal missed some');
  assert.match(w, /clearSyncCache\(\)/);
  assert.match(w, /stopSync\(\)/);
});

test('SS-6 re-confirming with Apple or Google before deletion: signing in as a different account must be blocked, and must not create a new account for that Apple / Google identity as a side effect', () => {
  const b = body('reauthWith');
  // Since 2026-11-29 this uses an endpoint that only confirms and never creates an account: if the sign-in method is not this account's the server returns 409 other_account, and the phone reports other_account as well
  assert.ok(calls(b, 'api.reauthProvider'), 'reauthWith does not go through api.reauthProvider');
  assert.match(b, /other_account[\s\S]*throw[\s\S]*other_account/, 'signing in as a different account is not blocked');
  assert.doesNotMatch(b, /api\.providerLogin\(/, 'confirmation must not call the sign-in endpoint');
  // providerLogin creates an account the first time it sees an Apple / Google identity (see the providerLogin comment in api.ts). Confirmation must pass an "only confirm, do not create" flag, or use a dedicated confirmation endpoint
  assert.doesNotMatch(b, /api\.providerLogin\(provider, idToken\)\s*;/, 'reauthWith calls providerLogin directly: confirming with a different Apple / Google account would make the server create a new account for it before blocking it');
});

test('SS-7 privacy policy: an ordinary sign-out also deletes recordings (signOutWith calls clearVoice)', () => {
  assert.ok(calls(body('signOutWith'), 'clearVoice'));
});

test('SS-8 token refresh really goes through the sharedBy wrapper (a concurrent refresh with the same refresh token is exchanged only once), not by calling api.refresh directly', () => {
  const t = readFileSync(path.join(here, 'tokens.ts'), 'utf8');
  assert.match(t, /const refreshOnce = sharedBy\(\(refreshToken: string\) => api\.refresh\(refreshToken\)\)/);
  const rest = t.replace(/const refreshOnce = sharedBy\([^\n]*\n/, '');
  assert.doesNotMatch(rest, /api\.refresh\(/, 'elsewhere in tokens.ts api.refresh is still called directly');
});
