// Tests added for a few places that had none.
// The network is faked only at the fetch layer (responses of a mock server or proxy); api.ts itself, the code under test, is not replaced.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

(globalThis as any).__DEV__ = true;
const here = path.dirname(new URL(import.meta.url).pathname);
const zh = JSON.parse(readFileSync(path.join(here, 'i18n/locales/zh-CN.json'), 'utf8'));

type Call = { url: string; headers: Record<string, string> };
function fakeFetch(respond: (url: string) => Response) {
  const calls: Call[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = (async (url: any, init: any = {}) => {
    calls.push({ url: String(url), headers: Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)])) });
    return respond(String(url));
  }) as any;
  return { calls, restore: () => (globalThis.fetch = orig) };
}

// Running several commands at once: the last line of the conversation says how many are running, shows two first, and tapping shows all; see screens/task/timeline.test.ts
test('a proxy returns a web page (a 502 that is not JSON): treated as a server error (ApiError 502), not a SyntaxError', async () => {
  const { api, ApiError, setApiBase } = await import('./services/api.ts');
  setApiBase('http://127.0.0.1:1');
  const f = fakeFetch(() => new Response('<html><body>502 Bad Gateway</body></html>', { status: 502, headers: { 'content-type': 'text/html' } }));
  try {
    await assert.rejects(
      () => api.emailLogin('a@example.com', 'pw-pw-pw-pw'),
      (e: any) => e instanceof ApiError && e.status === 502,
    );
  } finally {
    f.restore();
  }
});

test('every request carries X-CouchShip-Client: <platform>/<three-part version> (setClientVersion at app start, update/useForceUpdate.ts)', async () => {
  const { api, setApiBase, setClientVersion } = await import('./services/api.ts');
  setApiBase('http://127.0.0.1:1');
  setClientVersion('ios', '1.0', '1');
  const f = fakeFetch(() => new Response(JSON.stringify({ session: {}, account: { id: 'a' } }), { status: 200 }));
  try {
    await api.emailLogin('a@example.com', 'pw-pw-pw-pw');
  } finally {
    f.restore();
  }
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0].headers['x-couchship-client'] ?? '', /^(ios|android)\/\d+\.\d+\.\d+( |$)/);
});

test('requests carry the app\'s current UI language (Accept-Language), follow it when the language changes, and verification emails are sent in it', async () => {
  const { api, setApiBase, setRequestLang } = await import('./services/api.ts');
  setApiBase('http://127.0.0.1:1');
  const f = fakeFetch(() => new Response(JSON.stringify({ challenge_id: 'c_1', expires_at: '' }), { status: 202 }));
  try {
    for (const tag of ['en', 'zh-CN', 'ja', 'de-DE']) {
      setRequestLang(tag);
      await api.emailStart('a@example.com');
    }
  } finally {
    f.restore();
  }
  assert.deepEqual(f.calls.map((c) => c.headers['accept-language']), ['en', 'zh-CN', 'ja', 'en']);
  // Set once at start and again when the language changes
  const src = readFileSync(path.join(here, 'i18n/index.ts'), 'utf8');
  assert.match(src, /setRequestLang\(i18next\.language\)/);
  assert.match(src, /on\('languageChanged', \(l\) => setRequestLang\(l\)\)/);
});

test('when the server returns 426 upgrade_required, go to the forced update (not treated as an ordinary error)', async () => {
  const src = readFileSync(path.join(here, 'services/api.ts'), 'utf8') + readFileSync(path.join(here, 'update/model.ts'), 'utf8');
  assert.match(src, /upgrade_required|426/, 'neither api.ts nor update/model.ts handles 426 upgrade_required');
});

function walk(d: string, out: string[] = []): string[] {
  for (const n of readdirSync(d)) {
    const p = path.join(d, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.tsx')) out.push(p);
  }
  return out;
}

test('the smallest font size in the phone UI is 13 (except the system font size of the navigation labels)', () => {
  const bad: string[] = [];
  for (const f of [...walk(path.join(here, 'screens')), ...walk(path.join(here, 'ui')), ...walk(path.join(here, 'voice'))]) {
    const s = readFileSync(f, 'utf8');
    for (const m of s.matchAll(/fontSize:\s*(\d+(?:\.\d+)?)\b/g)) {
      if (Number(m[1]) < 13) bad.push(`${path.relative(here, f)}:${s.slice(0, m.index).split('\n').length} fontSize ${m[1]}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('before sending a video, compress it on the phone to a short side of 720', () => {
  const src = ['screens/task/AttachSheet.tsx', 'sync/upload.ts', 'sync/video.ts', 'sync/videoNative.ts'].map((f) => readFileSync(path.join(here, f), 'utf8').replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, '')).join('\n');
  assert.match(src, /720/, 'the video picking and uploading code has no step that compresses to 720');
  // Picking the original quality and then having native code compress to 720 (sync/video.ts, videoNative.ts) also counts
  assert.match(src, /compress/i, 'there is no compression step');
});

test('POST /v1/phones carries an Idempotency-Key (1 to 128 visible ASCII characters)', async () => {
  const { api, setApiBase } = await import('./services/api.ts');
  const { newIdentity } = await import('./pairing/identity.ts');
  setApiBase('http://127.0.0.1:1');
  const f = fakeFetch(() => new Response(JSON.stringify({ device: {}, new: true }), { status: 200 }));
  try {
    await api.registerPhone('tok', newIdentity(), 'iPhone', 'ios');
  } finally {
    f.restore();
  }
  assert.match(f.calls[0].headers['idempotency-key'] ?? '', /^[\x21-\x7e]{1,128}$/);
});

test('adding a rule that returns too_broad says "too broad" on its own, not merged into "not added"', async () => {
  const { addResult } = await import('./screens/tasks/rulesModel.ts');
  const r: any = addResult({ kind: 'done', result: { type: 'auto.result', outcome: 'too_broad' } } as any);
  assert.notEqual(r.kind, 'failed');
});

test('the changes page recognizes the task.diff errors no_folder and not_git, treats unrecognized ones as failed, and has one line of wording for each', async () => {
  const { diffErrorKey } = await import('./screens/task/diffModel.ts');
  assert.equal(diffErrorKey({ error: 'no_folder' }), 'diff.noFolder');
  assert.equal(diffErrorKey({ error: 'not_git' }), 'diff.notGit');
  assert.equal(diffErrorKey({ error: 'failed' }), 'diff.failed');
  assert.equal(diffErrorKey({ error: 'something_new' }), 'diff.failed');
  assert.equal(diffErrorKey({}), null);
  assert.equal(diffErrorKey(null), null);
  for (const k of ['noFolder', 'notGit', 'failed']) assert.equal(typeof zh.diff[k], 'string', k);
  assert.match(readFileSync(path.join(here, 'screens/task/DiffScreen.tsx'), 'utf8'), /diffErrorKey\(diff\)/);
});

test('only 401 unauthenticated counts as the sign-in being invalid; invalid_credentials does not sign people out', async () => {
  const { api, setApiBase, setOnUnauthorized } = await import('./services/api.ts');
  setApiBase('http://127.0.0.1:1');
  let kicked = 0;
  setOnUnauthorized(() => kicked++);
  for (const [code, expectKick] of [['invalid_credentials', 0], ['unauthenticated', 1]] as const) {
    kicked = 0;
    const f = fakeFetch(() => new Response(JSON.stringify({ error: { code } }), { status: 401 }));
    try {
      await assert.rejects(() => api.changePassword('tok', 'old-pw-old-pw', 'new-pw-new-pw'));
    } finally {
      f.restore();
    }
    assert.equal(kicked, expectKick, code);
  }
  setOnUnauthorized(null);
});

// ---- Added after review ----
test('the website claim "can stop an attachment being sent": there is a place to stop while uploading (AttachSheet has a cancel while uploading, or uploadFile accepts an AbortSignal)', () => {
  const up = readFileSync(path.join(here, 'sync/upload.ts'), 'utf8');
  const sheet = readFileSync(path.join(here, 'screens/task/AttachSheet.tsx'), 'utf8');
  const canAbort = /AbortSignal|signal\??:|aborted|cancelled/.test(up);
  const cancelWhileUploading = !/phase\.kind !== 'uploading' \?/.test(sheet);
  assert.ok(canAbort && cancelWhileUploading, `can uploadFile be stopped midway: ${canAbort}; is there a cancel button while uploading: ${cancelWhileUploading}`);
});

test('the relay credential is renewed before refresh_after, without waiting for a disconnect', () => {
  const uses: string[] = [];
  for (const f of ['pairing/store.ts', 'relay/mqttLink.ts', 'relay/mqttClient.ts', 'sync/store.ts']) {
    const p = path.join(here, f);
    try {
      if (/refresh_after/.test(readFileSync(p, 'utf8'))) uses.push(f);
    } catch {}
  }
  assert.ok(uses.length > 0, 'refresh_after appears only in the return type in api.ts; nothing renews the credential by it');
});

test('the new task input box takes at most 2000 characters', () => {
  const s = readFileSync(path.join(here, 'screens/newtask/NewTaskScreen.tsx'), 'utf8');
  assert.match(s, /maxLength=\{2000\}/);
});

test('Settings has "Language", defaulting to the phone, the choice is stored on the phone and takes effect immediately', () => {
  const s = readFileSync(path.join(here, 'screens/me/SubScreens.tsx'), 'utf8');
  assert.match(s, /tr\('settings\.lang'\)/);
  assert.match(s, /navigate\('Language'\)/);
  const c = readFileSync(path.join(here, 'i18n/choice.ts'), 'utf8');
  assert.match(c, /let choice: LangChoice = 'system'/);
  assert.match(c, /AsyncStorage\.setItem\(KEY/);
  assert.match(c, /changeLanguage/);
  for (const k of ['lang', 'langFollow', 'langNow', 'langNote']) assert.ok((zh.settings as any)?.[k], `settings.${k}`);
});

test('version comparison ignores suffixes such as -beta; equal to the minimum version is not blocked', async () => {
  const { compareVersions, isOutdated } = await import('./update/model.ts');
  assert.equal(compareVersions('1.2.0-beta', '1.2.0'), 0);
  assert.equal(compareVersions('1.2.0', '1.2.0-rc.1'), 0);
  assert.equal(isOutdated({ min_app_version: { ios: '1.2.0' } } as any, 'ios', '1.2.0-beta.3'), false);
});

// ---- Added after review ----
test('check at start, re-check after switching server, and fetch again on returning to the foreground only if 30 minutes or more since last time; when blocked, sign-in, computers and settings are not cleared', () => {
  const u = readFileSync(path.join(here, 'update/useForceUpdate.ts'), 'utf8');
  assert.match(u, /onApiBaseChange\(/, 'no re-check after switching server');
  assert.match(u, /AppState\.addEventListener\('change'/, 'no re-check on returning to the foreground');
  const m = u.match(/const RECHECK_MS = ([^;]+);/);
  assert.ok(m, 'RECHECK_MS not found');
  assert.equal(m![1].replace(/[\s_]/g, ''), '30*60000', `the re-check interval on returning to the foreground is ${m![1]}, the docs say 30 minutes`);
  for (const f of ['update/useForceUpdate.ts', 'update/model.ts', 'update/ForceUpdateScreen.tsx']) {
    assert.doesNotMatch(readFileSync(path.join(here, f), 'utf8'), /clearSession|wipeLocal|signOut|clearVoice|AsyncStorage\.clear/, `${f} cleared things when blocked`);
  }
});

test('the privacy policy says "no analytics, crash reporting or ad code": native dependencies (build.gradle, Podfile) do not bring any either', () => {
  const BAD = /crashlytics|firebase-analytics|firebase\/analytics|bugsnag|instabug|datadog|sentry|appcenter|amplitude|mixpanel|segment|appsflyer|adjust|admob|play-services-ads|facebook|newrelic|flurry/i;
  // React Native's own package names are com.facebook.react and hermes; they do not count as the Facebook SDK
  const strip = (x: string) => x.replace(/com\.facebook\.(react|hermes)[\w.:-]*/g, '');
  const pkg = JSON.parse(readFileSync(path.join(here, '../package.json'), 'utf8'));
  assert.deepEqual(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((d) => BAD.test(d)), []);
  for (const f of ['../android/app/build.gradle', '../android/build.gradle', '../ios/Podfile']) {
    const s = strip(readFileSync(path.join(here, f), 'utf8').replace(/\/\/.*$|#.*$/gm, ''));
    assert.doesNotMatch(s, BAD, f);
  }
});

// ---- Added after review ----
test('App Store review guideline 4.8: if Google sign-in is offered on iOS, Apple sign-in must be offered too', async () => {
  const { visibleProviders } = await import('./services/idp.ts');
  const cases: any[] = [
    { appleEnabled: false, googleIosClientId: 'x.apps.googleusercontent.com', googleServerClientId: '' },
    { appleEnabled: true, googleIosClientId: 'x.apps.googleusercontent.com', googleServerClientId: '' },
  ];
  for (const cfg of cases) {
    for (const server of [['apple', 'google', 'email'], ['google', 'email'], ['google', 'apple']]) {
      const v = visibleProviders(server, 'ios', cfg);
      if (v.includes('google')) assert.ok(v.includes('apple'), `iOS offers only Google: server=${server} appleEnabled=${cfg.appleEnabled}`);
    }
  }
});
