// Pure logic of the sign-in redesign: error code to text, Retry-After conversion,
// email check first, the 128 password cap, the resend countdown, the privacy policy and terms addresses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { authError, emailLooksValid, PASSWORD_MAX, RESEND_SECONDS, retryMinutes } from './authErrors.ts';
import { canResend, resendLeft } from './countdown.ts';
import { legalUrl, showOpenSource, siteLangPrefix, TERMS_VERSION } from './legal.ts';

const E = (status: number, code: string, extra: Record<string, unknown> = {}) => ({ status, code, ...extra });

// ---- One per status code ----

test('LV2-E1 no network (status 0 / network): cannot reach the server', () => {
  for (const step of ['login', 'check', 'send', 'code', 'change'] as const) assert.equal(authError(E(0, 'network'), step).key, 'error.network');
});

test('LV2-E2 400: when sending a code it is an email problem, otherwise a server error (no longer always "email format is wrong")', () => {
  assert.equal(authError(E(400, 'invalid_request'), 'send').key, 'error.email');
  for (const step of ['login', 'check', 'code', 'change'] as const) assert.equal(authError(E(400, 'invalid_request'), step).key, 'error.server');
});

test('LV2-E3 401 invalid_credentials: sign-in says "email or password is wrong", change password says the old password is wrong, and the password row turns red', () => {
  assert.deepEqual(authError(E(401, 'invalid_credentials'), 'login'), { key: 'error.credentials', field: 'password' });
  assert.deepEqual(authError(E(401, 'invalid_credentials'), 'change'), { key: 'error.oldPassword', field: 'password' });
});

test('LV2-E4 401 unauthenticated when submitting the code (code already used, challenge does not exist): treated as expired, resend is available at once', () => {
  assert.deepEqual(authError(E(401, 'unauthenticated'), 'code'), { key: 'error.codeExpired', field: 'code', codeDead: true });
});

test('LV2-E5 410 expired: "The code has expired, please get a new one", kept apart from "The code is wrong"', () => {
  assert.deepEqual(authError(E(410, 'expired'), 'code'), { key: 'error.codeExpired', field: 'code', codeDead: true });
  assert.deepEqual(authError(E(400, 'invalid_code'), 'code'), { key: 'error.code', field: 'code' });
  assert.equal(authError(E(401, 'invalid_code'), 'code').codeDead, undefined);
});

test('LV2-E6 422 weak_password: three sentences for too short, too common, too long', () => {
  const w = (reason?: string) => authError(E(422, 'weak_password', { data: { error: { code: 'weak_password' }, reason } }), 'check');
  assert.equal(w('too_short').key, 'error.pwShort');
  assert.equal(w('too_common').key, 'error.pwCommon');
  assert.equal(w('too_long').key, 'error.pwLong');
  assert.equal(w(undefined).key, 'error.pwShort');
  assert.equal(w('too_long').field, 'password');
});

test('LV2-E7 429: sign-in and change password mean too many wrong tries; send code, submit code and check password say "try again in {N} minutes"', () => {
  // Changed: say how many minutes to wait (it used to only say "try again later", and after two wrong tries it locked with no hint of how long); only the version without a number is used when the server gave no seconds
  assert.deepEqual(authError(E(429, 'rate_limited', { retryAfterSec: 30 }), 'login'), { key: 'error.lockedMin', params: { n: 1 } });
  assert.deepEqual(authError(E(429, 'rate_limited', { retryAfterSec: 900 }), 'change'), { key: 'error.lockedMin', params: { n: 15 } });
  assert.deepEqual(authError(E(429, 'rate_limited'), 'login'), { key: 'error.locked' });
  for (const step of ['check', 'send', 'code'] as const) assert.deepEqual(authError(E(429, 'rate_limited', { retryAfterSec: 125 }), step), { key: 'error.rateMin', params: { n: 3 } });
  // When the server gave no Retry-After, fall back to the version without a number
  assert.deepEqual(authError(E(429, 'rate_limited'), 'send'), { key: 'error.rate' });
});

test('LV2-E8 500 and other 5xx: the server errored, not written as cannot reach the server', () => {
  for (const s of [500, 502, 503]) assert.equal(authError(E(s, 'internal'), 'login').key, 'error.server');
});

test('LV2-E9 an unrecognized error code does not say "cannot connect"', () => {
  assert.equal(authError(E(409, 'conflict'), 'login').key, 'error.server');
  assert.equal(authError(undefined, 'login').key, 'error.network');
});

// ---- Retry-After conversion ----

test('LV2-R1 Retry-After seconds to minutes: round up, under 1 minute is 1, missing or garbage is null', () => {
  assert.equal(retryMinutes(1), 1);
  assert.equal(retryMinutes(59), 1);
  assert.equal(retryMinutes(60), 1);
  assert.equal(retryMinutes(61), 2);
  assert.equal(retryMinutes(3600), 60);
  assert.equal(retryMinutes(undefined), null);
  assert.equal(retryMinutes(0), null);
  assert.equal(retryMinutes(-5), null);
  assert.equal(retryMinutes(Number.NaN), null);
});

// ---- Email check first ----

test('LV2-M1 email checked on the phone first: has @, a dot after @, at most 254, no whitespace', () => {
  for (const ok of ['a@b.co', ' lin@example.com ', 'x.y+z@mail.example.org']) assert.equal(emailLooksValid(ok), true, ok);
  for (const bad of ['', 'abc', '@b.co', 'a@', 'a@b', 'a@.co', 'a@b.', 'a b@c.co', 'a@b@c.co', `${'a'.repeat(250)}@b.co`]) assert.equal(emailLooksValid(bad), false, bad);
});

// ---- Password cap of 128 ----

test('LV2-P1 password cap is 128, and every password box in the app carries maxLength={PASSWORD_MAX}', () => {
  assert.equal(PASSWORD_MAX, 128);
  const root = join(import.meta.dirname, '..', '..');
  const files: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.tsx')) files.push(p);
    }
  };
  walk(root);
  let seen = 0;
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    // Every secureTextEntry TextInput (and the FieldRow wrapping it) must have maxLength={PASSWORD_MAX} in the same tag
    const tags = src.split(/<TextInput|<FieldRow/).slice(1).map((s) => s.slice(0, s.indexOf('/>')));
    for (const tag of tags) {
      if (!tag.includes('secureTextEntry')) continue;
      seen++;
      assert.match(tag, /maxLength=\{PASSWORD_MAX\}/, `the password box in ${f} has no maxLength={PASSWORD_MAX}`);
    }
  }
  assert.ok(seen >= 1, 'should find at least one password box');
});

// ---- Countdown ----

test('LV2-C1 resend countdown of 60 seconds: computed from the time sent, tappable at 0; tappable at once when voided; not tappable while busy', () => {
  assert.equal(RESEND_SECONDS, 60);
  const t0 = 1_000_000;
  assert.equal(resendLeft(t0, t0, 60), 60);
  assert.equal(resendLeft(t0, t0 + 1, 60), 60);
  assert.equal(resendLeft(t0, t0 + 12_000, 60), 48);
  assert.equal(resendLeft(t0, t0 + 59_001, 60), 1);
  assert.equal(resendLeft(t0, t0 + 60_000, 60), 0);
  assert.equal(resendLeft(t0, t0 + 600_000, 60), 0);
  // Setting the system clock back never goes above 60
  assert.equal(resendLeft(t0, t0 - 30_000, 60), 60);
  assert.equal(canResend(48, false, false), false);
  assert.equal(canResend(0, false, false), true);
  assert.equal(canResend(48, true, false), true);
  assert.equal(canResend(0, false, true), false);
});

// ---- Privacy policy and terms addresses ----

test('LV2-L1 privacy policy and terms: use the https address in the server config if there is one, otherwise the website page in the matching language', () => {
  assert.equal(legalUrl('privacy', 'zh-CN', null), 'https://openpeas.com/zh/legal/privacy-policy');
  assert.equal(legalUrl('terms', 'zh-CN', undefined), 'https://openpeas.com/zh/legal/terms');
  // Japanese, Korean, French and Spanish open their own; English and unknown ones open English
  for (const l of ['ja', 'ko', 'fr', 'es']) {
    assert.equal(legalUrl('privacy', l, {}), `https://openpeas.com/${l}/legal/privacy-policy`);
    assert.equal(legalUrl('terms', `${l}-XX`, {}), `https://openpeas.com/${l}/legal/terms`);
  }
  for (const l of ['en', 'en-GB', 'de', '']) assert.equal(legalUrl('privacy', l, {}), 'https://openpeas.com/legal/privacy-policy');
  const own = { privacy_url: 'https://acme.example/privacy', terms_url: 'https://acme.example/terms' };
  assert.equal(legalUrl('privacy', 'zh-CN', own), own.privacy_url);
  assert.equal(legalUrl('terms', 'en', own), own.terms_url);
  // Non-https ones are not accepted
  assert.equal(legalUrl('privacy', 'en', { privacy_url: 'http://acme.example/p' }), 'https://openpeas.com/legal/privacy-policy');
  assert.equal(legalUrl('terms', 'en', { terms_url: 'javascript:alert(1)' }), 'https://openpeas.com/legal/terms');
  assert.equal(legalUrl('terms', 'en', { terms_url: 42 }), 'https://openpeas.com/legal/terms');
  assert.equal(siteLangPrefix('zh-Hans'), '/zh');
});

test('LV2-L2 when the repository is not public (no address configured) the open-source line is not shown; the terms version is a positive integer', () => {
  assert.equal(showOpenSource(null), false);
  assert.equal(showOpenSource(''), false);
  assert.equal(showOpenSource('https://github.com/x/y'), true);
  assert.ok(Number.isInteger(TERMS_VERSION) && TERMS_VERSION >= 1);
});

// ---- Text exists in all six languages ----

test('LV2-T1 error messages and new text exist in all six languages with the same placeholders', () => {
  const dir = join(import.meta.dirname, '..', '..', 'i18n', 'locales');
  const langs = ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es'];
  const get = (o: any, k: string) => k.split('.').reduce((a, p) => a?.[p], o);
  const keys = [
    'error.network', 'error.server', 'error.email', 'error.credentials', 'error.oldPassword', 'error.locked', 'error.lockedMin', 'error.code', 'error.codeExpired',
    'error.rate', 'error.rateMin', 'error.pwShort', 'error.pwCommon', 'error.pwLong', 'error.providerFailed',
    'login.emailPlaceholder', 'login.pwPlaceholder', 'login.forgot', 'login.toSignup', 'login.or', 'login.googleSignIn', 'login.googleSignUp',
    'login.openSource', 'login.privacyOpenSource', 'login.agreeSignIn', 'login.agreeNext', 'login.terms', 'login.privacy',
    'login.signupIntro', 'login.signupPwPlaceholder', 'login.pwRule', 'login.codeTitle', 'login.codeSent', 'login.resendIn', 'login.resend', 'login.codeHelp',
    'login.codeHintReset', 'login.ownServerPc', 'privacy.title', 'privacy.lead', 'privacy.viewSource', 'privacy.how', 'privacy.e2eTitle', 'privacy.e2eBody',
    'privacy.builtinTitle', 'privacy.builtinBody', 'privacy.noAiTitle', 'privacy.noAiBody', 'privacy.exceptions',
  ];
  const all = Object.fromEntries(langs.map((l) => [l, JSON.parse(readFileSync(join(dir, `${l}.json`), 'utf8'))]));
  const ph = (s: string) => (s.match(/\{\{\w+\}\}/g) ?? []).sort().join(',');
  for (const k of keys) {
    const zh = get(all['zh-CN'], k);
    assert.equal(typeof zh, 'string', `zh-CN is missing ${k}`);
    for (const l of langs) {
      const v = get(all[l], k);
      assert.equal(typeof v, 'string', `${l} is missing ${k}`);
      assert.equal(ph(v), ph(zh), `${l} ${k} placeholders differ from Chinese`);
    }
  }
});

test('SEC-L12 the sign-in page of a self-hosted server shows the real domain: take the host name from the address (with port), as is when unrecognized', async () => {
  const { serverHost } = await import('./legal.ts');
  assert.equal(serverHost('https://cs.example.com'), 'cs.example.com');
  assert.equal(serverHost('https://cs.example.com:8443/api/'), 'cs.example.com:8443');
  assert.equal(serverHost('HTTPS://CS.Example.com'), 'cs.example.com');
  assert.equal(serverHost('not a url'), 'not a url');
  const zh = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'i18n', 'locales', 'zh-CN.json'), 'utf8'));
  // zh-ok: checks the zh-CN wording itself
  assert.equal(zh.login.notOfficial, '{{host}} · 不是 OpenPeas 官方服务器'); // zh-ok
});
